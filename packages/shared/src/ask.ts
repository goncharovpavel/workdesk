import { isRecord } from './capture';
import type { RecordKind } from './records';

/** «Спросить AI»: проверка вопроса, события потока, сверка ссылок и «В базе не найдено». */

export const ASK_MAX_QUESTION = 500;
/** Больше — 413. */
export const ASK_MAX_BODY_BYTES = 4096;
/** Значение по умолчанию (русский); интерфейс показывает текст из своего словаря. */
export const ASK_NOT_FOUND = 'В базе не найдено.';

export type AskRequest = { question: string };

/** Проверка `POST /api/ask`: после trim 1–500 символов. */
export function validateAskRequest(body: unknown): { ok: true; value: AskRequest } | { ok: false; error: string } {
  if (!isRecord(body)) return { ok: false, error: 'body is not an object' };
  if (typeof body.question !== 'string') return { ok: false, error: 'question' };
  const question = body.question.trim();
  if (question.length < 1 || question.length > ASK_MAX_QUESTION) return { ok: false, error: 'question' };
  return { ok: true, value: { question } };
}

export type AskMode = 'hybrid' | 'fts';
export type AskStatusStage = 'thinking' | 'answering';

/** Источник ответа: номер, на который ссылается модель, и запись. `type` — по-русски. */
export type AskSource = {
  n: number;
  recordId: string;
  title: string;
  host: string | null;
  kind: RecordKind;
  type: string;
};

/** Одно событие NDJSON. */
export type AskEvent =
  | { type: 'sources'; mode: AskMode; sources: AskSource[] }
  | { type: 'status'; stage: AskStatusStage }
  | { type: 'delta'; text: string }
  | { type: 'done'; answer: string; cited: number[]; notFound: boolean; truncated: boolean }
  | { type: 'error'; message: string };

export type AskErrorCode = 'ai_not_configured' | 'busy';

// ---------- сверка ссылок ----------

function isNumberList(inner: string): boolean {
  return /^[\d\s,]+$/.test(inner);
}

function numbersOf(inner: string): number[] {
  return inner
    .split(/[\s,]+/)
    .filter((s) => s !== '')
    .map((s) => Number.parseInt(s, 10))
    .filter((n) => Number.isInteger(n) && n > 0);
}

/** Удаление ссылки убирает и пробел перед ней: «деталь [9].» → «деталь.». */
function withoutSpaceBefore(text: string): string {
  return text.replace(/ +$/, '');
}

export type CitationFilter = {
  /** Очередной кусок ответа → готовый текст (может быть пустым). Незакрытая ссылка придерживается. */
  push(text: string): string;
  /** Конец потока: отдать придержанное как есть. */
  flush(): string;
  /** Номера, которые остались в ответе (по возрастанию). */
  cited(): number[];
};

/**
 * Сверка ссылок по кускам потока: `[n]` и `[n, m]` → `[n][m]`, номера не из `valid` удаляются,
 * пустые скобки исчезают. Скобки считаются вложенными: в `[см. [9]]` номер 9 тоже проверяется.
 * Незакрытая ссылка в конце куска ждёт следующего.
 */
export function createCitationFilter(valid: Iterable<number>): CitationFilter {
  const allowed = new Set<number>();
  for (const n of valid) if (Number.isInteger(n) && n > 0) allowed.add(n);
  const cited = new Set<number>();
  let pending = '';

  /** Готовый текст без незакрытых скобок: рекурсивно вычищает ссылки и внутри обычных скобок. */
  function render(text: string): string {
    let out = '';
    let i = 0;
    while (i < text.length) {
      const open = text.indexOf('[', i);
      if (open < 0) {
        out += text.slice(i);
        break;
      }
      let depth = 0;
      let close = -1;
      for (let j = open; j < text.length; j++) {
        if (text[j] === '[') depth += 1;
        else if (text[j] === ']') {
          depth -= 1;
          if (depth === 0) {
            close = j;
            break;
          }
        }
      }
      out += text.slice(i, open);
      if (close < 0) {
        // Скобка не закрыта: её содержимое всё равно проверяем на вложенные ссылки.
        out += `[${render(text.slice(open + 1))}`;
        break;
      }
      const inner = text.slice(open + 1, close);
      if (inner.trim() !== '' && isNumberList(inner)) {
        let kept = '';
        for (const n of numbersOf(inner)) {
          if (!allowed.has(n)) continue;
          cited.add(n);
          kept += `[${n}]`;
        }
        if (kept === '') out = withoutSpaceBefore(out);
        else out += kept;
      } else {
        const nested = render(inner);
        if (nested === '' && inner.trim() !== '') {
          // Внутри была только удалённая ссылка — скобки тоже не нужны.
          out = withoutSpaceBefore(out);
        } else {
          out += `[${nested}]`;
        }
      }
      i = close + 1;
    }
    return out;
  }

  function process(final: boolean): string {
    const buf = pending;
    pending = '';
    // Начало незакрытой внешней скобки: всё до неё уже можно отдать.
    let depth = 0;
    let unmatched = -1;
    for (let i = 0; i < buf.length; i++) {
      if (buf[i] === '[') {
        if (depth === 0) unmatched = i;
        depth += 1;
      } else if (buf[i] === ']' && depth > 0) {
        depth -= 1;
        if (depth === 0) unmatched = -1;
      }
    }
    let out: string;
    if (unmatched < 0) {
      out = render(buf);
    } else {
      const head = render(buf.slice(0, unmatched));
      const tail = buf.slice(unmatched);
      const rest = tail.slice(1);
      // Придержать стоит только то, что ещё может оказаться ссылкой или содержит вложенную скобку.
      const mayBeCitation = rest === '' || /^[\d\s,]*$/.test(rest) || rest.includes('[');
      if (!final && mayBeCitation) {
        pending = tail;
        out = head;
      } else {
        out = head + render(tail);
      }
    }
    // Пробел в конце куска придерживаем: следующая ссылка может оказаться несуществующей,
    // и тогда пробел перед ней нужно убрать.
    if (!final) {
      const spaces = / +$/.exec(out);
      if (spaces) {
        pending = spaces[0] + pending;
        out = out.slice(0, -spaces[0].length);
      }
    }
    return out;
  }

  return {
    push(text: string): string {
      pending += text;
      return process(false);
    },
    flush(): string {
      return process(true);
    },
    cited(): number[] {
      return [...cited].sort((a, b) => a - b);
    },
  };
}

// ---------- «НЕ НАЙДЕНО» ----------

/** Маркер «ответа нет»: принимаются оба при любом языке (`НЕ НАЙДЕНО`, `NOT FOUND`). */
const NOT_FOUND_WORDS = ['ненайдено', 'notfound'] as const;

/** Для сравнения важны только буквы и цифры: `**НЕ НАЙДЕНО**`, `« Не найдено! »` — то же самое. */
function normalizeNotFound(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

/** Ответ модели — ровно НЕ НАЙДЕНО (без учёта регистра, знаков и пробелов). */
export function isNotFoundAnswer(text: string): boolean {
  const n = normalizeNotFound(text);
  return (NOT_FOUND_WORDS as readonly string[]).includes(n);
}

export type NotFoundGate = {
  /**
   * Кусок ответа. Пока начало может оказаться словом «НЕ НАЙДЕНО», текст придерживается.
   * `notFound` — придержанное уже ровно это слово (но продолжение может всё изменить).
   */
  push(text: string): { text: string; notFound: boolean };
  /** Конец потока: придержанное либо отдаётся, либо оказывается «НЕ НАЙДЕНО». */
  flush(): { text: string; notFound: boolean };
};

/**
 * Начало ответа не показывается, пока не ясно, не «НЕ НАЙДЕНО» ли это: иначе слово мелькнёт
 * у пользователя и сменится на «В базе не найдено». Как только начало перестало быть префиксом
 * этого слова, гейт открывается навсегда и все следующие куски идут без проверки.
 */
export function createNotFoundGate(): NotFoundGate {
  let pending = '';
  let open = false;
  return {
    push(text: string): { text: string; notFound: boolean } {
      if (open) return { text, notFound: false };
      pending += text;
      const n = normalizeNotFound(pending);
      if ((NOT_FOUND_WORDS as readonly string[]).includes(n)) return { text: '', notFound: true };
      if (NOT_FOUND_WORDS.some((w) => w.startsWith(n))) return { text: '', notFound: false };
      open = true;
      const out = pending;
      pending = '';
      return { text: out, notFound: false };
    },
    flush(): { text: string; notFound: boolean } {
      if (open) {
        const out = pending;
        pending = '';
        return { text: out, notFound: false };
      }
      const notFound = (NOT_FOUND_WORDS as readonly string[]).includes(normalizeNotFound(pending));
      const out = notFound ? '' : pending;
      pending = '';
      return { text: out, notFound };
    },
  };
}
