-- Этап 3a: «зачем» и «прочитать позже» у записи; статус `updated` у нажатия (обновление закладки).

ALTER TABLE records ADD COLUMN why TEXT;
-- NULL — не отмечено; иначе когда отмечено.
ALTER TABLE records ADD COLUMN read_later_at TEXT;

-- CHECK в SQLite на месте не меняется: таблица пересоздаётся с копированием строк.
-- На captures никто не ссылается, поэтому DROP безопасен и при включённых внешних ключах.
CREATE TABLE captures_new (
  capture_id TEXT PRIMARY KEY,
  record_id TEXT NOT NULL REFERENCES records (id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('saved', 'exists', 'updated')),
  created_at TEXT NOT NULL
);
INSERT INTO captures_new (capture_id, record_id, status, created_at)
  SELECT capture_id, record_id, status, created_at FROM captures;
DROP TABLE captures;
ALTER TABLE captures_new RENAME TO captures;
CREATE INDEX captures_record ON captures (record_id);
