import { stemWord, tokens } from './stem';
import { isStopStem } from './stopwords';

export const MAX_QUERY_TOKENS = 12;

export type ParsedQuery = {
  /** Основы слов запроса по порядку. */
  stems: string[];
  /** Основы без служебных слов, по порядку, без повторов. */
  content: string[];
  /** Последнее слово ищется префиксом (запрос не кончается пробелом). */
  prefixLast: boolean;
  /** Основа, которая реально ищется префиксом: последнее слово без завершающего пробела, иначе null. */
  prefixStem: string | null;
  /** Строгое выражение для FTS5 MATCH (AND всех основ) или null, если искать нечего. */
  match: string | null;
  /** OR содержательных основ: где в тексте есть хоть одно содержательное совпадение; null — содержательных нет. */
  contentMatch: string | null;
  /** Мягкое выражение FTS5: любая из содержательных основ; null — если оно не отличается от строгого. */
  softMatch: string | null;
};

/**
 * Запрос → FTS5 MATCH: каждая основа в кавычках, через AND, не больше 12; последняя — префиксом.
 * В основах только буквы и цифры, так что синтаксис FTS5 (кавычки, `:`, `*`, `NEAR(`, `-`) из ввода не проходит.
 * `softMatch` — те же основы без служебных слов через OR; префикс — только если последнее слово запроса содержательное.
 */
export function parseQuery(input: string): ParsedQuery {
  const words = [...tokens(input)].slice(0, MAX_QUERY_TOKENS);
  const stems = words.map((t) => stemWord(t.word)).filter((s) => s.length > 0);
  if (stems.length === 0) return { stems: [], content: [], prefixLast: false, prefixStem: null, match: null, contentMatch: null, softMatch: null };
  const lastWord = words[words.length - 1]!;
  // Префикс только если после последнего слова ничего нет (идёт набор).
  const prefixLast = lastWord.end === input.length && !/\s$/.test(input);
  const prefixStem = prefixLast ? stems[stems.length - 1]! : null;
  const parts = stems.map((s, i) => (i === stems.length - 1 && prefixStem !== null ? `"${s}"*` : `"${s}"`));
  const match = parts.join(' AND ');

  const content: string[] = [];
  const seen = new Set<string>();
  for (const stem of stems) {
    if (isStopStem(stem) || seen.has(stem)) continue;
    seen.add(stem);
    content.push(stem);
  }
  // Служебное последнее слово в мягком выражении не попадает — префикса там нет.
  const softPrefix = prefixStem !== null && content.includes(prefixStem) ? prefixStem : null;
  const softParts = content.map((stem) => (stem === softPrefix ? `"${stem}"*` : `"${stem}"`));
  const contentMatch = softParts.join(' OR ');
  return { stems, content, prefixLast, prefixStem, match, contentMatch: contentMatch === '' ? null : contentMatch, softMatch: contentMatch === '' || contentMatch === match ? null : contentMatch };
}
