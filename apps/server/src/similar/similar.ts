import type { ListItem, SimilarState } from '@workdesk/shared';
import type { EmbedService } from '../embed/service';
import type { RecordsRepo } from '../records/repo';
import { toListItem } from '../records/routes';
import { vectorHits } from '../search/hybrid';

/**
 * «Похожие записи» по локальным векторам, без внешнего AI.
 * Вектор записи — среднее свежих фрагментов (пересказ, карточка, первые 16 фрагментов текста); «Зачем»
 * не участвует. Затем нормировка.
 * Поиск — KNN по chunk_vecs; свои фрагменты отбрасываются, запись оценивается лучшим фрагментом.
 * Кандидаты с одинаковым непустым текстом схлопываются в самую новую запись; порог — SIMILAR_MAX_DISTANCE.
 */

export const SIMILAR_LIMIT = 5;
export const SIMILAR_TEXT_CHUNKS = 16;
/** Косинусное расстояние: дальше — не похожая. Подобрано замером на eval/: ближайшая своя — до 0,509, ближайшая чужая — от 0,429, группы в первых 3 — 7 из 7. */
export const SIMILAR_MAX_DISTANCE = 0.55;

export type SimilarHit = { item: ListItem; distance: number };
export type SimilarResult = { state: SimilarState; hits: SimilarHit[] };

type ChunkRow = { id: number; part: 'card' | 'text' | 'summary' | 'why'; ord: number; text: string; rev: number; embedding: Buffer };

const squash = (text: string): string => text.replace(/\s+/g, ' ').trim();

function toVector(buf: Buffer): Float32Array {
  const out = new Float32Array(Math.floor(buf.length / 4));
  for (let i = 0; i < out.length; i++) out[i] = buf.readFloatLE(i * 4);
  return out;
}

function normalize(v: Float32Array): Float32Array | null {
  let norm = 0;
  for (let i = 0; i < v.length; i++) norm += v[i]! * v[i]!;
  norm = Math.sqrt(norm);
  if (!(norm > 0)) return null;
  for (let i = 0; i < v.length; i++) v[i]! /= norm;
  return v;
}

/** Вектор записи из свежих фрагментов; null — свежих нет (`pending`) или они нулевые. */
function recordVector(repo: RecordsRepo, recordId: string): Float32Array | null {
  const db = repo.db;
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'chunk_vecs'").get() === undefined) return null;
  const row = repo.get(recordId);
  if (!row) return null;
  const summary = (db.prepare('SELECT summary FROM record_ai WHERE record_id = ?').pluck().get(recordId) as string | undefined) ?? null;
  const chunks = db
    .prepare(`SELECT c.id, c.part, c.ord, c.text, c.rev, v.embedding
      FROM chunks c JOIN chunk_vecs v ON v.rowid = c.id
      WHERE c.record_id = ? ORDER BY c.part, c.ord`)
    .all(recordId) as ChunkRow[];
  const fresh = chunks.filter((c) => {
    if (c.part === 'why') return false;
    if (c.part === 'summary') return summary !== null && c.text === summary;
    if (c.part === 'card') return c.rev === row.content_rev;
    return c.rev === row.content_rev && c.ord < SIMILAR_TEXT_CHUNKS;
  });
  if (fresh.length === 0) return null;
  const dim = Math.floor(fresh[0]!.embedding.length / 4);
  if (dim === 0) return null;
  const sum = new Float32Array(dim);
  for (const c of fresh) {
    const v = toVector(c.embedding);
    if (v.length !== dim) continue;
    for (let i = 0; i < dim; i++) sum[i]! += v[i]!;
  }
  return normalize(sum);
}

/**
 * Похожие записи. `maxDistance` — для замера без порога (2 — максимум косинусного расстояния).
 * Модель эмбеддингов не вызывается: векторы уже лежат в базе.
 */
export function similarRecords(
  repo: RecordsRepo,
  embed: EmbedService | null,
  recordId: string,
  { maxDistance = SIMILAR_MAX_DISTANCE, limit = SIMILAR_LIMIT }: { maxDistance?: number; limit?: number } = {},
): SimilarResult {
  const row = repo.get(recordId);
  if (!row) return { state: 'unavailable', hits: [] };
  if (!embed || !embed.available()) return { state: 'unavailable', hits: [] };
  const vector = recordVector(repo, recordId);
  if (!vector) return { state: 'pending', hits: [] };

  const sourceText = squash(repo.text(recordId));
  const hits = vectorHits(repo, vector, 'all', {
    maxDistance,
    limit: Math.max(1000, limit * 10),
    freshOnly: true,
    excludeParts: ['why'],
  }).filter((h) => h.recordId !== recordId);

  // Одинаковый непустой текст — копии одной страницы: остаётся самая новая запись.
  // Читаем тексты кандидатов только до порога и до момента, когда набрано `limit` групп:
  // следующий кандидат дальше последней принятой группы уже не изменит ответ.
  const byText = new Map<string, { seq: number; distance: number; item: ListItem }>();
  const seenRecords = new Set<string>();
  const ordered = (): { seq: number; distance: number; item: ListItem }[] =>
    [...byText.values()].sort((a, b) => a.distance - b.distance || b.seq - a.seq);
  for (const hit of hits) {
    // «Зачем» не участвует в похожих ни вектором записи, ни кандидатом.
    if (hit.part === 'why') continue;
    if (hit.distance > maxDistance) break;
    if (byText.size >= limit) {
      const boundary = ordered()[limit - 1]?.distance;
      if (boundary !== undefined && hit.distance > boundary + 1e-6) break;
    }
    if (seenRecords.has(hit.recordId)) continue;
    seenRecords.add(hit.recordId);
    const candidate = repo.get(hit.recordId);
    if (!candidate) continue;
    const text = squash(repo.text(hit.recordId));
    if (text !== '' && text === sourceText) continue;
    if (text === '') {
      byText.set(`id:${hit.recordId}`, { seq: hit.seq, distance: hit.distance, item: toListItem(candidate) });
    } else {
      const previous = byText.get(text);
      // Копии с одинаковым текстом стоят рядом: самая новая заменит старую в том же окне расстояний.
      if (!previous || candidate.seq > previous.seq) byText.set(text, { seq: candidate.seq, distance: hit.distance, item: toListItem(candidate) });
    }
  }

  const items = ordered()
    .slice(0, limit)
    .map((v) => ({ item: v.item, distance: v.distance }));
  return { state: 'ok', hits: items };
}
