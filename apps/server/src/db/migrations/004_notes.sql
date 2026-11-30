-- Этап 3b: заметки (в приложении и «Запомнить выделенное»), приватность, время обновления снимка закладки.

-- Приватная заметка никогда не уходит внешнему AI (защита — этап 4). У закладок всегда 0.
ALTER TABLE records ADD COLUMN private INTEGER NOT NULL DEFAULT 0 CHECK (private IN (0, 1));
-- Откуда заметка; у закладок NULL.
ALTER TABLE records ADD COLUMN note_source TEXT CHECK (note_source IN ('app', 'selection'));
-- Когда закладку последний раз обновили «Обновить закладку» (/api/capture/replace); правки «зачем» и «прочитать позже» его не трогают.
ALTER TABLE records ADD COLUMN refreshed_at TEXT;

UPDATE records SET refreshed_at = (
  SELECT max(c.created_at) FROM captures c WHERE c.record_id = records.id AND c.status = 'updated'
) WHERE kind = 'bookmark';

-- Фильтр «прочитать позже» до LIMIT.
CREATE INDEX records_read_later ON records (seq) WHERE read_later_at IS NOT NULL;
CREATE INDEX records_notes ON records (seq) WHERE kind = 'note';
