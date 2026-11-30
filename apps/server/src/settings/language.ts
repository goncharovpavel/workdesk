import type Database from 'better-sqlite3';
import { langFromAcceptLanguage, parseLang, type Lang } from '@workdesk/shared';

/** Язык приложения: ключ `ui_language` в `app_meta`. Один на всё: интерфейс, плагин, AI. */

const KEY = 'ui_language';

let active: Database.Database | null = null;

/** Привязывает базу, из которой `getLanguage()` читает язык (последняя созданная служба). */
export function bindLanguage(db: Database.Database): void {
  active = db;
}

function read(db: Database.Database): Lang | null {
  try {
    return parseLang(db.prepare('SELECT value FROM app_meta WHERE key = ?').pluck().get(KEY));
  } catch {
    return null;
  }
}

/** Сохранённый язык, иначе `en`. */
export function getLanguage(db: Database.Database | null = active): Lang {
  return (db ? read(db) : null) ?? 'en';
}

export function setLanguage(lang: Lang, db: Database.Database | null = active): void {
  if (!db) return;
  db.prepare('INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(KEY, lang);
}

/** Если язык ещё не сохранён — определить по `Accept-Language` и сохранить. */
export function ensureLanguage(acceptLanguage: string | undefined, db: Database.Database | null = active): Lang {
  const saved = db ? read(db) : null;
  if (saved) return saved;
  const lang = langFromAcceptLanguage(acceptLanguage);
  setLanguage(lang, db);
  return lang;
}
