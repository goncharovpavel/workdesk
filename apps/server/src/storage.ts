import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import type { StorageResponse } from '@workdesk/shared';
import type { BackupManager } from './backup/backup';
import { defaultStatfs, type Statfs } from './backup/backup';
import { thumbsDir } from './thumbs';

/** `GET /api/storage`: размеры папки данных без чтения содержимого файлов, кэш на 30 с. */

export const STORAGE_CACHE_MS = 30_000;

export type StorageOptions = {
  db: Database.Database;
  dataDir: string;
  backup: BackupManager;
  now?: () => number;
  ttlMs?: number;
  statfs?: Statfs;
};

type Sized = { bytes: number; files: number };

async function measure(dir: string, { recursive }: { recursive: boolean }): Promise<Sized> {
  let bytes = 0;
  let files = 0;
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch {
    return { bytes, files };
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!recursive) continue;
      const nested = await measure(full, { recursive });
      bytes += nested.bytes;
      files += nested.files;
      continue;
    }
    try {
      const stat = await fs.promises.lstat(full);
      if (!stat.isFile()) continue;
      bytes += stat.size;
      files++;
    } catch {
      /* файл исчез во время обхода */
    }
  }
  return { bytes, files };
}

async function fileBytes(file: string): Promise<number> {
  try {
    return (await fs.promises.stat(file)).size;
  } catch {
    return 0;
  }
}

export class StorageService {
  private readonly db: Database.Database;
  private readonly dataDir: string;
  private readonly backup: BackupManager;
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly statfs: Statfs;
  private cache: { at: number; value: StorageResponse } | null = null;

  constructor(options: StorageOptions) {
    this.db = options.db;
    this.dataDir = options.dataDir;
    this.backup = options.backup;
    this.now = options.now ?? Date.now;
    this.ttlMs = options.ttlMs ?? STORAGE_CACHE_MS;
    this.statfs = options.statfs ?? defaultStatfs;
  }

  invalidate(): void {
    this.cache = null;
  }

  async get(): Promise<StorageResponse> {
    const cached = this.cache;
    if (cached && this.now() - cached.at < this.ttlMs) return cached.value;
    const value = await this.collect();
    this.cache = { at: this.now(), value };
    return value;
  }

  private async collect(): Promise<StorageResponse> {
    const dbFile = path.join(this.dataDir, 'workdesk.db');
    const dbBytes = (await fileBytes(dbFile)) + (await fileBytes(`${dbFile}-wal`)) + (await fileBytes(`${dbFile}-shm`));
    const thumbs = await measure(thumbsDir(this.dataDir), { recursive: false });
    const backups = await measure(path.join(this.dataDir, 'backups'), { recursive: true });
    const logs = await measure(path.join(this.dataDir, 'logs'), { recursive: true });
    const total = await measure(this.dataDir, { recursive: true });
    const disk = await this.statfs(this.dataDir);
    const bookmarks = this.db.prepare("SELECT count(*) FROM records WHERE kind = 'bookmark'").pluck().get() as number;
    const notes = this.db.prepare("SELECT count(*) FROM records WHERE kind = 'note'").pluck().get() as number;
    const status = this.backup.status();
    return {
      dataDir: this.dataDir,
      database: { bytes: dbBytes },
      thumbs,
      backups: { bytes: backups.bytes, daily: this.backup.listDaily(), preMigration: this.backup.listPreMigration() },
      logs: { bytes: logs.bytes },
      totalBytes: total.bytes,
      disk,
      records: { bookmarks, notes },
      backup: status,
    };
  }
}
