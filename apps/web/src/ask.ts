import { ASK_NOT_FOUND, type AskEvent, type AskMode, type AskSource, type RecordFilter } from '@workdesk/shared';
import { lookingText } from './format';

/** Чтение NDJSON «Спросить AI»: строки могут разрываться между кусками сети. */

export type NdjsonParser = {
  push(chunk: string): void;
  flush(): void;
};

export function createNdjsonParser(onEvent: (event: AskEvent) => void): NdjsonParser {
  let buffer = '';
  const line = (raw: string) => {
    const text = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (text.trim() === '') return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return;
    }
    if (typeof parsed === 'object' && parsed !== null && typeof (parsed as { type?: unknown }).type === 'string') onEvent(parsed as AskEvent);
  };
  return {
    push(chunk: string): void {
      buffer += chunk;
      let nl = buffer.indexOf('\n');
      while (nl >= 0) {
        line(buffer.slice(0, nl));
        buffer = buffer.slice(nl + 1);
        nl = buffer.indexOf('\n');
      }
    },
    flush(): void {
      if (buffer !== '') line(buffer);
      buffer = '';
    },
  };
}

export type AskStreamEnd = 'done' | 'error' | 'lost';

/** NDJSON закрылся без `done` — соединение оборвалось, ответ неполный. */
export async function readAskStream(body: ReadableStream<Uint8Array>, onEvent: (event: AskEvent) => void): Promise<AskStreamEnd> {
  let end: AskStreamEnd | null = null;
  const parser = createNdjsonParser((event) => {
    onEvent(event);
    if (event.type === 'done') end = 'done';
    else if (event.type === 'error' && end !== 'done') end = 'error';
  });
  const reader = body.getReader();
  const decoder = new TextDecoder();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parser.push(decoder.decode(value, { stream: true }));
    }
  } catch {
    return 'lost';
  }
  parser.push(decoder.decode());
  parser.flush();
  return end ?? 'lost';
}

// ---------- подписи ----------

export const ASK_SEARCHING = 'Ищу в базе…';
export const ASK_THINKING = 'Думает…';
export const ASK_CONNECTION_LOST = 'Соединение оборвалось';
export const ASK_FTS_NOTICE = 'Смысловой поиск недоступен — искал только по словам';
export const ASK_TRUNCATED = 'Ответ оборван';
export const ASK_AI_NOT_CONFIGURED =
  'AI для ответов не настроен: добавьте ключ в `ai.answers.apiKey` в config.json и перезапустите сервер';
export const ASK_BUSY = 'Слишком много вопросов сразу — подождите немного и повторите';
export { ASK_NOT_FOUND };

export type AskPhase = 'idle' | 'searching' | 'thinking' | 'answering' | 'done' | 'stopped' | 'error';

export type AskState = {
  phase: AskPhase;
  question: string;
  /** Фильтр, при котором задан вопрос: кэш ответа привязан к паре «вопрос + фильтр». */
  filter: RecordFilter;
  sources: AskSource[];
  mode: AskMode | null;
  answer: string;
  cited: number[];
  notFound: boolean;
  truncated: boolean;
  error: string | null;
  /** Ушли со страницы во время ответа: показать то, что успело прийти. */
  interrupted: boolean;
};

export const INITIAL_ASK_STATE: AskState = {
  phase: 'idle',
  question: '',
  filter: 'all',
  sources: [],
  mode: null,
  answer: '',
  cited: [],
  notFound: false,
  truncated: false,
  error: null,
  interrupted: false,
};

export function applyAskEvent(state: AskState, event: AskEvent): AskState {
  switch (event.type) {
    case 'sources':
      return { ...state, sources: event.sources, mode: event.mode };
    case 'status':
      return { ...state, phase: event.stage };
    case 'delta':
      return { ...state, phase: 'answering', answer: state.answer + event.text };
    case 'done':
      return {
        ...state,
        phase: 'done',
        answer: event.answer,
        cited: event.cited,
        notFound: event.notFound,
        truncated: event.truncated,
        error: null,
      };
    case 'error':
      return { ...state, phase: 'error', error: event.message };
  }
}

// ---------- последний законченный ответ ----------

let lastAnswer: AskState | null = null;

const finished = (phase: AskPhase): boolean => phase === 'done' || phase === 'stopped' || phase === 'error';

/** Сохранить законченный ответ (done/stopped/error); поток в работе не сохраняется. */
export function rememberAnswer(state: AskState): void {
  if (finished(state.phase)) lastAnswer = { ...state, question: state.question.trim(), interrupted: state.phase === 'stopped' && state.interrupted };
}

/** Последний показанный ответ (одна запись) — для возврата на главную; null — ответа нет. */
export function savedAnswer(): AskState | null {
  return lastAnswer;
}

export type CachedAnswerView = { answer: AskState; stale: boolean };

/**
 * Ответ для непустого поля: последний показанный — всегда, но устаревший, если поле уже про другой вопрос.
 * Пустое поле ответа не показывает (и AskPanel забывает кэш).
 */
export function cachedAnswerFor(answer: AskState | null, inputQuestion: string): CachedAnswerView | null {
  const question = inputQuestion.trim();
  if (answer === null || question === '') return null;
  return { answer, stale: question !== answer.question };
}

/** Новый вопрос сразу стирает прежний кэш и открывает состояние поиска. */
export function beginAnswer(question: string, filter: RecordFilter): AskState {
  clearAnswer();
  return { ...INITIAL_ASK_STATE, phase: 'searching', question: question.trim(), filter };
}

/** Событие применяется, только если оно из текущего запроса; поздние события старого потока отбрасываются. */
export function applyEventFor(state: AskState, event: AskEvent, request: number, current: number): AskState {
  return request === current ? applyAskEvent(state, event) : state;
}

export function clearAnswer(): void {
  lastAnswer = null;
}

/**
 * Что видно в блоке ответа: он остаётся при правке вопроса и смене фильтра, пока поле не опустело.
 * `stale` — текст в поле уже не тот, на который пришёл ответ.
 */
export function askPanelView(state: AskState, inputQuestion: string): { visible: boolean; stale: boolean } {
  const question = inputQuestion.trim();
  if (state.phase === 'idle' || question === '') return { visible: false, stale: false };
  return { visible: true, stale: question !== state.question };
}

export function isAnswerActive(phase: AskPhase): boolean {
  return phase === 'searching' || phase === 'thinking' || phase === 'answering';
}

/**
 * Что видно в блоке ответа: во время ответа — только «Смотрю N записей» (после прихода источников),
 * после ответа — список источников. До ответа и в покое — ничего.
 */
export function askSourcesView(phase: AskPhase, sources: AskSource[]): { looking: string | null; showSources: boolean } {
  const active = isAnswerActive(phase);
  return {
    looking: active && sources.length > 0 ? lookingText(sources.length) : null,
    showSources: !active && sources.length > 0,
  };
}

/** Показываемый номер источника: по первому появлению в ответе, затем остальные по возрастанию `n`. */
export function citationOrder(answer: string, sources: AskSource[]): Map<number, number> {
  const known = new Set(sources.map((s) => s.n));
  const order = new Map<number, number>();
  let next = 1;
  for (const match of answer.matchAll(CITATION)) {
    for (const raw of match[1]!.split(',')) {
      const n = Number.parseInt(raw.trim(), 10);
      if (!Number.isInteger(n) || !known.has(n) || order.has(n)) continue;
      order.set(n, next++);
    }
  }
  for (const s of [...sources].sort((a, b) => a.n - b.n)) {
    if (!order.has(s.n)) order.set(s.n, next++);
  }
  return order;
}

/** Ответ с показываемыми номерами вместо исходных; несуществующие ссылки убираются. */
function answerWithShownNumbers(answer: string, order: Map<number, number>): string {
  return answer.replace(CITATION, (_whole, group: string) => {
    const shown = group
      .split(',')
      .map((raw) => order.get(Number.parseInt(raw.trim(), 10)))
      .filter((n): n is number => n !== undefined);
    return shown.length > 0 ? `[${shown.join(', ')}]` : '';
  });
}

/** Текст для буфера: ответ и процитированные источники `[n] заголовок — адрес` с показываемыми номерами. */
export function answerCopyText(state: Pick<AskState, 'answer' | 'sources' | 'cited'>, origin: string): string {
  const order = citationOrder(state.answer, state.sources);
  const cited = state.sources
    .filter((s) => state.cited.includes(s.n))
    .sort((a, b) => (order.get(a.n) ?? a.n) - (order.get(b.n) ?? b.n))
    .map((s) => `[${order.get(s.n) ?? s.n}] ${s.title} — ${origin}/r/${encodeURIComponent(s.recordId)}`);
  return [answerWithShownNumbers(state.answer.trim(), order), ...(cited.length > 0 ? ['', ...cited] : [])].join('\n').trim();
}

/** Подпись состояния до текста ответа. */
export function askStateLabel(phase: AskPhase): string | null {
  if (phase === 'searching') return ASK_SEARCHING;
  if (phase === 'thinking') return ASK_THINKING;
  return null;
}

export function askErrorText(status: number, body: unknown): string {
  if (status === 409) return ASK_AI_NOT_CONFIGURED;
  if (status === 429) return ASK_BUSY;
  const code = typeof body === 'object' && body !== null ? (body as { error?: unknown }).error : undefined;
  return code === 'body_too_large' ? 'Вопрос слишком длинный' : `Не удалось получить ответ (HTTP ${status})`;
}

// ---------- ссылки в ответе ----------

export type AnswerPart = { type: 'text'; text: string } | { type: 'source'; n: number; recordId: string; title: string };

const CITATION = /\[(\d+(?:\s*,\s*\d+)*)\]/g;

/**
 * Ответ → текст и ссылки на источники. Несуществующие номера не превращаются в ссылки (и не показываются).
 * Сервер уже сверяет ссылки; здесь та же проверка на случай неверного ответа.
 */
/** Код в ответе AI: модель пишет `AbortController` в обратных кавычках — показываем моноширинным, без кавычек. Непарная кавычка остаётся текстом. */
export function inlineCode(text: string): Array<{ code: boolean; text: string }> {
  const out: Array<{ code: boolean; text: string }> = [];
  let pos = 0;
  for (const match of text.matchAll(/`([^`\n]+)`/g)) {
    const index = match.index ?? 0;
    if (index > pos) out.push({ code: false, text: text.slice(pos, index) });
    out.push({ code: true, text: match[1]! });
    pos = index + match[0].length;
  }
  if (pos < text.length) out.push({ code: false, text: text.slice(pos) });
  return out;
}

export function answerParts(text: string, sources: AskSource[]): AnswerPart[] {
  const byNumber = new Map(sources.map((s) => [s.n, s]));
  const parts: AnswerPart[] = [];
  let pos = 0;
  for (const match of text.matchAll(CITATION)) {
    const index = match.index ?? 0;
    if (index > pos) parts.push({ type: 'text', text: text.slice(pos, index) });
    for (const raw of match[1]!.split(',')) {
      const n = Number.parseInt(raw.trim(), 10);
      const source = Number.isInteger(n) ? byNumber.get(n) : undefined;
      if (source) parts.push({ type: 'source', n: source.n, recordId: source.recordId, title: source.title });
    }
    pos = index + match[0].length;
  }
  if (pos < text.length) parts.push({ type: 'text', text: text.slice(pos) });
  return parts;
}
