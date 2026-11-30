import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import * as sqliteVec from 'sqlite-vec';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { StorageResponse } from '@workdesk/shared';
import { DAILY_RE, cleanupTmpFiles, listDailySnapshots, prunePreMigration } from '../src/backup/backup';
import { openDb } from '../src/db';
import { migrate, MIGRATIONS_DIR } from '../src/db/migrate';
import { TOKEN } from './helpers';
import { LONG_NOTE, createNote, makeStack, saveBookmark, send, type Stack } from './stack';

let tmp: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'workdesk-backup-test-'));
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

const HUGE = { freeBytes: 50 * 1024 ** 3, totalBytes: 100 * 1024 ** 3 };

function disk(freeBytes: number) {
  return async () => ({ freeBytes, totalBytes: 100 * 1024 ** 3 });
}

function snapshot(file: string): Database.Database {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  sqliteVec.load(db);
  return db;
}

describe('ежедневный снимок', () => {
  it('файл открывается, quick_check ok, версия схемы та же, данные и векторы на месте', async () => {
    const stack = makeStack({ backupOptions: { statfs: disk(HUGE.freeBytes) } });
    try {
      const bookmark = await saveBookmark(stack.app);
      const note = await createNote(stack.app, LONG_NOTE);
      stack.db.prepare('INSERT INTO rule_dismissals (domain, created_at) VALUES (?, ?)').run('example.com', new Date().toISOString());
      await stack.s.drain();

      const result = await stack.s.backup.createDaily();
      if (!result.ok) throw new Error(`снимок не сделан: ${JSON.stringify(result)}`);
      const info = result.info;
      expect(DAILY_RE.test(info.name)).toBe(true);
      const file = path.join(stack.dataDir, 'backups', info.name);
      expect(fs.existsSync(file)).toBe(true);
      expect(info.bytes).toBeGreaterThan(0);
      // Снимок — один файл: без -wal/-shm рядом, режим журнала не WAL.
      expect(fs.readdirSync(path.join(stack.dataDir, 'backups'))).toEqual([info.name]);
      expect(fs.readFileSync(file).subarray(18, 20)).toEqual(Buffer.from([1, 1]));

      const db = snapshot(file);
      try {
        expect(db.pragma('quick_check', { simple: true })).toBe('ok');
        expect(db.prepare('SELECT max(version) FROM schema_migrations').pluck().get()).toBe(11);
        expect(db.prepare('SELECT count(*) FROM records WHERE id IN (?, ?)').pluck().get(bookmark, note)).toBe(2);
        expect(db.prepare('SELECT domain FROM rule_dismissals').pluck().all()).toEqual(['example.com']);
        expect(db.prepare('SELECT count(*) FROM chunk_vecs').pluck().get() as number).toBeGreaterThan(0);
      } finally {
        db.close();
      }
      expect(stack.s.backup.status().lastAt).toBe(info.createdAt);
      expect(stack.s.backup.status().lastError).toBeNull();
    } finally {
      await stack.close();
    }
  });

  it('ротация: 5 снимков → 3 самых новых, чужой файл и pre-migration не тронуты', async () => {
    let now = 1_800_000_000_000;
    const stack = makeStack({ backupOptions: { now: () => now, statfs: disk(HUGE.freeBytes) } });
    try {
      const backups = path.join(stack.dataDir, 'backups');
      fs.mkdirSync(backups, { recursive: true });
      fs.writeFileSync(path.join(backups, 'чужой.txt'), 'не трогать');
      fs.writeFileSync(path.join(backups, 'pre-migration-v1-to-v2-20260101-000000.db'), 'не трогать');
      const names: string[] = [];
      for (let i = 0; i < 5; i++) {
        now += 60 * 60 * 1000;
        const result = await stack.s.backup.createDaily();
        if (!result.ok) throw new Error(`снимок ${i}: ${JSON.stringify(result)}`);
        names.push(result.info.name);
      }
      const kept = listDailySnapshots(backups).map((b) => b.name).reverse();
      expect(kept).toEqual(names.slice(-3));
      expect(fs.existsSync(path.join(backups, 'чужой.txt'))).toBe(true);
      expect(fs.existsSync(path.join(backups, 'pre-migration-v1-to-v2-20260101-000000.db'))).toBe(true);
    } finally {
      await stack.close();
    }
  });

  it('удаляются только свои *.tmp, чужой restore-notes.tmp остаётся', () => {
    const backups = path.join(tmp, 'backups');
    fs.mkdirSync(backups);
    fs.writeFileSync(path.join(backups, 'workdesk-20260101-000000.db.tmp'), 'недописанный');
    fs.writeFileSync(path.join(backups, 'pre-migration-v1-to-v2-20260101-000000.db.tmp'), 'недописанный');
    fs.writeFileSync(path.join(backups, 'workdesk-20260101-000000.db.tmp-wal'), '');
    fs.writeFileSync(path.join(backups, 'workdesk-20260101-000000.db.tmp-shm'), '');
    fs.writeFileSync(path.join(backups, 'restore-notes.tmp'), 'чужой');
    expect(cleanupTmpFiles(backups)).toBe(4);
    expect(fs.readdirSync(backups)).toEqual(['restore-notes.tmp']);
  });

  it('расписание: свежий снимок не повторяется, старше 24 ч — делается', async () => {
    let now = 1_800_000_000_000;
    const stack = makeStack({ backupOptions: { now: () => now, statfs: disk(HUGE.freeBytes) } });
    try {
      expect(await stack.s.backup.checkSchedule()).not.toBeNull();
      expect(await stack.s.backup.checkSchedule()).toBeNull();
      now += 25 * 60 * 60 * 1000;
      expect(await stack.s.backup.checkSchedule()).not.toBeNull();
      expect(stack.s.backup.listDaily()).toHaveLength(2);
    } finally {
      await stack.close();
    }
  });

  it('мало места: снимок пропущен, старые не удалены, ошибка в статусе; POST → 507', async () => {
    let free = HUGE.freeBytes;
    const stack = makeStack({ backupOptions: { statfs: async () => ({ freeBytes: free, totalBytes: HUGE.totalBytes }) } });
    try {
      const first = await stack.s.backup.createDaily();
      expect(first.ok).toBe(true);
      const before = stack.s.backup.listDaily();
      free = 1000;

      const skipped = await stack.s.backup.createDaily();
      expect(skipped).toMatchObject({ ok: false, error: 'disk_full', free: 1000 });
      expect(stack.s.backup.listDaily()).toHaveLength(before.length);
      expect(stack.s.backup.status().lastError).toMatch(/^Снимок пропущен: мало места на диске \(свободно 1000, нужно \d+\)$/);

      const res = await send(stack.app, 'POST', '/api/backups', {});
      expect(res.status).toBe(507);
      const body = (await res.json()) as { error: string; free: number; needed: number };
      expect(body.error).toBe('disk_full');
      expect(body.free).toBe(1000);
      expect(body.needed).toBeGreaterThan(1000);
    } finally {
      await stack.close();
    }
  });

  it('второй одновременный снимок → 409 backup_running', async () => {
    let release: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let stack!: Stack;
    stack = makeStack({
      backupOptions: {
        statfs: disk(HUGE.freeBytes),
        backupDb: async (dest) => {
          await gate;
          await stack.s.db.backup(dest);
        },
      },
    });
    try {
      const first = send(stack.app, 'POST', '/api/backups', {});
      const deadline = Date.now() + 5000;
      while (!stack.s.backup.status().running && Date.now() < deadline) await new Promise((r) => setTimeout(r, 5));
      expect(stack.s.backup.status().running).toBe(true);
      const second = await send(stack.app, 'POST', '/api/backups', {});
      expect(second.status).toBe(409);
      expect(await second.json()).toEqual({ error: 'backup_running' });
      release!();
      expect((await first).status).toBe(200);
    } finally {
      await stack.close();
    }
  });
});

describe('снимок перед миграцией', () => {
  function baseV5(file: string): void {
    const stage = path.join(tmp, 'migrations-005');
    fs.mkdirSync(stage, { recursive: true });
    for (const name of ['001_init.sql', '002_records.sql', '003_capture_meta.sql', '004_notes.sql', '005_ai.sql']) {
      fs.copyFileSync(path.join(MIGRATIONS_DIR, name), path.join(stage, name));
    }
    const db = new Database(file);
    db.pragma('foreign_keys = ON');
    try {
      expect(migrate(db, stage)).toBe(5);
      db.prepare("INSERT INTO records (id, kind, url, url_key, created_at, updated_at) VALUES ('rec1', 'bookmark', 'https://a.example/', 'a', '2026-01-01', '2026-01-01')").run();
    } finally {
      db.close();
    }
  }

  /** База v5 с vec0-таблицей и одним вектором — как у настоящего сервера этапа 4. */
  function baseV5WithVector(file: string): number {
    baseV5(file);
    const db = new Database(file);
    sqliteVec.load(db);
    try {
      db.exec('CREATE VIRTUAL TABLE chunk_vecs USING vec0 (embedding float[4] distance_metric=cosine)');
      const inserted = db.prepare("INSERT INTO chunks (record_id, part, ord, text, rev) VALUES ('rec1', 'text', 0, 'текст', 1)").run();
      const chunkId = Number(inserted.lastInsertRowid);
      db.prepare('INSERT INTO chunk_vecs (rowid, embedding) VALUES (?, ?)').run(BigInt(chunkId), Buffer.from(new Float32Array([1, 2, 3, 4]).buffer));
      return chunkId;
    } finally {
      db.close();
    }
  }

  it('база 001–005 → pre-migration-v5-to-v11 есть, в нём версия 5, в основной 11', () => {
    const dataDir = path.join(tmp, 'data');
    fs.mkdirSync(dataDir, { recursive: true });
    const file = path.join(dataDir, 'workdesk.db');
    baseV5(file);

    const db = openDb(file, { now: () => 1_800_000_000_000 });
    try {
      expect(db.prepare('SELECT max(version) FROM schema_migrations').pluck().get()).toBe(11);
    } finally {
      db.close();
    }
    const backup = fs.readdirSync(path.join(dataDir, 'backups')).find((name) => name.startsWith('pre-migration-v5-to-v11-'));
    expect(backup).toBeDefined();
    const snap = snapshot(path.join(dataDir, 'backups', backup!));
    try {
      expect(snap.pragma('quick_check', { simple: true })).toBe('ok');
      expect(snap.prepare('SELECT max(version) FROM schema_migrations').pluck().get()).toBe(5);
      expect(snap.prepare('SELECT id FROM records').pluck().all()).toEqual(['rec1']);
    } finally {
      snap.close();
    }
  });

  it('снимок перед миграцией сохраняет vec0-вектор, читаемый по rowid', () => {
    const dataDir = path.join(tmp, 'with-vector');
    fs.mkdirSync(dataDir, { recursive: true });
    const file = path.join(dataDir, 'workdesk.db');
    const chunkId = baseV5WithVector(file);

    const db = openDb(file);
    try {
      expect(db.prepare('SELECT max(version) FROM schema_migrations').pluck().get()).toBe(11);
    } finally {
      db.close();
    }
    const backup = fs.readdirSync(path.join(dataDir, 'backups')).find((name) => name.startsWith('pre-migration-v5-to-v11-') && name.endsWith('.db'));
    expect(backup).toBeDefined();
    const snap = snapshot(path.join(dataDir, 'backups', backup!));
    try {
      const row = snap.prepare('SELECT rowid FROM chunk_vecs WHERE rowid = ? AND embedding IS NOT NULL').get(chunkId);
      expect(row).toEqual({ rowid: chunkId });
    } finally {
      snap.close();
    }
    expect(fs.readdirSync(path.join(dataDir, 'backups')).some((name) => name.endsWith('.tmp'))).toBe(false);
  });

  it('новая база — снимка нет', () => {
    const dataDir = path.join(tmp, 'new');
    fs.mkdirSync(dataDir, { recursive: true });
    const db = openDb(path.join(dataDir, 'workdesk.db'));
    db.close();
    expect(fs.existsSync(path.join(dataDir, 'backups'))).toBe(false);
  });

  it('снимок не удался → миграция не применена, версия 5, текст из брифа', () => {
    const dataDir = path.join(tmp, 'readonly');
    fs.mkdirSync(dataDir, { recursive: true });
    const file = path.join(dataDir, 'workdesk.db');
    baseV5(file);
    const backups = path.join(dataDir, 'backups');
    fs.mkdirSync(backups);
    const stale = path.join(backups, 'pre-migration-v1-to-v2-20260101-000000.db');
    fs.writeFileSync(stale, 'старый снимок');
    fs.chmodSync(backups, 0o500);
    try {
      expect(() => openDb(file)).toThrow(/^Could not take a snapshot before the migration: .+\. The database is unchanged\.$/);
    } finally {
      fs.chmodSync(backups, 0o700);
    }
    expect(fs.existsSync(stale)).toBe(true);
    expect(fs.readdirSync(backups).some((name) => name.endsWith('.tmp'))).toBe(false);
    const db = new Database(file, { readonly: true });
    try {
      expect(db.prepare('SELECT max(version) FROM schema_migrations').pluck().get()).toBe(5);
    } finally {
      db.close();
    }
  });

  it('хранятся 2 последних pre-migration', () => {
    const dir = path.join(tmp, 'pre');
    fs.mkdirSync(dir);
    for (const name of [
      'pre-migration-v1-to-v2-20260101-000000.db',
      'pre-migration-v2-to-v3-20260102-000000.db',
      'pre-migration-v3-to-v4-20260103-000000.db',
    ]) {
      fs.writeFileSync(path.join(dir, name), 'x');
    }
    fs.writeFileSync(path.join(dir, 'workdesk-20260101-000000.db'), 'daily не трогать');
    prunePreMigration(dir, 2);
    expect(fs.readdirSync(dir).sort()).toEqual([
      'pre-migration-v2-to-v3-20260102-000000.db',
      'pre-migration-v3-to-v4-20260103-000000.db',
      'workdesk-20260101-000000.db',
    ]);
  });
});

describe('/api/storage', () => {
  it('размеры, записи, кэш 30 с и сброс ручным снимком', async () => {
    const stack = makeStack({ backupOptions: { statfs: disk(HUGE.freeBytes) } });
    try {
      await saveBookmark(stack.app);
      await createNote(stack.app, LONG_NOTE);
      const thumbs = path.join(stack.dataDir, 'thumbs');
      fs.mkdirSync(thumbs, { recursive: true });
      fs.writeFileSync(path.join(thumbs, 'a.jpg'), Buffer.alloc(256, 1));
      const logs = path.join(stack.dataDir, 'logs');
      fs.mkdirSync(logs, { recursive: true });
      fs.writeFileSync(path.join(logs, 'workdesk.log'), 'log');

      const first = (await (await send(stack.app, 'GET', '/api/storage')).json()) as StorageResponse;
      const counts = stack.db.prepare('SELECT kind, count(*) AS n FROM records GROUP BY kind').all() as { kind: string; n: number }[];
      const byKind = Object.fromEntries(counts.map((r) => [r.kind, r.n]));
      expect(first.dataDir).toBe(stack.dataDir);
      expect(first.records).toEqual({ bookmarks: byKind.bookmark ?? 0, notes: byKind.note ?? 0 });
      expect(first.database.bytes).toBeGreaterThan(0);
      expect(first.thumbs).toEqual({ bytes: 256, files: 1 });
      expect(first.logs.bytes).toBe(3);
      expect(first.disk.totalBytes).toBeGreaterThan(0);
      expect(first.totalBytes).toBeGreaterThanOrEqual(first.database.bytes + first.thumbs.bytes + first.logs.bytes + first.backups.bytes);
      expect(first.backup).toEqual({ lastAt: null, running: false, lastError: null });

      fs.writeFileSync(path.join(thumbs, 'b.jpg'), Buffer.alloc(128, 1));
      const cached = (await (await send(stack.app, 'GET', '/api/storage')).json()) as StorageResponse;
      expect(cached.thumbs).toEqual({ bytes: 256, files: 1 });

      stack.clock.advance(30_001);
      const fresh = (await (await send(stack.app, 'GET', '/api/storage')).json()) as StorageResponse;
      expect(fresh.thumbs).toEqual({ bytes: 384, files: 2 });

      const made = await send(stack.app, 'POST', '/api/backups', {});
      expect(made.status).toBe(200);
      const after = (await (await send(stack.app, 'GET', '/api/storage')).json()) as StorageResponse;
      expect(after.backups.daily).toHaveLength(1);
      expect(after.backup.lastAt).not.toBeNull();
      expect(after.backups.bytes).toBeGreaterThan(0);
    } finally {
      await stack.close();
    }
  });

  it('доступ: токен плагина и чужой сайт — 403, тело больше 1 КБ — 413', async () => {
    const stack = makeStack();
    try {
      const plugin = await send(stack.app, 'GET', '/api/storage', undefined, { 'x-workdesk-token': TOKEN });
      expect(plugin.status).toBe(403);
      expect(await plugin.json()).toEqual({ error: 'token_not_allowed' });

      const foreign = await send(stack.app, 'GET', '/api/storage', undefined, { 'sec-fetch-site': 'cross-site' });
      expect(foreign.status).toBe(403);
      expect(await foreign.json()).toEqual({ error: 'forbidden_origin' });

      const big = await send(stack.app, 'POST', '/api/backups', { pad: 'x'.repeat(2048) });
      expect(big.status).toBe(413);

      const pluginPost = await send(stack.app, 'POST', '/api/backups', {}, { 'x-workdesk-token': TOKEN });
      expect(pluginPost.status).toBe(403);
    } finally {
      await stack.close();
    }
  });
});
