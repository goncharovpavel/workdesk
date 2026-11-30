import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import * as sqliteVec from 'sqlite-vec';
import { snapshotBeforeMigration } from '../backup/backup';
import { migrate } from './migrate';

export type OpenDbOptions = {
  now?: () => number;
  log?: (message: string) => void;
};

export function openDb(file: string, options: OpenDbOptions = {}): Database.Database {
  // Новая пустая база снимка не требует: снимать нечего.
  const existed = fs.existsSync(file);
  const db = new Database(file);
  try {
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    db.pragma('busy_timeout = 5000');
    sqliteVec.load(db);
    // Снимок до миграции: ошибка не даёт изменить базу и роняет старт.
    if (existed) snapshotBeforeMigration(db, path.dirname(file), options);
    migrate(db);
  } catch (err) {
    db.close();
    throw err;
  }
  return db;
}
