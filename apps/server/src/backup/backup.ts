import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { BackupInfo } from '@workdesk/shared';
import { listMigrations, MIGRATIONS_DIR } from '../db/migrate';
import { t } from '../i18n';
import { logError, logInfo, logWarn } from '../log';

/**
 * Снимки базы средствами SQLite (`db.backup` — онлайн-копия по страницам).
 * Ежедневные: `workdesk-YYYYMMDD-HHMMSS.db`, хранятся последние 3, проверяются
 * `quick_check` и версией схемы. Перед миграцией — `pre-migration-v<старая>-to-v<новая>-….db`
 * через `VACUUM INTO`, хранятся последние 2. Расписание — проверка раз в час: если
 * свежайшему снимку больше суток (или его нет), делаем новый. Часы подменяются в тестах.
 */

export const DAILY_RE = /^workdesk-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})\.db$/;
export const PRE_MIGRATION_RE = /^pre-migration-v(\d+)-to-v(\d+)-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})\.db$/;
/** Временные файлы самого Workdesk: ежедневный и перед миграцией. */
export const DAILY_TMP_RE = /^workdesk-\d{8}-\d{6}\.db\.tmp(-wal|-shm)?$/;
export const PRE_MIGRATION_TMP_RE = /^pre-migration-v\d+-to-v\d+-\d{8}-\d{6}\.db\.tmp(-wal|-shm)?$/;
export const DAY_MS = 24 * 60 * 60 * 1000;
export const MIN_FREE_BYTES = 1024 * 1024 * 1024;
export const DAILY_LIMIT = 3;
export const PRE_MIGRATION_LIMIT = 2;
const SCHEDULE_FIRST_MS = 60_000;
const SCHEDULE_EVERY_MS = 60 * 60 * 1000;

export type Clock = () => number;

export type DiskSpace = { freeBytes: number; totalBytes: number };
export type Statfs = (dir: string) => Promise<DiskSpace>;

export type BackupOptions = {
  db: Database.Database;
  dataDir: string;
  now?: Clock;
  log?: (message: string) => void;
  statfs?: Statfs;
  /** Подмена `db.backup` (тесты). */
  backupDb?: (dest: string) => Promise<unknown>;
  dailyLimit?: number;
  preMigrationLimit?: number;
  minFreeBytes?: number;
  /** Кэш размеров после снимка. */
  onSaved?: () => void;
};

export type DailyResult =
  | { ok: true; info: BackupInfo }
  | { ok: false; error: 'backup_running' }
  | { ok: false; error: 'disk_full'; free: number; needed: number }
  | { ok: false; error: 'failed'; message: string };

export type BackupStatus = { lastAt: string | null; running: boolean; lastError: string | null };

const pad = (n: number, length = 2): string => String(n).padStart(length, '0');

/** Локальное время → YYYYMMDD-HHMMSS (как в имени снимка). */
export function snapshotStamp(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function createdMs(match: RegExpExecArray, offset: number): number {
  const year = Number(match[offset]);
  const month = Number(match[offset + 1]);
  const day = Number(match[offset + 2]);
  const hour = Number(match[offset + 3]);
  const minute = Number(match[offset + 4]);
  const second = Number(match[offset + 5]);
  return new Date(year, month - 1, day, hour, minute, second).getTime();
}

export function dailyCreatedAt(name: string): number | null {
  const match = DAILY_RE.exec(name);
  return match ? createdMs(match, 1) : null;
}

export function preMigrationCreatedAt(name: string): number | null {
  const match = PRE_MIGRATION_RE.exec(name);
  return match ? createdMs(match, 3) : null;
}

function readDir(dir: string): fs.Dirent[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

function fileSize(file: string): number {
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
}

function snapshots(dir: string): BackupInfo[] {
  const out: BackupInfo[] = [];
  for (const entry of readDir(dir)) {
    if (!entry.isFile()) continue;
    const created = dailyCreatedAt(entry.name) ?? preMigrationCreatedAt(entry.name);
    if (created === null) continue;
    out.push({ name: entry.name, createdAt: new Date(created).toISOString(), bytes: fileSize(path.join(dir, entry.name)) });
  }
  return out.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
}

export function listDailySnapshots(backupsDir: string): BackupInfo[] {
  return snapshots(backupsDir).filter((s) => DAILY_RE.test(s.name));
}

export function listPreMigrationSnapshots(backupsDir: string): BackupInfo[] {
  return snapshots(backupsDir).filter((s) => PRE_MIGRATION_RE.test(s.name));
}

/** Удаляет лишние снимки по имени (самые старые). Чужие файлы не трогает. */
function prune(backupsDir: string, re: RegExp, keep: number): void {
  const names = readDir(backupsDir)
    .filter((e) => e.isFile() && re.test(e.name))
    .map((e) => e.name)
    .sort((a, b) => {
      const byTime = (dailyCreatedAt(a) ?? preMigrationCreatedAt(a) ?? 0) - (dailyCreatedAt(b) ?? preMigrationCreatedAt(b) ?? 0);
      return byTime !== 0 ? byTime : a.localeCompare(b);
    });
  for (const name of names.slice(0, Math.max(0, names.length - keep))) {
    fs.rmSync(path.join(backupsDir, name), { force: true });
  }
}

/** Недописанные снимки самого Workdesk от прерванного запуска; чужие `.tmp` не трогаем. */
export function cleanupTmpFiles(backupsDir: string): number {
  let removed = 0;
  for (const entry of readDir(backupsDir)) {
    if (!entry.isFile() || (!DAILY_TMP_RE.test(entry.name) && !PRE_MIGRATION_TMP_RE.test(entry.name))) continue;
    try {
      fs.rmSync(path.join(backupsDir, entry.name), { force: true });
      removed++;
    } catch {
      /* чужой файл или нет прав */
    }
  }
  return removed;
}

function databaseBytes(dbFile: string): number {
  return fileSize(dbFile) + fileSize(`${dbFile}-wal`);
}

/** Файл базы и его `-wal`/`-shm` (временный снимок может их оставить). */
function removeWithSidecars(file: string): void {
  for (const f of [file, `${file}-wal`, `${file}-shm`]) {
    try {
      fs.rmSync(f, { force: true });
    } catch {
      /* файла могло не быть */
    }
  }
}

function checkSnapshot(file: string, expectedVersion: number): void {
  // `db.backup` копирует и режим WAL живой базы: тогда даже чтение снимка оставит рядом
  // `-wal`/`-shm` под временным именем. Снимок для восстановления должен быть одним файлом.
  const rw = new Database(file, { fileMustExist: true });
  try {
    rw.pragma('journal_mode = DELETE');
  } finally {
    rw.close();
  }
  const snap = new Database(file, { readonly: true, fileMustExist: true });
  try {
    const check = snap.pragma('quick_check', { simple: true });
    if (check !== 'ok') throw new Error(`quick_check = ${String(check)}`);
    const version = (snap.prepare('SELECT max(version) FROM schema_migrations').pluck().get() as number | null) ?? 0;
    if (version !== expectedVersion) throw new Error(`schema version ${version}, expected ${expectedVersion}`);
  } finally {
    snap.close();
  }
}

function schemaVersion(db: Database.Database): number {
  const has = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get();
  if (!has) return 0;
  return (db.prepare('SELECT max(version) FROM schema_migrations').pluck().get() as number | null) ?? 0;
}

export const defaultStatfs: Statfs = async (dir) => {
  const stat = await fs.promises.statfs(dir);
  return { freeBytes: stat.bavail * stat.bsize, totalBytes: stat.blocks * stat.bsize };
};

export class BackupManager {
  readonly db: Database.Database;
  readonly dataDir: string;
  readonly backupsDir: string;
  private readonly now: Clock;
  private readonly log: (message: string) => void;
  private readonly statfs: Statfs;
  private readonly backupDb: (dest: string) => Promise<unknown>;
  private readonly dailyLimit: number;
  private readonly preMigrationLimit: number;
  private readonly minFreeBytes: number;
  private firstTimer: NodeJS.Timeout | null = null;
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  private lastError: string | null = null;
  onSaved: (() => void) | null;

  constructor(options: BackupOptions) {
    this.db = options.db;
    this.dataDir = options.dataDir;
    this.backupsDir = path.join(options.dataDir, 'backups');
    this.now = options.now ?? Date.now;
    this.log = options.log ?? ((message) => logInfo(message));
    this.statfs = options.statfs ?? defaultStatfs;
    this.backupDb = options.backupDb ?? ((dest) => this.db.backup(dest));
    this.dailyLimit = options.dailyLimit ?? DAILY_LIMIT;
    this.preMigrationLimit = options.preMigrationLimit ?? PRE_MIGRATION_LIMIT;
    this.minFreeBytes = options.minFreeBytes ?? MIN_FREE_BYTES;
    this.onSaved = options.onSaved ?? null;
  }

  listDaily(): BackupInfo[] {
    return listDailySnapshots(this.backupsDir);
  }

  listPreMigration(): BackupInfo[] {
    return listPreMigrationSnapshots(this.backupsDir);
  }

  status(): BackupStatus {
    const all = [...this.listDaily(), ...this.listPreMigration()].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
    return { lastAt: all[0]?.createdAt ?? null, running: this.busy, lastError: this.lastError };
  }

  private dbFile(): string {
    return path.join(this.dataDir, 'workdesk.db');
  }

  private setError(message: string): void {
    this.lastError = message;
    logError(message);
  }

  /** Ручной или ежедневный снимок. Одновременно — только один. */
  async createDaily(): Promise<DailyResult> {
    if (this.busy) return { ok: false, error: 'backup_running' };
    this.busy = true;
    const tmp = path.join(this.backupsDir, `workdesk-${snapshotStamp(this.now())}.db.tmp`);
    try {
      const dbBytes = databaseBytes(this.dbFile());
      const needed = dbBytes + this.minFreeBytes;
      const disk = await this.statfs(this.dataDir);
      if (disk.freeBytes < needed) {
        const message = t().backupSkipped(disk.freeBytes, needed);
        this.setError(message);
        return { ok: false, error: 'disk_full', free: disk.freeBytes, needed };
      }

      fs.mkdirSync(this.backupsDir, { recursive: true });
      const name = `workdesk-${snapshotStamp(this.now())}.db`;
      const target = path.join(this.backupsDir, name);
      await this.backupDb(tmp);
      checkSnapshot(tmp, schemaVersion(this.db));
      fs.renameSync(tmp, target);
      prune(this.backupsDir, DAILY_RE, this.dailyLimit);
      this.lastError = null;
      const info: BackupInfo = { name, createdAt: new Date(this.now()).toISOString(), bytes: fileSize(target) };
      this.log(`Database snapshot: ${name} (${info.bytes} bytes)`);
      this.onSaved?.();
      return { ok: true, info };
    } catch (err) {
      removeWithSidecars(tmp);
      const message = t().backupFailed((err as Error).message);
      this.setError(message);
      return { ok: false, error: 'failed', message };
    } finally {
      this.busy = false;
    }
  }

  /** Проверка расписания: нет снимка или старше 24 ч — делаем. */
  async checkSchedule(): Promise<DailyResult | null> {
    if (this.busy) return null;
    const latest = this.listDaily()[0];
    if (latest) {
      const age = this.now() - Date.parse(latest.createdAt);
      if (Number.isFinite(age) && age < DAY_MS) return null;
    }
    return this.createDaily();
  }

  start(): void {
    if (this.timer) return;
    const removed = cleanupTmpFiles(this.backupsDir);
    if (removed > 0) logWarn(`Removed temporary snapshot files: ${removed}`);
    this.firstTimer = setTimeout(() => {
      void this.checkSchedule();
    }, SCHEDULE_FIRST_MS);
    this.firstTimer.unref();
    this.timer = setInterval(() => {
      void this.checkSchedule();
    }, SCHEDULE_EVERY_MS);
    this.timer.unref();
  }

  stop(): void {
    if (this.firstTimer) clearTimeout(this.firstTimer);
    if (this.timer) clearInterval(this.timer);
    this.firstTimer = null;
    this.timer = null;
  }
}

export type PreMigrationOptions = {
  now?: Clock;
  log?: (message: string) => void;
};

/**
 * Снимок перед применением миграций. Возвращает null, если базы ещё нет, в ней нет
 * `schema_migrations` или неприменённых миграций нет. Ошибка не даёт применить миграции.
 */
export function snapshotBeforeMigration(
  db: Database.Database,
  dataDir: string,
  options: PreMigrationOptions = {},
): BackupInfo | null {
  const now = options.now ?? Date.now;
  const log = options.log ?? ((message: string) => logInfo(message));
  const current = schemaVersion(db);
  if (current === 0 && !db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get()) return null;
  const pending = listMigrations(MIGRATIONS_DIR).filter((m) => m.version > current);
  if (pending.length === 0) return null;
  const targetVersion = pending[pending.length - 1]?.version ?? current;
  const backupsDir = path.join(dataDir, 'backups');
  const name = `pre-migration-v${current}-to-v${targetVersion}-${snapshotStamp(now())}.db`;
  const file = path.join(backupsDir, name);
  // Сначала временный файл: неполный VACUUM INTO не должен выглядеть готовым снимком.
  const tmp = `${file}.tmp`;
  try {
    fs.mkdirSync(backupsDir, { recursive: true });
    fs.rmSync(tmp, { force: true });
    const escaped = tmp.replace(/'/g, "''");
    db.exec(`VACUUM INTO '${escaped}'`);
    checkSnapshot(tmp, current);
    fs.renameSync(tmp, file);
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      /* временного файла могло не быть */
    }
    const reason = (err as Error).message.replace(/\.+$/, '');
    throw new Error(`Could not take a snapshot before the migration: ${reason}. The database is unchanged.`);
  }
  prune(backupsDir, PRE_MIGRATION_RE, PRE_MIGRATION_LIMIT);
  const info: BackupInfo = { name, createdAt: new Date(now()).toISOString(), bytes: fileSize(file) };
  log(`Snapshot before migration: ${name} (${info.bytes} bytes)`);
  return info;
}

/** Удаляет старые снимки перед миграцией, оставляя последние `keep`. */
export function prunePreMigration(backupsDir: string, keep = PRE_MIGRATION_LIMIT): void {
  prune(backupsDir, PRE_MIGRATION_RE, keep);
}

function migrationSnapshotCandidate(db: Database.Database): boolean {
  return schemaVersion(db) > 0;
}

/** Для тестов и openDb: есть ли что мигрировать. */
export function hasPendingMigrations(db: Database.Database): boolean {
  return migrationSnapshotCandidate(db) && listMigrations(MIGRATIONS_DIR).some((m) => m.version > schemaVersion(db));
}
