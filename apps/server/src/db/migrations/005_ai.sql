-- Этап 4: тип записи, результат AI, правила доменов, очередь задач, фрагменты для эмбеддингов.
-- Таблица векторов chunk_vecs (vec0) создаётся в коде при старте: имя модели и размерность — в app_meta.

-- NULL — тип ещё не определён.
ALTER TABLE records ADD COLUMN type TEXT CHECK (type IN ('article', 'discussion', 'service', 'tool', 'note', 'other'));
-- manual в этом этапе никто не ставит, но обработка его уже уважает (этап 6).
ALTER TABLE records ADD COLUMN type_source TEXT CHECK (type_source IN ('rule', 'ai', 'manual', 'note'));
-- Версия содержимого: растёт при «Обновить закладку», правке текста заметки и переключении «Приватная».
ALTER TABLE records ADD COLUMN content_rev INTEGER NOT NULL DEFAULT 1;

UPDATE records SET type = 'note', type_source = 'note' WHERE kind = 'note';

CREATE TABLE record_ai (
  record_id TEXT PRIMARY KEY REFERENCES records (id) ON DELETE CASCADE,
  -- NULL у заметок: заголовок заметки — её первая строка.
  title TEXT,
  summary TEXT NOT NULL,
  -- JSON-массив строк.
  tags TEXT NOT NULL,
  -- JSON-объект полей по типу.
  fields TEXT NOT NULL,
  model TEXT NOT NULL,
  content_rev INTEGER NOT NULL,
  processed_at TEXT NOT NULL
);

CREATE TABLE domain_rules (
  domain TEXT PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('article', 'discussion', 'service', 'tool', 'other')),
  created_at TEXT NOT NULL
);

INSERT INTO domain_rules (domain, type, created_at) VALUES
  ('reddit.com', 'discussion', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('news.ycombinator.com', 'discussion', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('github.com', 'tool', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('habr.com', 'article', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('medium.com', 'article', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

CREATE TABLE jobs (
  id INTEGER PRIMARY KEY,
  record_id TEXT NOT NULL REFERENCES records (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('embed', 'ai')),
  status TEXT NOT NULL CHECK (status IN ('pending', 'running', 'done', 'error', 'skipped')),
  -- Версия записи, с которой задача поставлена; завершение — только при совпадении.
  content_rev INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  -- Время (мс с эпохи), раньше которого задачу не начинать.
  run_after INTEGER NOT NULL,
  last_error TEXT,
  updated_at TEXT NOT NULL,
  UNIQUE (record_id, kind)
);
CREATE INDEX jobs_ready ON jobs (kind, status, run_after);

CREATE TABLE chunks (
  id INTEGER PRIMARY KEY,
  record_id TEXT NOT NULL REFERENCES records (id) ON DELETE CASCADE,
  part TEXT NOT NULL CHECK (part IN ('card', 'text', 'summary')),
  ord INTEGER NOT NULL,
  text TEXT NOT NULL,
  -- Версия записи (card, text) или ничего не значит (summary: сверяется по тексту пересказа).
  rev INTEGER NOT NULL
);
CREATE INDEX chunks_record ON chunks (record_id, part);
