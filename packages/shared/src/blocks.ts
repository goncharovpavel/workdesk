/**
 * Разметка сохранённого текста: блоки — слой поверх плоского `text`, а не его замена.
 * Каждый блок указывает на кусок текста смещениями JS (UTF-16); сами блоки не пересекаются и идут по порядку.
 * Поиск, эмбеддинги, AI и отрывки работают с прежним `text` и о разметке не знают.
 */

import { LIMITS, type ValidationResult } from './capture';

/** Код в строке: `[начало, конец)` в координатах общего текста. */
export type CodeSpan = [start: number, end: number];

export type TextBlock =
  | { type: 'heading'; start: number; end: number; level: 2 | 3 | 4 }
  | { type: 'paragraph'; start: number; end: number; code?: CodeSpan[] }
  | { type: 'item'; start: number; end: number; ordered: boolean; depth: 0 | 1 | 2 | 3; code?: CodeSpan[] }
  | { type: 'quote'; start: number; end: number; code?: CodeSpan[] }
  | { type: 'code'; start: number; end: number };

const BLOCK_TYPES = ['heading', 'paragraph', 'item', 'quote', 'code'] as const;

type RecordLike = Record<string, unknown>;

function isRecord(value: unknown): value is RecordLike {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function int(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value);
}

/** Проверка `code`: границы внутри блока, по порядку, без пересечений. */
function validCode(value: unknown, blockStart: number, blockEnd: number): string | null {
  if (value === undefined) return null;
  if (!Array.isArray(value)) return 'code не массив';
  if (value.length > LIMITS.blockCode) return `code больше ${LIMITS.blockCode}`;
  let previous = blockStart;
  for (let i = 0; i < value.length; i += 1) {
    const span = value[i];
    if (!Array.isArray(span) || span.length !== 2 || !int(span[0]) || !int(span[1])) return `code[${i}] не пара чисел`;
    const [start, end] = span as [number, number];
    if (start < blockStart || end > blockEnd || start >= end) return `code[${i}] вне блока`;
    if (start < previous) return `code[${i}] не по порядку`;
    previous = end;
  }
  return null;
}

/**
 * Чистая проверка блоков против текста: форма, типы, уровни, лимиты, порядок и границы.
 * `value` — то, что пришло с сервера или из плагина; `text` — сохранённый плоский текст.
 */
export function validateBlocks(value: unknown, text: string): ValidationResult<TextBlock[]> {
  if (!Array.isArray(value)) return { ok: false, error: 'blocks: не массив' };
  if (value.length > LIMITS.blocks) return { ok: false, error: `blocks: больше ${LIMITS.blocks}` };
  const out: TextBlock[] = [];
  let previousEnd = 0;
  let totalCode = 0;
  for (let i = 0; i < value.length; i += 1) {
    const item = value[i];
    if (!isRecord(item)) return { ok: false, error: `блок ${i}: не объект` };
    const type = item.type;
    if (typeof type !== 'string' || !(BLOCK_TYPES as readonly string[]).includes(type)) return { ok: false, error: `блок ${i}: неизвестный тип` };
    if (!int(item.start) || !int(item.end)) return { ok: false, error: `блок ${i}: границы не целые` };
    const start = item.start;
    const end = item.end;
    if (start < 0 || end <= start || end > text.length) return { ok: false, error: `блок ${i}: границы вне текста` };
    if (start < previousEnd) return { ok: false, error: `блок ${i}: пересечение или не по порядку` };
    previousEnd = end;

    if (type === 'heading') {
      if (item.level !== 2 && item.level !== 3 && item.level !== 4) return { ok: false, error: `блок ${i}: уровень заголовка` };
      if (item.code !== undefined) return { ok: false, error: `блок ${i}: code у заголовка` };
      out.push({ type, start, end, level: item.level });
      continue;
    }
    if (type === 'code') {
      if (item.code !== undefined) return { ok: false, error: `блок ${i}: code у блока кода` };
      out.push({ type, start, end });
      continue;
    }
    if (type === 'item') {
      if (typeof item.ordered !== 'boolean') return { ok: false, error: `блок ${i}: ordered` };
      if (!int(item.depth) || item.depth < 0 || item.depth > 3) return { ok: false, error: `блок ${i}: depth` };
    }
    const codeError = validCode(item.code, start, end);
    if (codeError !== null) return { ok: false, error: `блок ${i}: ${codeError}` };
    totalCode += Array.isArray(item.code) ? item.code.length : 0;
    if (totalCode > LIMITS.codeSpans) return { ok: false, error: `code: больше ${LIMITS.codeSpans} на запись` };
    if (type === 'paragraph') out.push({ type, start, end, ...(item.code === undefined ? {} : { code: item.code as CodeSpan[] }) });
    else if (type === 'quote') out.push({ type, start, end, ...(item.code === undefined ? {} : { code: item.code as CodeSpan[] }) });
    else out.push({ type: 'item', start, end, ordered: item.ordered as boolean, depth: item.depth as 0 | 1 | 2 | 3, ...(item.code === undefined ? {} : { code: item.code as CodeSpan[] }) });
  }
  return { ok: true, value: out };
}

/**
 * Блоки после обрезки текста по лимиту: начавшиеся за концом отбрасываются, последний укорачивается,
 * отрезки `code` подрезаются по тем же границам. Текст при этом не меняется.
 */
export function truncateBlocks(blocks: TextBlock[] | null, textLength: number): TextBlock[] | null {
  if (blocks === null) return null;
  const out: TextBlock[] = [];
  for (const block of blocks) {
    if (block.start >= textLength) break;
    const end = Math.min(block.end, textLength);
    if (end <= block.start) continue;
    const copy = { ...block, end } as TextBlock;
    if (copy.type !== 'heading' && copy.type !== 'code' && copy.code !== undefined) {
      const code = copy.code
        .filter(([start, stop]) => start < end && stop > copy.start)
        .map(([start, stop]) => [Math.max(start, copy.start), Math.min(stop, end)] as CodeSpan)
        .filter(([start, stop]) => start < stop);
      if (code.length > 0) copy.code = code;
      else delete copy.code;
    }
    out.push(copy);
  }
  return out;
}
