import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import * as sqliteVec from 'sqlite-vec';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { listPreMigrationSnapshots } from '../src/backup/backup';
import { openDb } from '../src/db';
import { migrate } from '../src/db/migrate';

let tmp: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'workdesk-'));
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('openDb', () => {
  it('повторное открытие не применяет миграции заново', () => {
    const file = path.join(tmp, 'workdesk.db');

    openDb(file).close();
    const db = openDb(file);
    try {
      // Сначала проверяем то, что сделал сам openDb, и только потом вызываем migrate.
      expect(db.prepare('SELECT count(*) FROM schema_migrations').pluck().get()).toBe(11);
      expect(db.prepare('SELECT name FROM schema_migrations ORDER BY version').pluck().all()).toEqual(['init', 'records', 'capture_meta', 'notes', 'ai', 'types', 'text_blocks', 'ai_sent', 'why_part', 'ai_keywords', 'ui_language']);
      expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'app_meta'").get()).toBeTruthy();
      expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'records_fts'").get()).toBeTruthy();
      expect(migrate(db)).toBe(11);
      expect(db.prepare('SELECT count(*) FROM schema_migrations').pluck().get()).toBe(11);
    } finally {
      db.close();
    }
  });

  it('включает WAL, внешние ключи и busy_timeout', () => {
    const db = openDb(path.join(tmp, 'workdesk.db'));
    try {
      expect(db.pragma('journal_mode', { simple: true })).toBe('wal');
      expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
      expect(db.pragma('busy_timeout', { simple: true })).toBe(5000);
    } finally {
      db.close();
    }
  });

  it('FTS5 доступен', () => {
    const db = openDb(path.join(tmp, 'workdesk.db'));
    try {
      expect(() => db.exec('CREATE VIRTUAL TABLE t USING fts5(x)')).not.toThrow();
    } finally {
      db.close();
    }
  });

  it('sqlite-vec загружен', () => {
    const db = openDb(path.join(tmp, 'workdesk.db'));
    try {
      const version = db.prepare('SELECT vec_version()').pluck().get();
      expect(typeof version).toBe('string');
    } finally {
      db.close();
    }
  });
});

describe('migrate', () => {
  it('ошибка в миграции откатывает её целиком и не трогает предыдущие', () => {
    const dir = path.join(tmp, 'migrations');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, '001_ok.sql'), 'CREATE TABLE ok (id INTEGER);');
    fs.writeFileSync(
      path.join(dir, '002_bad.sql'),
      'CREATE TABLE half (id INTEGER); CREATE TABLE broken (;',
    );

    const db = new Database(':memory:');
    try {
      expect(() => migrate(db, dir)).toThrow();

      expect(db.prepare('SELECT max(version) FROM schema_migrations').pluck().get()).toBe(1);
      expect(db.prepare('SELECT count(*) FROM schema_migrations').pluck().get()).toBe(1);
      const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").pluck().all();
      expect(tables).toContain('ok');
      expect(tables).not.toContain('half');
    } finally {
      db.close();
    }
  });

  it('применяет миграции по возрастанию номера и возвращает 0 для пустой папки', () => {
    const dir = path.join(tmp, 'migrations');
    fs.mkdirSync(dir);
    const db = new Database(':memory:');
    try {
      expect(migrate(db, dir)).toBe(0);

      fs.writeFileSync(path.join(dir, '010_b.sql'), 'INSERT INTO t VALUES (2);');
      fs.writeFileSync(path.join(dir, '002_a.sql'), 'CREATE TABLE t (n INTEGER); INSERT INTO t VALUES (1);');

      expect(migrate(db, dir)).toBe(10);
      expect(db.prepare('SELECT n FROM t ORDER BY rowid').pluck().all()).toEqual([1, 2]);
    } finally {
      db.close();
    }
  });
});

describe('миграция 003 на базе этапа 2', () => {
  it('строки captures на месте, updated допускается, why и read_later_at — NULL', () => {
    const dir = fileURLToPath(new URL('../src/db/migrations/', import.meta.url));
    const stage2 = path.join(tmp, 'stage2');
    fs.mkdirSync(stage2);
    for (const f of ['001_init.sql', '002_records.sql']) fs.copyFileSync(path.join(dir, f), path.join(stage2, f));
    const file = path.join(tmp, 'workdesk.db');
    const db = new Database(file);
    db.pragma('foreign_keys = ON');
    try {
      expect(migrate(db, stage2)).toBe(2);
      db.exec(`INSERT INTO records (id, kind, url, url_key, created_at, updated_at) VALUES
          ('rec1', 'bookmark', 'https://a.example/', 'https://a.example', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z'),
          ('rec2', 'bookmark', 'https://b.example/', 'https://b.example', '2026-01-02T00:00:00Z', '2026-01-02T00:00:00Z');
        INSERT INTO captures VALUES ('c1', 'rec1', 'saved', '2026-01-01T00:00:00Z'), ('c2', 'rec1', 'exists', '2026-01-03T00:00:00Z'),
          ('c3', 'rec2', 'saved', '2026-01-02T00:00:00Z');`);
      expect(() => db.prepare("INSERT INTO captures VALUES ('x', 'rec1', 'updated', 'now')").run()).toThrow(/CHECK/);

      expect(migrate(db)).toBe(11);
      expect(db.prepare('SELECT capture_id, record_id, status FROM captures ORDER BY capture_id').all()).toEqual([
        { capture_id: 'c1', record_id: 'rec1', status: 'saved' },
        { capture_id: 'c2', record_id: 'rec1', status: 'exists' },
        { capture_id: 'c3', record_id: 'rec2', status: 'saved' },
      ]);
      db.prepare("INSERT INTO captures VALUES ('c4', 'rec2', 'updated', '2026-01-04T00:00:00Z')").run();
      expect(() => db.prepare("INSERT INTO captures VALUES ('c5', 'rec2', 'queued', 'now')").run()).toThrow(/CHECK/);
      expect(db.prepare('SELECT why, read_later_at FROM records').all()).toEqual([
        { why: null, read_later_at: null },
        { why: null, read_later_at: null },
      ]);
      expect(db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'captures_record'").get()).toBeTruthy();
      // Внешний ключ и каскад сохранились.
      db.prepare("DELETE FROM records WHERE id = 'rec1'").run();
      expect(db.prepare('SELECT count(*) FROM captures').pluck().get()).toBe(2);
      expect(() => db.prepare("INSERT INTO captures VALUES ('c6', 'нет', 'saved', 'now')").run()).toThrow(/FOREIGN KEY/);
      expect(db.pragma('foreign_key_check')).toEqual([]);
    } finally {
      db.close();
    }
  });
});

describe('миграция 004 на базе этапа 3a', () => {
  it('private = 0 и note_source = NULL у закладок, refreshed_at — по captures.status = updated, CHECK', () => {
    const dir = fileURLToPath(new URL('../src/db/migrations/', import.meta.url));
    const stage3a = path.join(tmp, 'stage3a');
    fs.mkdirSync(stage3a);
    for (const f of ['001_init.sql', '002_records.sql', '003_capture_meta.sql']) fs.copyFileSync(path.join(dir, f), path.join(stage3a, f));
    const db = new Database(path.join(tmp, 'workdesk.db'));
    db.pragma('foreign_keys = ON');
    try {
      expect(migrate(db, stage3a)).toBe(3);
      db.exec(`INSERT INTO records (id, kind, url, url_key, created_at, updated_at, why, read_later_at) VALUES
          ('rec1', 'bookmark', 'https://a.example/', 'https://a.example', '2026-01-01T00:00:00Z', '2026-01-05T00:00:00Z', 'зачем', NULL),
          ('rec2', 'bookmark', 'https://b.example/', 'https://b.example', '2026-01-02T00:00:00Z', '2026-01-02T00:00:00Z', NULL, '2026-01-02T00:00:00Z');
        INSERT INTO captures VALUES ('c1', 'rec1', 'saved', '2026-01-01T00:00:00Z'), ('c2', 'rec1', 'updated', '2026-01-03T00:00:00Z'),
          ('c3', 'rec1', 'updated', '2026-01-04T00:00:00Z'), ('c4', 'rec2', 'saved', '2026-01-02T00:00:00Z'), ('c5', 'rec2', 'exists', '2026-01-06T00:00:00Z');`);

      expect(migrate(db)).toBe(11);
      expect(db.prepare('SELECT id, private, note_source, refreshed_at, why, read_later_at FROM records ORDER BY id').all()).toEqual([
        { id: 'rec1', private: 0, note_source: null, refreshed_at: '2026-01-04T00:00:00Z', why: 'зачем', read_later_at: null },
        { id: 'rec2', private: 0, note_source: null, refreshed_at: null, why: null, read_later_at: '2026-01-02T00:00:00Z' },
      ]);
      expect(db.prepare('SELECT count(*) FROM captures').pluck().get()).toBe(5);
      db.prepare("INSERT INTO records (id, kind, created_at, updated_at, private, note_source) VALUES ('n1', 'note', 'now', 'now', 1, 'selection')").run();
      expect(() => db.prepare("INSERT INTO records (id, kind, created_at, updated_at, note_source) VALUES ('n2', 'note', 'now', 'now', 'web')").run()).toThrow(/CHECK/);
      expect(() => db.prepare("INSERT INTO records (id, kind, created_at, updated_at, private) VALUES ('n3', 'note', 'now', 'now', 2)").run()).toThrow(/CHECK/);
      expect(db.pragma('foreign_key_check')).toEqual([]);
    } finally {
      db.close();
    }
  });
});

describe('миграция 005 на базе этапа 3b', () => {
  it('заметки получили тип note, закладки — без типа, правила по умолчанию есть, content_rev = 1', () => {
    const dir = fileURLToPath(new URL('../src/db/migrations/', import.meta.url));
    const stage3b = path.join(tmp, 'stage3b');
    fs.mkdirSync(stage3b);
    for (const f of ['001_init.sql', '002_records.sql', '003_capture_meta.sql', '004_notes.sql']) fs.copyFileSync(path.join(dir, f), path.join(stage3b, f));
    const db = new Database(path.join(tmp, 'workdesk.db'));
    db.pragma('foreign_keys = ON');
    try {
      expect(migrate(db, stage3b)).toBe(4);
      db.exec(`INSERT INTO records (id, kind, url, url_key, host, created_at, updated_at) VALUES
          ('rec1', 'bookmark', 'https://old.reddit.com/r/x', 'k1', 'old.reddit.com', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
        INSERT INTO records (id, kind, created_at, updated_at, private, note_source) VALUES
          ('n1', 'note', '2026-01-02T00:00:00Z', '2026-01-02T00:00:00Z', 1, 'app'),
          ('n2', 'note', '2026-01-03T00:00:00Z', '2026-01-03T00:00:00Z', 0, 'selection');`);

      expect(migrate(db)).toBe(11);
      expect(db.prepare('SELECT id, type, type_source, content_rev FROM records ORDER BY id').all()).toEqual([
        { id: 'n1', type: 'note', type_source: 'note', content_rev: 1 },
        { id: 'n2', type: 'note', type_source: 'note', content_rev: 1 },
        { id: 'rec1', type: null, type_source: null, content_rev: 1 },
      ]);
      expect(db.prepare('SELECT domain, type FROM domain_rules ORDER BY domain').all()).toEqual([
        { domain: 'github.com', type: 'tool' },
        { domain: 'habr.com', type: 'article' },
        { domain: 'medium.com', type: 'article' },
        { domain: 'news.ycombinator.com', type: 'discussion' },
        { domain: 'reddit.com', type: 'discussion' },
      ]);
      expect(() => db.prepare("INSERT INTO domain_rules VALUES ('x.com', 'note', 'now')").run()).toThrow(/CHECK/);
      expect(() => db.prepare("UPDATE records SET type = 'blog' WHERE id = 'rec1'").run()).toThrow(/CHECK/);
      expect(() => db.prepare("UPDATE records SET type_source = 'guess' WHERE id = 'rec1'").run()).toThrow(/CHECK/);
      db.prepare("INSERT INTO jobs (record_id, kind, status, content_rev, run_after, updated_at) VALUES ('rec1', 'ai', 'pending', 1, 0, 'now')").run();
      expect(() => db.prepare("INSERT INTO jobs (record_id, kind, status, content_rev, run_after, updated_at) VALUES ('rec1', 'ai', 'pending', 1, 0, 'now')").run()).toThrow(/UNIQUE/);
      db.prepare("DELETE FROM records WHERE id = 'rec1'").run();
      expect(db.prepare('SELECT count(*) FROM jobs').pluck().get()).toBe(0);
      expect(db.pragma('foreign_key_check')).toEqual([]);
    } finally {
      db.close();
    }
  });
});

describe('миграция 007 на базе этапа 6', () => {
  it('тексты не изменились, blocks = NULL, снимок перед миграцией есть', () => {
    const dir = fileURLToPath(new URL('../src/db/migrations/', import.meta.url));
    const stage6 = path.join(tmp, 'stage6');
    fs.mkdirSync(stage6);
    for (const f of ['001_init.sql', '002_records.sql', '003_capture_meta.sql', '004_notes.sql', '005_ai.sql', '006_types.sql']) {
      fs.copyFileSync(path.join(dir, f), path.join(stage6, f));
    }
    const file = path.join(tmp, 'workdesk.db');
    const db = new Database(file);
    db.pragma('foreign_keys = ON');
    try {
      expect(migrate(db, stage6)).toBe(6);
      db.exec(`INSERT INTO records (id, kind, url, url_key, host, created_at, updated_at) VALUES
          ('rec1', 'bookmark', 'https://example.com/a', 'k1', 'example.com', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
        INSERT INTO records (id, kind, created_at, updated_at, private, note_source) VALUES
          ('n1', 'note', '2026-01-02T00:00:00Z', '2026-01-02T00:00:00Z', 0, 'app');
        INSERT INTO record_texts (record_id, text) VALUES
          ('rec1', 'Текст закладки с заголовком.'),
          ('n1', 'Текст заметки без разметки.');`);
    } finally {
      db.close();
    }

    const upgraded = openDb(file);
    try {
      expect(upgraded.prepare('SELECT max(version) FROM schema_migrations').pluck().get()).toBe(11);
      expect(upgraded.prepare('SELECT record_id, text, blocks FROM record_texts ORDER BY record_id').all()).toEqual([
        { record_id: 'n1', text: 'Текст заметки без разметки.', blocks: null },
        { record_id: 'rec1', text: 'Текст закладки с заголовком.', blocks: null },
      ]);
      // Снимок старой схемы лежит рядом с базой и содержит прежние тексты.
      const snapshots = listPreMigrationSnapshots(path.join(tmp, 'backups'));
      expect(snapshots).toHaveLength(1);
      expect(snapshots[0]!.name).toMatch(/^pre-migration-v6-to-v11-/);
      const snapshotDb = new Database(path.join(tmp, 'backups', snapshots[0]!.name), { readonly: true });
      try {
        expect(snapshotDb.prepare('SELECT record_id, text FROM record_texts ORDER BY record_id').all()).toEqual([
          { record_id: 'n1', text: 'Текст заметки без разметки.' },
          { record_id: 'rec1', text: 'Текст закладки с заголовком.' },
        ]);
        expect(snapshotDb.prepare("SELECT count(*) FROM pragma_table_info('record_texts') WHERE name = 'blocks'").pluck().get()).toBe(0);
      } finally {
        snapshotDb.close();
      }
    } finally {
      upgraded.close();
    }
  });
});

describe('миграция 009 на базе этапа 10a', () => {
  it('chunks пересоздана: id и векторы на месте, why разрешён, прочие CHECK; embed — только закладкам с непустым why', () => {
    const dir = fileURLToPath(new URL('../src/db/migrations/', import.meta.url));
    const stage10a = path.join(tmp, 'stage10a');
    fs.mkdirSync(stage10a);
    for (const f of ['001_init.sql', '002_records.sql', '003_capture_meta.sql', '004_notes.sql', '005_ai.sql', '006_types.sql', '007_text_blocks.sql', '008_ai_sent.sql']) {
      fs.copyFileSync(path.join(dir, f), path.join(stage10a, f));
    }
    const file = path.join(tmp, 'workdesk.db');
    const db = new Database(file);
    sqliteVec.load(db);
    db.pragma('foreign_keys = ON');
    try {
      expect(migrate(db, stage10a)).toBe(8);
      db.exec(`INSERT INTO records (id, kind, url, url_key, host, created_at, updated_at, why) VALUES
          ('rec1', 'bookmark', 'https://a.example/', 'k1', 'a.example', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', 'статика для сайтов'),
          ('rec2', 'bookmark', 'https://b.example/', 'k2', 'b.example', '2026-01-02T00:00:00Z', '2026-01-02T00:00:00Z', '   '),
          ('rec3', 'bookmark', 'https://c.example/', 'k3', 'c.example', '2026-01-03T00:00:00Z', '2026-01-03T00:00:00Z', NULL);
        INSERT INTO records (id, kind, created_at, updated_at, private, note_source, why) VALUES
          ('n1', 'note', '2026-01-04T00:00:00Z', '2026-01-04T00:00:00Z', 0, 'app', 'чужое зачем');
        INSERT INTO chunks (id, record_id, part, ord, text, rev) VALUES
          (10, 'rec1', 'text', 0, 'первый текст', 1),
          (11, 'rec2', 'card', 0, 'второй текст', 1);
        CREATE VIRTUAL TABLE chunk_vecs USING vec0 (embedding float[4] distance_metric=cosine);`);
      const vecA = Buffer.from(new Float32Array([1, 0, 0, 0]).buffer);
      const vecB = Buffer.from(new Float32Array([0, 1, 0, 0]).buffer);
      db.prepare('INSERT INTO chunk_vecs (rowid, embedding) VALUES (?, ?)').run(10n, vecA);
      db.prepare('INSERT INTO chunk_vecs (rowid, embedding) VALUES (?, ?)').run(11n, vecB);

      expect(migrate(db)).toBe(11);
      expect(db.prepare('SELECT id, record_id, part, ord, text, rev FROM chunks ORDER BY id').all()).toEqual([
        { id: 10, record_id: 'rec1', part: 'text', ord: 0, text: 'первый текст', rev: 1 },
        { id: 11, record_id: 'rec2', part: 'card', ord: 0, text: 'второй текст', rev: 1 },
      ]);
      const vecs = db.prepare('SELECT rowid, embedding FROM chunk_vecs ORDER BY rowid').all() as { rowid: number; embedding: Buffer }[];
      expect(vecs.map((v) => v.rowid)).toEqual([10, 11]);
      expect(Buffer.compare(Buffer.from(vecs[0]!.embedding), vecA)).toBe(0);
      expect(Buffer.compare(Buffer.from(vecs[1]!.embedding), vecB)).toBe(0);
      // 'why' разрешён, чужие части и ссылка на несуществующую запись — нет.
      db.prepare("INSERT INTO chunks (record_id, part, ord, text, rev) VALUES ('rec1', 'why', 0, 'статика для сайтов', 1)").run();
      expect(() => db.prepare("INSERT INTO chunks (record_id, part, ord, text, rev) VALUES ('rec1', 'bad', 0, 'x', 1)").run()).toThrow(/CHECK/);
      expect(() => db.prepare("INSERT INTO chunks (record_id, part, ord, text, rev) VALUES ('nope', 'text', 0, 'x', 1)").run()).toThrow(/FOREIGN KEY/);
      expect(db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'chunks'").pluck().all()).toContain('chunks_record');
      expect(db.prepare("SELECT \"table\" FROM pragma_foreign_key_list('chunks')").pluck().all()).toEqual(['records']);
      // Задачи embed — только закладке с непустым «Зачем»; пробелы и заметки не считаются.
      expect(db.prepare("SELECT record_id, status, content_rev FROM jobs WHERE kind = 'embed' ORDER BY record_id").all()).toEqual([
        { record_id: 'rec1', status: 'pending', content_rev: 1 },
      ]);
    } finally {
      db.close();
    }
  });
});

describe('миграция 010 на базе этапа 10b', () => {
  it('keywords добавлена: у старых записей NULL, новых задач нет, строки индекса не изменились', () => {
    const dir = fileURLToPath(new URL('../src/db/migrations/', import.meta.url));
    const stage10b = path.join(tmp, 'stage10b');
    fs.mkdirSync(stage10b);
    for (const f of ['001_init.sql', '002_records.sql', '003_capture_meta.sql', '004_notes.sql', '005_ai.sql', '006_types.sql', '007_text_blocks.sql', '008_ai_sent.sql', '009_why_part.sql']) {
      fs.copyFileSync(path.join(dir, f), path.join(stage10b, f));
    }
    const db = new Database(path.join(tmp, 'workdesk.db'));
    db.pragma('foreign_keys = ON');
    try {
      expect(migrate(db, stage10b)).toBe(9);
      db.exec(`INSERT INTO records (id, kind, url, url_key, host, created_at, updated_at, private) VALUES
          ('rec1', 'bookmark', 'https://example.com/a', 'k1', 'example.com', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', 0);
        INSERT INTO records (id, kind, created_at, updated_at, private, note_source) VALUES
          ('n1', 'note', '2026-01-02T00:00:00Z', '2026-01-02T00:00:00Z', 0, 'app');
        INSERT INTO record_texts (record_id, text) VALUES ('n1', 'Текст заметки.');
        INSERT INTO record_ai (record_id, title, summary, tags, fields, model, content_rev, processed_at) VALUES
          ('rec1', 'Заголовок', 'Пересказ.', '["тег"]', '{}', 'm', 1, '2026-02-01T10:00:00Z'),
          ('n1', NULL, 'Пересказ заметки.', '[]', '{}', 'm', 1, '2026-02-02T10:00:00Z');
        INSERT INTO jobs (record_id, kind, status, content_rev, attempts, run_after, updated_at) VALUES
          ('rec1', 'ai', 'done', 1, 0, 0, '2026-02-01T10:00:00Z');
        INSERT INTO records_fts (rowid, title, description, body) VALUES
          (1, 'заголовок', 'пересказ', 'текст'),
          (2, 'заметка', 'пересказ заметки', 'текст заметки');`);
      const ftsBefore = db.prepare('SELECT rowid, title, description, body FROM records_fts ORDER BY rowid').all();
      const jobsBefore = db.prepare('SELECT record_id, kind, status, content_rev, attempts FROM jobs ORDER BY record_id, kind').all();

      expect(migrate(db)).toBe(11);
      expect(db.prepare("SELECT type FROM pragma_table_info('record_ai') WHERE name = 'keywords'").pluck().get()).toBe('TEXT');
      expect(db.prepare('SELECT record_id, keywords FROM record_ai ORDER BY record_id').all()).toEqual([
        { record_id: 'n1', keywords: null },
        { record_id: 'rec1', keywords: null },
      ]);
      // Новые задачи миграция не ставит, старые не трогает.
      expect(db.prepare('SELECT record_id, kind, status, content_rev, attempts FROM jobs ORDER BY record_id, kind').all()).toEqual(jobsBefore);
      // Строки индекса остались прежними.
      expect(db.prepare('SELECT rowid, title, description, body FROM records_fts ORDER BY rowid').all()).toEqual(ftsBefore);
    } finally {
      db.close();
    }
  });
});

describe('миграция 008 на базе этапа 9c', () => {
  it('ai_sent_at: из record_ai, иначе из выполненной задачи ai; приватность и удаление его не трогают', () => {
    const dir = fileURLToPath(new URL('../src/db/migrations/', import.meta.url));
    const stage9c = path.join(tmp, 'stage9c');
    fs.mkdirSync(stage9c);
    for (const f of ['001_init.sql', '002_records.sql', '003_capture_meta.sql', '004_notes.sql', '005_ai.sql', '006_types.sql', '007_text_blocks.sql']) {
      fs.copyFileSync(path.join(dir, f), path.join(stage9c, f));
    }
    const db = new Database(path.join(tmp, 'workdesk.db'));
    db.pragma('foreign_keys = ON');
    try {
      expect(migrate(db, stage9c)).toBe(7);
      db.exec(`INSERT INTO records (id, kind, url, url_key, host, created_at, updated_at) VALUES
          ('rec1', 'bookmark', 'https://example.com/a', 'k1', 'example.com', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z'),
          ('rec2', 'bookmark', 'https://example.com/b', 'k2', 'example.com', '2026-01-02T00:00:00Z', '2026-01-02T00:00:00Z'),
          ('rec3', 'bookmark', 'https://example.com/c', 'k3', 'example.com', '2026-01-03T00:00:00Z', '2026-01-03T00:00:00Z');
        INSERT INTO records (id, kind, created_at, updated_at, private, note_source) VALUES
          ('n1', 'note', '2026-01-04T00:00:00Z', '2026-01-04T00:00:00Z', 0, 'app');
        INSERT INTO record_ai (record_id, title, summary, tags, fields, model, content_rev, processed_at) VALUES
          ('rec1', 'T', 'S', '[]', '{}', 'm', 1, '2026-02-01T10:00:00Z');
        INSERT INTO jobs (record_id, kind, status, content_rev, attempts, run_after, updated_at) VALUES
          ('rec2', 'ai', 'done', 1, 0, 0, '2026-02-02T10:00:00Z'),
          ('rec3', 'ai', 'error', 1, 3, 0, '2026-02-03T10:00:00Z'),
          ('n1', 'ai', 'done', 1, 0, 0, '2026-02-04T10:00:00Z');`);
      expect(migrate(db)).toBe(11);
      expect(db.prepare('SELECT id, ai_sent_at FROM records ORDER BY id').all()).toEqual([
        { id: 'n1', ai_sent_at: '2026-02-04T10:00:00Z' },
        { id: 'rec1', ai_sent_at: '2026-02-01T10:00:00Z' },
        { id: 'rec2', ai_sent_at: '2026-02-02T10:00:00Z' },
        { id: 'rec3', ai_sent_at: null },
      ]);
      // Переключение «Приватная» и удаление record_ai значение не стирают.
      db.prepare("UPDATE records SET private = 1 WHERE id = 'rec1'").run();
      db.prepare("DELETE FROM record_ai WHERE record_id = 'rec1'").run();
      expect(db.prepare("SELECT ai_sent_at FROM records WHERE id = 'rec1'").pluck().get()).toBe('2026-02-01T10:00:00Z');
    } finally {
      db.close();
    }
  });
});
