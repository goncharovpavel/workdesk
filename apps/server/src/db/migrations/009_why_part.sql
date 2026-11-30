-- Этап 10b: «Зачем» — отдельная часть векторов записи.
-- CHECK в SQLite на месте не меняется: таблица пересоздаётся с сохранением id (rowid в chunk_vecs).
CREATE TABLE chunks_new (
  id INTEGER PRIMARY KEY,
  record_id TEXT NOT NULL REFERENCES records (id) ON DELETE CASCADE,
  part TEXT NOT NULL CHECK (part IN ('card', 'text', 'summary', 'why')),
  ord INTEGER NOT NULL,
  text TEXT NOT NULL,
  -- Версия записи (card, text, why) или ничего не значит (summary: сверяется по тексту пересказа).
  rev INTEGER NOT NULL
);
INSERT INTO chunks_new (id, record_id, part, ord, text, rev)
  SELECT id, record_id, part, ord, text, rev FROM chunks;
DROP TABLE chunks;
ALTER TABLE chunks_new RENAME TO chunks;
CREATE INDEX chunks_record ON chunks (record_id, part);

-- Пересчёт старых «Зачем» через обычную очередь: при старте задачи ждут модель, как и остальные.
INSERT INTO jobs (record_id, kind, status, content_rev, attempts, run_after, last_error, updated_at)
  SELECT r.id, 'embed', 'pending', r.content_rev, 0, CAST(strftime('%s', 'now') AS INTEGER) * 1000, NULL,
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  FROM records r
  WHERE r.kind = 'bookmark' AND r.why IS NOT NULL AND trim(r.why) <> ''
  ON CONFLICT (record_id, kind) DO UPDATE SET status = excluded.status, content_rev = excluded.content_rev,
    attempts = 0, run_after = excluded.run_after, last_error = NULL, updated_at = excluded.updated_at;
