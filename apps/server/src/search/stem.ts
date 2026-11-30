import snowball from 'snowball-stemmers';

/**
 * Токены — буквы и цифры (`/[\p{L}\p{N}]+/gu`), нижний регистр, `ё` → `е`.
 * Кириллица — Snowball russian, латиница — Snowball english, остальное как есть.
 * Одна и та же функция для индекса и для запроса.
 */
const TOKEN = /[\p{L}\p{N}]+/gu;
const CYRILLIC = /\p{Script=Cyrillic}/u;
const LATIN = /\p{Script=Latin}/u;
/** Слишком длинные «слова» (base64, хеши) в индекс не идут как есть: обрезаются. */
const MAX_TOKEN = 64;

const russian = snowball.newStemmer('russian');
const english = snowball.newStemmer('english');

export type Token = { word: string; start: number; end: number };

export function normalizeWord(word: string): string {
  return word.toLowerCase().replace(/ё/g, 'е').slice(0, MAX_TOKEN);
}

export function stemWord(word: string): string {
  const w = normalizeWord(word);
  if (CYRILLIC.test(w)) return russian.stem(w);
  if (LATIN.test(w)) return english.stem(w);
  return w;
}

/** Слова с позициями в исходной строке (для фрагмента). */
export function* tokens(text: string): Generator<Token> {
  for (const m of text.matchAll(TOKEN)) {
    const start = m.index ?? 0;
    yield { word: m[0], start, end: start + m[0].length };
  }
}

/** Строка основ через пробел — то, что хранится в FTS5. */
export function stemText(text: string): string {
  const out: string[] = [];
  for (const t of tokens(text)) out.push(stemWord(t.word));
  return out.join(' ');
}
