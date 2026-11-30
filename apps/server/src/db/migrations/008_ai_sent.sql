-- Этап 10a: когда текст записи последний раз уходил AI-провайдеру.
-- Заполнение для старых записей: из record_ai.processed_at, иначе из выполненной задачи `ai` (jobs.updated_at).
ALTER TABLE records ADD COLUMN ai_sent_at TEXT;

UPDATE records SET ai_sent_at = (
  SELECT a.processed_at FROM record_ai a WHERE a.record_id = records.id
) WHERE EXISTS (SELECT 1 FROM record_ai a WHERE a.record_id = records.id);

UPDATE records SET ai_sent_at = (
  SELECT j.updated_at FROM jobs j WHERE j.record_id = records.id AND j.kind = 'ai' AND j.status = 'done'
) WHERE ai_sent_at IS NULL AND EXISTS (
  SELECT 1 FROM jobs j WHERE j.record_id = records.id AND j.kind = 'ai' AND j.status = 'done'
);
