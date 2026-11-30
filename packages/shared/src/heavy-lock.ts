import fs from 'node:fs';
import path from 'node:path';

/**
 * Общий замок на тяжёлые шаги (Firefox, проверка копий, замер эмбеддингов).
 * Берётся атомарным mkdir; внутрь пишется PID. Мёртвый PID — замок брошен.
 * Инструмент разработки этапа 1, в продукт не входит.
 */
export const HEAVY_LOCK_DIR = '/tmp/workdesk-heavy.lock';
const POLL_MS = 15_000;
const MAX_WAIT_MS = 25 * 60_000;
const PID_FILE = 'pid';
const PENDING_GRACE_MS = 5_000;

export type HeavyLockOptions = {
  dir?: string;
  pollMs?: number;
  maxWaitMs?: number;
  label?: string;
  log?: (message: string) => void;
};

export type HeavyLock = { waitedMs: number; release(): void };

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** PID владельца; 'pending' — замок только что создан и PID ещё не записан; -1 — пустой старый замок (брошен); null — замка нет. */
function readHolder(dir: string): number | 'pending' | null {
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return null;
  }
  for (const name of names) {
    try {
      const pid = Number.parseInt(fs.readFileSync(path.join(dir, name), 'utf8').trim(), 10);
      if (Number.isInteger(pid) && pid > 0) return pid;
    } catch {
      /* файл мог исчезнуть */
    }
  }
  try {
    return Date.now() - fs.statSync(dir).mtimeMs < PENDING_GRACE_MS ? 'pending' : -1;
  } catch {
    return null;
  }
}

function tryTake(dir: string): boolean {
  try {
    fs.mkdirSync(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw err;
  }
  fs.writeFileSync(path.join(dir, PID_FILE), String(process.pid));
  return true;
}

/** Снимает замок с мёртвым владельцем. rename атомарен: победит один из ждущих. */
function reapStale(dir: string, deadPid: number): void {
  const aside = `${dir}.stale.${process.pid}.${Date.now()}`;
  try {
    fs.renameSync(dir, aside);
  } catch {
    return;
  }
  const after = readHolder(aside);
  if (after !== deadPid && after !== -1) {
    // Успели забрать чужой свежий замок: вернуть на место.
    try {
      fs.renameSync(aside, dir);
      return;
    } catch {
      /* кто-то уже взял замок — ничего не поделать */
    }
  }
  fs.rmSync(aside, { recursive: true, force: true });
}

const cleanups: Array<() => void> = [];
let handlersInstalled = false;

/** Синхронная очистка при выходе и по SIGINT/SIGTERM (до снятия замка): остановить свои процессы. */
export function onShutdown(fn: () => void): void {
  cleanups.push(fn);
  installHandlers();
}

function runCleanups(): void {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    try {
      fn?.();
    } catch {
      /* best effort */
    }
  }
}

function installHandlers(): void {
  if (handlersInstalled) return;
  handlersInstalled = true;
  process.on('exit', runCleanups);
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      runCleanups();
      process.exit(signal === 'SIGINT' ? 130 : 143);
    });
  }
}

export async function acquireHeavyLock(options: HeavyLockOptions = {}): Promise<HeavyLock> {
  const dir = options.dir ?? HEAVY_LOCK_DIR;
  const pollMs = options.pollMs ?? POLL_MS;
  const maxWaitMs = options.maxWaitMs ?? MAX_WAIT_MS;
  const log = options.log ?? ((m: string) => console.log(m));
  const label = options.label ?? 'heavy';
  const started = Date.now();
  let announced = false;

  for (;;) {
    if (tryTake(dir)) break;
    const holder = readHolder(dir);
    if (holder === null) continue;
    if (typeof holder === 'number' && holder > 0 && !isAlive(holder)) {
      log(`[lock] ${label}: lock abandoned (PID ${holder} is dead), removing`);
      reapStale(dir, holder);
      continue;
    }
    if (holder === -1) {
      reapStale(dir, -1);
      continue;
    }
    const waited = Date.now() - started;
    if (waited >= maxWaitMs) {
      throw new Error(`[lock] ${label}: lock held for over ${Math.round(maxWaitMs / 60000)} min (PID ${holder})`);
    }
    if (!announced) {
      log(`[lock] ${label}: lock is held (PID ${holder}), waiting`);
      announced = true;
    } else {
      log(`[lock] ${label}: waiting for ${Math.round(waited / 1000)} s`);
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }

  const waitedMs = Date.now() - started;
  log(`[lock] ${label}: lock acquired, waited ${(waitedMs / 1000).toFixed(1)} s`);
  let released = false;
  const release = (): void => {
    if (released) return;
    released = true;
    try {
      const holder = readHolder(dir);
      if (holder === process.pid) fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  };
  onShutdown(release);
  return { waitedMs, release };
}

export async function withHeavyLock<T>(
  label: string,
  fn: (lock: HeavyLock) => Promise<T>,
  options: HeavyLockOptions = {},
): Promise<T> {
  const lock = await acquireHeavyLock({ ...options, label });
  try {
    return await fn(lock);
  } finally {
    lock.release();
  }
}
