import type Database from 'better-sqlite3';
import type { JobQueue } from '../jobs/queue';

/**
 * Таблица векторов `chunk_vecs` (vec0, cosine, rowid = chunks.id). Создаётся при старте, а не миграцией:
 * имя модели и размерность хранятся в app_meta. Сменились — таблица пересоздаётся, фрагменты очищаются,
 * все записи получают задачу `embed`.
 */

const META_MODEL = 'embed_model';
const META_DIM = 'embed_dim';

export type VecTableResult = { created: boolean; reindexed: boolean };

export function ensureVecTable(db: Database.Database, jobs: JobQueue, model: string, dim: number): VecTableResult {
  if (!Number.isInteger(dim) || dim <= 0 || dim > 8192) throw new Error(`неверная размерность ${dim}`);
  return db.transaction(() => {
    const meta = (key: string) => db.prepare('SELECT value FROM app_meta WHERE key = ?').pluck().get(key) as string | undefined;
    const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'chunk_vecs'").get() !== undefined;
    const same = exists && meta(META_MODEL) === model && meta(META_DIM) === String(dim);
    if (same) return { created: false, reindexed: false };
    const hadModel = meta(META_MODEL) !== undefined;
    if (exists) db.exec('DROP TABLE chunk_vecs');
    db.exec(`CREATE VIRTUAL TABLE chunk_vecs USING vec0 (embedding float[${dim}] distance_metric=cosine)`);
    db.prepare('DELETE FROM chunks').run();
    const setMeta = db.prepare('INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value');
    setMeta.run(META_MODEL, model);
    setMeta.run(META_DIM, String(dim));
    // Смена модели: все записи заново. Первый запуск: задачи ставит backfill (у записей без задач).
    let reindexed = false;
    if (hadModel || exists) {
      for (const id of db.prepare('SELECT id FROM records').pluck().all() as string[]) jobs.enqueue(id, 'embed');
      reindexed = true;
    }
    return { created: true, reindexed };
  })();
}

/** Вектор как BLOB float32 для vec0. */
export function vecBlob(v: Float32Array): Buffer {
  return Buffer.from(v.buffer, v.byteOffset, v.byteLength);
}
