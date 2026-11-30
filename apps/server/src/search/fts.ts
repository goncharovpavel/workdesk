import type { ListItem, RecordFilter } from '@workdesk/shared';
import { toListItem } from '../records/routes';
import type { RecordsRepo } from '../records/repo';
import { MAX_QUERY_TOKENS, parseQuery } from './query';
import { buildSnippet, leadingSnippet, matcher } from './snippet';

/** Полнотекстовый список: записи по bm25 с фрагментом и подсветкой; при малом числе строгих — мягкий добор. */

/** Меньше этого числа строгих записей — включается добор по любой из содержательных основ. */
export const SOFT_MIN_HITS = 5;
/** Минимум совпавших содержательных основ мягкого добора для подсветки: max(2, ⌈n/2⌉). */
export const SOFT_HIGHLIGHT_MIN = 2;

export type FtsHit = {
  seq: number;
  item: ListItem;
  /** Запись добавлена мягким добором, а не строгим `AND`. */
  soft: boolean;
};

export type FtsOptions = { soft?: boolean };

export function ftsHits(
  repo: RecordsRepo,
  q: string,
  limit: number,
  filter: RecordFilter = 'all',
  aiConfigured = true,
  { soft = true }: FtsOptions = {},
): FtsHit[] {
  const parsed = parseQuery(q);
  if (!parsed.match) return [];
  let hits: { seq: number }[];
  try {
    hits = repo.search(parsed.match, limit, filter);
  } catch {
    // Запрос строится только из основ в кавычках, но любой сбой FTS5 — пустой ответ, не 500.
    return [];
  }

  // Добор: только если строгих мало и мягкое выражение отличается от строгого.
  const strictSeqs = new Set(hits.map((hit) => hit.seq));
  let extra: number[] = [];
  const counts = new Map<number, number>();
  if (soft && parsed.softMatch !== null && hits.length < SOFT_MIN_HITS) {
    try {
      const candidates = repo.search(parsed.softMatch, limit, filter).filter((hit) => !strictSeqs.has(hit.seq));
      if (candidates.length > 0) {
        // Сколько разных содержательных основ совпало: запрос FTS5 на каждую основу, только по найденным rowid.
        const seqs = candidates.map((hit) => hit.seq);
        for (const stem of parsed.content.slice(0, MAX_QUERY_TOKENS)) {
          // Последняя основа ищется префиксом — она же должна засчитываться при наборе («вишл»).
          const expression = stem === parsed.prefixStem ? `"${stem}"*` : `"${stem}"`;
          for (const seq of repo.matchRows(expression, seqs)) counts.set(seq, (counts.get(seq) ?? 0) + 1);
        }
        const bm25Rank = new Map(candidates.map((hit, i) => [hit.seq, i]));
        candidates.sort((a, b) => (counts.get(b.seq) ?? 0) - (counts.get(a.seq) ?? 0) || bm25Rank.get(a.seq)! - bm25Rank.get(b.seq)!);
        extra = candidates.map((hit) => hit.seq);
      }
    } catch {
      // Сбой мягкого добора не должен ломать строгую выдачу.
      extra = [];
    }
  }

  const contentMatch = matcher(parsed.content, parsed.prefixStem);
  // Текст читается и сканируется только у записей, где совпадение есть в колонке текста;
  // у остальных (совпало в заголовке или описании) фрагмент — из описания.
  // Ищем только содержательные основы: служебные слова не должны выбирать место фрагмента.
  const inText = new Map<number, boolean>();
  const markText = (match: string | null, seqs: number[]): void => {
    if (match === null) return;
    try {
      for (const seq of repo.textMatches(match, seqs)) inText.set(seq, true);
    } catch {
      // нет данных о совпадении в тексте — фрагмент из описания
    }
  };
  markText(parsed.contentMatch, hits.map((hit) => hit.seq));
  if (extra.length > 0) markText(parsed.softMatch, extra);

  /** Мягкий добор подсвечивается, только если совпало достаточно разных содержательных основ. */
  const highlightThreshold = Math.max(SOFT_HIGHLIGHT_MIN, Math.ceil(parsed.content.length / 2));
  const out: FtsHit[] = [];
  const add = (seq: number, isSoft: boolean, highlighted: boolean): void => {
    const row = repo.getBySeq(seq);
    if (!row) return;
    const item = toListItem(row, { aiConfigured });
    if (!highlighted) {
      // Служебные и случайные слова не центрируют фрагмент: начало пересказа или описания, иначе текста.
      const description = row.ai_summary ?? row.description;
      item.snippet = leadingSnippet(description ?? '') ?? leadingSnippet(repo.text(row.id));
      out.push({ seq, item, soft: isSoft });
      return;
    }
    // Описание для фрагмента: описание карточки, а если совпало только в пересказе — пересказ.
    const description = [row.description, row.ai_summary].filter(Boolean).join(' ') || null;
    item.snippet = buildSnippet({ text: inText.get(seq) ? repo.text(row.id) : null, description }, contentMatch);
    out.push({ seq, item, soft: isSoft });
  };

  for (const hit of hits) add(hit.seq, false, true);
  for (const seq of extra) add(seq, true, (counts.get(seq) ?? 0) >= highlightThreshold);
  return out.slice(0, limit);
}

/** Только полнотекстовый поиск (как до этапа 4). */
export function search(repo: RecordsRepo, q: string, limit: number, filter: RecordFilter = 'all'): ListItem[] {
  return ftsHits(repo, q, limit, filter).map((hit) => hit.item);
}
