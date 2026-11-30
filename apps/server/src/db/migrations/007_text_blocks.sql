-- Этап 9c: разметка сохранённого текста. JSON-массив блоков смещений в record_texts.text; NULL — обычный текст.
-- Текст, поиск, эмбеддинги и AI не меняются: разметка только для показа.
ALTER TABLE record_texts ADD COLUMN blocks TEXT;
