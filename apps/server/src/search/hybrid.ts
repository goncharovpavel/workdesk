import type { ListItem, RecordFilter, SearchMode, Snippet } from '@workdesk/shared';
import type { EmbedService } from '../embed/service';
import { vecBlob } from '../embed/vec';
import { FILTER_SQL } from '../records/filter';
import { toListItem } from '../records/routes';
import type { RecordsRepo } from '../records/repo';
import { ftsHits } from './fts';
import { leadingSnippet } from './snippet';

/**
 * Гибридный поиск: полнотекстовый список (до 50) и векторный (фрагменты → записи по лучшему фрагменту,
 * с порогом расстояния), слияние Reciprocal Rank Fusion, k = 60. При равенстве выше строгая запись,
 * затем запись выше в векторном, затем — в мягком доборе.
 * Без векторов (запрос короче 3 букв, модель недоступна, эмбеддинг не пришёл за 3 с) — только полнотекстовый.
 */

/** Косинусное расстояние: дальше — не результат. Подобрано замером на eval/: с 0,62 по 0,70 ожидаемых в пределах порога одинаково, на 0,68 вдвое больше чужих, первый negative — на 0,75. */
export const VECTOR_MAX_DISTANCE = 0.65;
export const RRF_K = 60;
/**
 * Сдвиг места для мягкого добора: добор — совпадение по одному случайному слову, и без сдвига его первая
 * запись делила бы 1/61 с первой векторной и выигрывала ничью. Замер этапа 8: hybrid hit@1 0.968 → 0.677.
 */
export const SOFT_RANK_OFFSET = 10;
export const QUERY_EMBED_TIMEOUT_MS = 3000;
export const FTS_LIMIT = 50;
export const VECTOR_LIMIT = 50;
/** Ближайших фрагментов для группировки (максимум vec0 — 4096). */
export const KNN_CHUNKS = 2048;
/** Начало лучшего фрагмента у найденных только по смыслу. */
export const MEANING_SNIPPET_CHARS = 240;
/** Минимум букв и цифр в запросе для векторного поиска. */
export const MIN_VECTOR_CHARS = 3;

export type VectorHit = { seq: number; recordId: string; distance: number; part: string; text: string };

export type SearchDeps = {
  repo: RecordsRepo;
  embed: EmbedService | null;
  aiConfigured?: boolean;
  maxDistance?: number;
  queryTimeoutMs?: number;
};

export type SearchRunMode = SearchMode | 'vector';

/**
 * Записи по смыслу: лучший фрагмент каждой записи (включая пересказ), ближние первыми.
 * Фильтр применяется до обрезки: при `notes` и `readLater` расстояние считается только по фрагментам подходящих записей.
 */
export function vectorHits(
  repo: RecordsRepo,
  query: Float32Array,
  filter: RecordFilter,
  {
    maxDistance = VECTOR_MAX_DISTANCE,
    limit = VECTOR_LIMIT,
    perRecord = 1,
    freshOnly = false,
    excludeParts = [],
  }: { maxDistance?: number; limit?: number; perRecord?: number; freshOnly?: boolean; excludeParts?: readonly string[] } = {},
): VectorHit[] {
  const db = repo.db;
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'chunk_vecs'").get() === undefined) return [];
  const blob = vecBlob(query);
  // Устаревшие фрагменты (текст изменили, эмбеддинг ещё не пересчитан) не должны попадать в ответ AI.
  const fresh = freshOnly ? ' AND c.rev = r.content_rev' : '';
  let rows: VectorHit[];
  if (filter === 'all') {
    rows = db
      .prepare(`WITH knn AS (SELECT rowid, distance FROM chunk_vecs WHERE embedding MATCH ? AND k = ?)
        SELECT r.seq, c.record_id AS recordId, knn.distance, c.part, c.text
        FROM knn JOIN chunks c ON c.id = knn.rowid JOIN records r ON r.id = c.record_id
        WHERE 1 = 1${fresh}
        ORDER BY knn.distance`)
      .all(blob, KNN_CHUNKS) as VectorHit[];
  } else {
    rows = db
      .prepare(`SELECT r.seq, c.record_id AS recordId, vec_distance_cosine(v.embedding, ?) AS distance, c.part, c.text
        FROM records r JOIN chunks c ON c.record_id = r.id JOIN chunk_vecs v ON v.rowid = c.id
        WHERE ${FILTER_SQL[filter]}${fresh} ORDER BY distance`)
      .all(blob) as VectorHit[];
  }
  // Группировка: оценка записи — лучший из её фрагментов. Тред с десятками похожих фрагментов — одно место.
  // `perRecord` > 1 (для «Спросить AI») отдаёт ещё и следующие лучшие фрагменты записи.
  const best = new Map<number, VectorHit[]>();
  for (const row of rows) {
    if (row.distance > maxDistance) continue;
    if (excludeParts.includes(row.part)) continue;
    const list = best.get(row.seq);
    if (!list) best.set(row.seq, [row]);
    else if (list.length < perRecord) list.push(row);
  }
  return [...best.values()]
    .sort((a, b) => a[0]!.distance - b[0]!.distance || b[0]!.seq - a[0]!.seq)
    .slice(0, limit)
    .flat();
}

export type Fused = {
  seq: number;
  score: number;
  /** Место среди строгих полнотекстовых записей; null — только добор или только вектор. */
  ftsRank: number | null;
  /** Место в мягком доборе (с 1); null — строгая запись или только вектор. */
  softRank: number | null;
  vecRank: number | null;
};

/**
 * Reciprocal Rank Fusion: строгие — 1/(k + место), добор — 1/(k + SOFT_RANK_OFFSET + место в доборе).
 * Добор с вектором не поднимается выше первой векторной записи; при равенстве — выше строгая,
 * затем векторная, затем запись с лучшим местом в доборе.
 */
export function rrf(fts: number[], vec: number[], k: number = RRF_K, soft: ReadonlySet<number> = new Set()): Fused[] {
  const map = new Map<number, Fused>();
  const get = (seq: number) => {
    let f = map.get(seq);
    if (!f) map.set(seq, (f = { seq, score: 0, ftsRank: null, softRank: null, vecRank: null }));
    return f;
  };
  let ftsPlace = 0;
  let softPlace = 0;
  for (const seq of fts) {
    const f = get(seq);
    if (f.ftsRank !== null || f.softRank !== null) continue;
    if (soft.has(seq)) {
      f.softRank = ++softPlace;
      f.score += 1 / (k + SOFT_RANK_OFFSET + f.softRank);
    } else {
      f.ftsRank = ++ftsPlace;
      f.score += 1 / (k + f.ftsRank);
    }
  }
  vec.forEach((seq, i) => {
    const f = get(seq);
    if (f.vecRank !== null) return;
    f.vecRank = i + 1;
    const vectorScore = 1 / (k + i + 1);
    if (f.softRank === null) {
      f.score += vectorScore;
      return;
    }
    // Добор — совпадение по одному случайному слову, поэтому его сумма с вектором не должна обгонять
    // первую векторную запись (замер этапа 8: hybrid hit@1 0.968 → 0.677). При равенстве её место
    // в векторе выше, а порядок сортировки уже решает ничью в пользу векторной записи.
    f.score = Math.min(f.score + vectorScore, 1 / (k + 1));
  });
  const rank = (r: number | null) => r ?? Number.POSITIVE_INFINITY;
  return [...map.values()].sort((a, b) => b.score - a.score || rank(a.ftsRank) - rank(b.ftsRank) || rank(a.vecRank) - rank(b.vecRank) || rank(a.softRank) - rank(b.softRank));
}

/** Начало фрагмента ~240 символов, по границе слова, без подсветки. */
export function meaningSnippet(text: string, size = MEANING_SNIPPET_CHARS): Snippet {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= size) return { text: flat, ranges: [] };
  let cut = flat.slice(0, size);
  const space = cut.lastIndexOf(' ');
  if (space > size * 0.6) cut = cut.slice(0, space);
  return { text: `${cut}…`, ranges: [] };
}

/** Буквы и цифры запроса — меньше трёх, и векторный поиск не нужен. */
export function vectorWorthy(q: string): boolean {
  return (q.match(/[\p{L}\p{N}]/gu)?.length ?? 0) >= MIN_VECTOR_CHARS;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | null> {
  let t: NodeJS.Timeout | undefined;
  return Promise.race([p.catch(() => null), new Promise<null>((r) => (t = setTimeout(() => r(null), ms)))]).finally(() => clearTimeout(t));
}

export type SearchResult = { mode: SearchRunMode; items: ListItem[]; vector: VectorHit[]; semantic?: 'loading' | 'unavailable' };

/**
 * Поиск в режиме `hybrid` (по умолчанию), `fts` или `vector` (только для замера).
 * `mode` в ответе — реально использованный. `soft: false` отключает мягкий добор (замер строгого поиска).
 * `queryDelayMs` — поддельная задержка эмбеддинга запроса для e2e (сверх таймаута → полнотекстовый ответ).
 */
export async function searchRecords(
  deps: SearchDeps,
  q: string,
  { limit = 20, filter = 'all', mode = 'hybrid', perRecord = 1, freshOnly = false, soft = true, queryDelayMs = 0 }: { limit?: number; filter?: RecordFilter; mode?: SearchRunMode; perRecord?: number; freshOnly?: boolean; soft?: boolean; queryDelayMs?: number } = {},
): Promise<SearchResult> {
  const { repo } = deps;
  const aiConfigured = deps.aiConfigured ?? true;
  const fts = mode === 'vector' ? [] : ftsHits(repo, q, FTS_LIMIT, filter, aiConfigured, { soft });
  const semanticWanted = mode === 'hybrid' && vectorWorthy(q);

  let vector: VectorHit[] | null = null;
  if (mode !== 'fts' && deps.embed && deps.embed.available() && vectorWorthy(q)) {
    const query = (async () => {
      if (queryDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, queryDelayMs));
      return deps.embed!.embedQuery(q);
    })();
    const qvec = await withTimeout(query, deps.queryTimeoutMs ?? QUERY_EMBED_TIMEOUT_MS);
    // На одну часть больше: если лучший фрагмент — «Зачем», нужен следующий, чтобы показать его в строке.
    if (qvec) vector = vectorHits(repo, qvec, filter, { maxDistance: deps.maxDistance ?? VECTOR_MAX_DISTANCE, perRecord: perRecord + 1, freshOnly });
  }

  if (vector === null) {
    if (mode === 'vector') return { mode: 'vector', items: [], vector: [] };
    // Модель доступна, но не успела (загружается/выгружена/таймаут) или недоступна совсем.
    const semantic: SearchResult['semantic'] = semanticWanted ? (deps.embed && deps.embed.available() ? 'loading' : 'unavailable') : undefined;
    return { mode: 'fts', items: fts.slice(0, limit).map((h) => ({ ...h.item, match: 'text' })), vector: [], ...(semantic ? { semantic } : {}) };
  }

  const bySeq = new Map(fts.map((h) => [h.seq, h.item]));
  // Первое вхождение записи в `vector` — её лучший фрагмент; остальные (perRecord > 1) — для контекста ответа.
  const vecSeqs = [...new Set(vector.map((v) => v.seq))];
  const order = mode === 'vector' ? vecSeqs.map((seq) => ({ seq })) : rrf(fts.map((h) => h.seq), vecSeqs, RRF_K, new Set(fts.filter((h) => h.soft).map((h) => h.seq)));
  const items: ListItem[] = [];
  for (const { seq } of order) {
    if (items.length >= limit) break;
    const textItem = bySeq.get(seq);
    if (textItem) {
      const foundVector = vector.some((v) => v.seq === seq);
      items.push({ ...textItem, match: foundVector ? 'both' : 'text' });
      continue;
    }
    const row = repo.getBySeq(seq);
    if (!row) continue;
    // «Зачем» показывается в строке отдельно: фрагмент — следующая лучшая часть записи.
    const v = vector.find((hit) => hit.seq === seq && hit.part !== 'why');
    const item = toListItem(row, { aiConfigured });
    if (v) {
      items.push({ ...item, snippet: meaningSnippet(v.text), match: 'meaning' });
    } else {
      const fallback = leadingSnippet(item.description ?? '') ?? leadingSnippet(repo.text(row.id));
      items.push({ ...item, ...(fallback ? { snippet: fallback } : {}), match: 'meaning' });
    }
  }
  return { mode: mode === 'vector' ? 'vector' : 'hybrid', items, vector };
}
