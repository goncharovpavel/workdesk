-- Этап 12: язык интерфейса. У тех, у кого уже есть записи, остаётся русский; пустая база язык выберет при первом открытии.
INSERT INTO app_meta (key, value)
SELECT 'ui_language', 'ru' WHERE EXISTS (SELECT 1 FROM records)
ON CONFLICT (key) DO NOTHING;
