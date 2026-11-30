-- Этап 2: закладки, карточки, тексты, приём по captureId, полнотекстовый индекс.

CREATE TABLE records (
  -- seq — внутренний порядковый номер: rowid в FTS5 и курсор ленты.
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('bookmark', 'note')),
  url TEXT,
  url_key TEXT,
  host TEXT,
  tab_title TEXT,
  captured_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  text_source TEXT CHECK (text_source IN ('extractor', 'readability', 'visible', 'none')),
  extractor TEXT,
  text_truncated INTEGER NOT NULL DEFAULT 0,
  card_only INTEGER NOT NULL DEFAULT 0,
  thumb_name TEXT,
  discussion_saved INTEGER,
  discussion_total INTEGER
);

CREATE UNIQUE INDEX records_bookmark_url_key ON records (url_key) WHERE kind = 'bookmark';

-- Карточка страницы как пришла со страницы; поля AI будут отдельно.
CREATE TABLE record_cards (
  record_id TEXT PRIMARY KEY REFERENCES records (id) ON DELETE CASCADE,
  title TEXT,
  description TEXT,
  site_name TEXT,
  page_type TEXT,
  published_at TEXT,
  image_url TEXT
);

CREATE TABLE record_texts (
  record_id TEXT PRIMARY KEY REFERENCES records (id) ON DELETE CASCADE,
  text TEXT NOT NULL
);

-- Ответ на каждое нажатие: повтор с тем же captureId получает тот же ответ.
CREATE TABLE captures (
  capture_id TEXT PRIMARY KEY,
  record_id TEXT NOT NULL REFERENCES records (id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('saved', 'exists')),
  created_at TEXT NOT NULL
);
CREATE INDEX captures_record ON captures (record_id);

-- Основы слов (Snowball) через пробел; rowid = records.seq.
CREATE VIRTUAL TABLE records_fts USING fts5 (
  title,
  description,
  body,
  tokenize = 'unicode61 remove_diacritics 0'
);
