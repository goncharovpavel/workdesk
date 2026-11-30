import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { onShutdown } from '@workdesk/shared/heavy-lock';

/** Запуск и остановка своих процессов. Останавливаем только то, что запустили сами, по PID. */

export const EXTENSION_DIR = fileURLToPath(new URL('../../', import.meta.url));
export const REPO_ROOT = path.resolve(EXTENSION_DIR, '../..');
export const SERVER_DIR = path.join(REPO_ROOT, 'apps/server');
export const FIREFOX_BIN = '/Applications/Firefox.app/Contents/MacOS/firefox';

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function childrenOf(pid: number): number[] {
  try {
    const out = execFileSync('pgrep', ['-P', String(pid)], { encoding: 'utf8' });
    return out.split('\n').map((s) => Number.parseInt(s, 10)).filter((n) => Number.isInteger(n));
  } catch {
    return [];
  }
}

/** PID процесса и всех его потомков. */
export function descendants(pid: number): number[] {
  const all: number[] = [];
  const queue = [pid];
  while (queue.length > 0) {
    const current = queue.shift() as number;
    all.push(current);
    queue.push(...childrenOf(current));
  }
  return all;
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** PID процессов, в командной строке которых есть наш уникальный временный каталог (профиль Firefox). */
export function pidsUsingPath(marker: string): number[] {
  try {
    const out = execFileSync('pgrep', ['-f', marker], { encoding: 'utf8' });
    return out
      .split('\n')
      .map((s) => Number.parseInt(s, 10))
      .filter((n) => Number.isInteger(n) && n !== process.pid);
  } catch {
    return [];
  }
}

export type Managed = { name: string; child: ChildProcess; extraMarkers: string[]; stop(): Promise<void> };

const managed = new Set<Managed>();

/** Мягкая остановка дерева процессов, затем жёсткая. Только свои PID. */
async function killTree(rootPid: number, markers: string[]): Promise<void> {
  const pids = new Set<number>(descendants(rootPid));
  for (const marker of markers) for (const pid of pidsUsingPath(marker)) pids.add(pid);
  const list = [...pids];
  for (const pid of list) {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      /* уже завершён */
    }
  }
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline && list.some(isAlive)) await sleep(200);
  for (const pid of list) {
    if (isAlive(pid)) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        /* уже завершён */
      }
    }
  }
}

export function spawnManaged(
  name: string,
  command: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; logFile?: string; markers?: string[] },
): Managed {
  const out = options.logFile ? fs.openSync(options.logFile, 'a') : 'ignore';
  const child = spawn(command, args, {
    cwd: options.cwd,
    env: { ...process.env, ...options.env },
    stdio: ['ignore', out, out],
  });
  if (typeof out === 'number') fs.closeSync(out);
  const handle: Managed = {
    name,
    child,
    extraMarkers: options.markers ?? [],
    async stop() {
      managed.delete(handle);
      if (child.pid !== undefined) await killTree(child.pid, handle.extraMarkers);
    },
  };
  managed.add(handle);
  return handle;
}

/** Синхронная остановка всех запущенных процессов (при SIGINT/SIGTERM и выходе). */
export function stopAllSync(): void {
  for (const handle of [...managed]) {
    const pids = new Set<number>(handle.child.pid !== undefined ? descendants(handle.child.pid) : []);
    for (const marker of handle.extraMarkers) for (const pid of pidsUsingPath(marker)) pids.add(pid);
    for (const pid of pids) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        /* уже завершён */
      }
    }
    managed.delete(handle);
  }
}

onShutdown(stopAllSync);

export async function waitFor<T>(
  what: string,
  probe: () => Promise<T | null | undefined | false>,
  { timeoutMs, intervalMs = 500 }: { timeoutMs: number; intervalMs?: number },
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const value = await probe();
      if (value) return value;
    } catch {
      /* пробуем ещё */
    }
    if (Date.now() > deadline) throw new Error(`не дождался: ${what} (${Math.round(timeoutMs / 1000)} с)`);
    await sleep(intervalMs);
  }
}

/** Сервер Workdesk как дочерний процесс; конфиг с портом и токеном пишется заранее. */
export async function startWorkdeskServer(options: {
  home: string;
  port: number;
  token: string;
  logFile: string;
  /** AI-обработка (этап 4): адрес поддельного OpenAI-совместимого сервера и ключ. */
  ai?: { baseUrl: string; apiKey: string; model: string };
  env?: Record<string, string>;
}): Promise<Managed> {
  fs.mkdirSync(options.home, { recursive: true });
  const configFile = path.join(options.home, 'config.json');
  const config: Record<string, unknown> = { port: options.port, dataDir: path.join(options.home, 'data'), token: options.token };
  // Обработка и «Спросить AI» на одном поддельном сервере: отдельные ключи в e2e не нужны.
  if (options.ai) config.ai = { processing: options.ai, answers: options.ai };
  // Повторный старт (сценарий очереди) не затирает дописанные сервером блоки.
  let previous: Record<string, unknown> = {};
  try {
    previous = JSON.parse(fs.readFileSync(configFile, 'utf8')) as Record<string, unknown>;
  } catch {
    /* первый старт */
  }
  fs.writeFileSync(configFile, JSON.stringify({ ...previous, ...config }, null, 2), { mode: 0o600 });
  const handle = spawnManaged('workdesk-server', process.execPath, ['--import', 'tsx', 'src/main.ts'], {
    cwd: SERVER_DIR,
    env: { WORKDESK_HOME: options.home, ...options.env },
    logFile: options.logFile,
  });
  await waitFor(
    'сервер Workdesk',
    async () => {
      const res = await fetch(`http://127.0.0.1:${options.port}/api/capture/ping`, { headers: { 'x-workdesk-token': options.token } });
      return res.ok;
    },
    { timeoutMs: 30_000 },
  );
  return handle;
}
