import { stemWord, tokens } from './stem';

export const SNIPPET_CHARS = 160;

export type { Snippet } from '@workdesk/shared';
import type { Snippet } from '@workdesk/shared';

export type Matcher = (word: string) => boolean;

/** Совпадение слова с запросом: по основе; префиксом — только явно переданная `prefixStem`. */
export function matcher(stems: string[], prefixStem: string | null): Matcher {
  const exact = new Set(stems);
  const prefix = prefixStem !== null && stems.includes(prefixStem) ? prefixStem : undefined;
  return (word) => {
    const s = stemWord(word);
    return exact.has(s) || (prefix !== undefined && s.startsWith(prefix));
  };
}

function firstMatch(text: string, match: Matcher): { start: number; end: number } | null {
  for (const t of tokens(text)) if (match(t.word)) return t;
  return null;
}

/**
 * Фрагмент ~160 символов вокруг первого совпавшего слова исходного текста и диапазоны всех совпадений в нём
 * `[начало, конец)` в координатах строки фрагмента.
 */
export function snippetAround(text: string, match: Matcher, size = SNIPPET_CHARS): Snippet | null {
  const hit = firstMatch(text, match);
  if (!hit) return null;
  let start = Math.max(0, hit.start - Math.floor(size / 3));
  let end = Math.min(text.length, start + size);
  start = Math.max(0, Math.min(start, end - size));
  // Границы — по пробелу, чтобы не резать слова.
  if (start > 0) {
    const space = text.lastIndexOf(' ', start);
    const nl = text.lastIndexOf('\n', start);
    const b = Math.max(space, nl);
    if (b >= 0 && hit.start - b < size) start = b + 1;
  }
  if (end < text.length) {
    const space = text.indexOf(' ', end);
    if (space >= 0 && space - end < 30) end = space;
  }
  const body = text.slice(start, end).replace(/\s+/g, ' ');
  const lead = start > 0 ? '…' : '';
  const tail = end < text.length ? '…' : '';
  // Пересчёт диапазонов после схлопывания пробелов: ищем совпадения уже во фрагменте.
  const ranges: [number, number][] = [];
  for (const t of tokens(body)) if (match(t.word)) ranges.push([t.start + lead.length, t.end + lead.length]);
  return { text: `${lead}${body}${tail}`, ranges };
}

/** Начало текста без подсветки: ~160 символов по границе слова. */
export function leadingSnippet(text: string, size = SNIPPET_CHARS): Snippet | null {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat === '') return null;
  if (flat.length <= size) return { text: flat, ranges: [] };
  let cut = flat.slice(0, size);
  const space = cut.lastIndexOf(' ');
  if (space > size * 0.6) cut = cut.slice(0, space);
  return { text: `${cut}…`, ranges: [] };
}

/**
 * Фрагмент из текста; если совпадение только в заголовке или описании — описание.
 * `text: null` — совпадения в тексте нет (по FTS5), текст не читается и не сканируется.
 */
export function buildSnippet(source: { text: string | null; description: string | null }, match: Matcher): Snippet | null {
  const fromText = source.text ? snippetAround(source.text, match) : null;
  if (fromText) return fromText;
  if (!source.description) return null;
  return snippetAround(source.description, match) ?? leadingSnippet(source.description);
}
