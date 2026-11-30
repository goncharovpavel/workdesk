import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadConfig } from '../src/config';
import { buildPlist, installError, launchdLogPath, nodePathFromPlist, type InstallChecks } from '../src/autostart/plist';

/**
 * Установка/удаление/перезапуск/статус LaunchAgent. Все вызовы launchctl и fetch —
 * через передаваемые функции: тесты подменяют их и не трогают настоящий launchd.
 * `--dry-run` только печатает plist: ни конфиг, ни plist, ни launchctl не трогаются.
 */

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SERVER_DIR = path.join(REPO_ROOT, 'apps/server');
const MAIN_PATH = path.join(SERVER_DIR, 'src/main.ts');
const WEB_INDEX = path.join(REPO_ROOT, 'apps/web/dist/index.html');
const DEFAULT_LABEL = 'local.workdesk.server';

export type LaunchctlResult = { code: number; stdout: string; stderr: string };
export type Launchctl = (args: string[]) => Promise<LaunchctlResult>;
export type Health = { ok?: boolean; schemaVersion?: number } | null;
export type HealthCheck = (port: number, timeoutMs?: number) => Promise<Health>;

export type AutostartOptions = {
  label?: string;
  plistDir?: string;
  dryRun?: boolean;
  home?: string;
  env?: NodeJS.ProcessEnv;
  arch?: string;
  nodeVersion?: string;
  nodePath?: string;
  webIndex?: string;
  mainPath?: string;
  serverDir?: string;
  uid?: number;
  launchctl?: Launchctl;
  health?: HealthCheck;
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
  waitMs?: number;
  pollMs?: number;
  sleep?: (ms: number) => Promise<void>;
};

const sleepDefault = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export function defaultLaunchctl(args: string[]): Promise<LaunchctlResult> {
  const result = spawnSync('/bin/launchctl', args, { encoding: 'utf8' });
  return Promise.resolve({
    code: result.status ?? 1,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? result.error?.message ?? '',
  });
}

export function defaultHealth(port: number, timeoutMs = 1500): Promise<Health> {
  return (async () => {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`, {
        headers: { 'sec-fetch-site': 'same-origin' },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) return null;
      return (await res.json()) as Health;
    } catch {
      return null;
    }
  })();
}

function tail(file: string, lines: number): string[] {
  try {
    return fs.readFileSync(file, 'utf8').trimEnd().split('\n').slice(-lines);
  } catch {
    return [];
  }
}

function launchctlPid(stdout: string): number | null {
  const match = /^\s*pid = (\d+)\s*$/m.exec(stdout);
  return match ? Number(match[1]) : null;
}

function launchctlError(result: LaunchctlResult): string {
  return (result.stderr.trim() || result.stdout.trim() || `код ${result.code}`);
}

/**
 * `launchctl bootout` незагруженной метки даёт код 3 и «Boot-out failed: 3: No such process»;
 * это единственная ошибка, которую считаем «не загружен» (и код 0 — штатное снятие).
 */
export function bootoutNotLoaded(result: LaunchctlResult): boolean {
  if (result.code === 0) return true;
  const text = `${result.stdout}\n${result.stderr}`;
  return result.code === 3 && /(No such process|Could not find service|not found)/i.test(text);
}

export type Resolved = {
  label: string;
  plistDir: string;
  plistPath: string;
  home: string;
  env: NodeJS.ProcessEnv;
  uid: number;
  launchctl: Launchctl;
  health: HealthCheck;
  out: (line: string) => void;
  err: (line: string) => void;
  sleep: (ms: number) => Promise<void>;
  waitMs: number;
  pollMs: number;
  arch: string;
  nodeVersion: string;
  nodePath: string;
  webIndex: string;
  mainPath: string;
  serverDir: string;
};

function resolve(options: AutostartOptions): Resolved {
  const env = options.env ?? process.env;
  const home = options.home ?? env.WORKDESK_HOME ?? path.join(os.homedir(), 'Workdesk');
  const plistDir = options.plistDir ?? path.join(os.homedir(), 'Library/LaunchAgents');
  const label = options.label ?? DEFAULT_LABEL;
  return {
    label,
    plistDir,
    plistPath: path.join(plistDir, `${label}.plist`),
    home,
    env,
    uid: options.uid ?? process.getuid?.() ?? 0,
    launchctl: options.launchctl ?? defaultLaunchctl,
    health: options.health ?? defaultHealth,
    out: options.stdout ?? ((line) => console.log(line)),
    err: options.stderr ?? ((line) => console.error(line)),
    sleep: options.sleep ?? sleepDefault,
    waitMs: options.waitMs ?? 60_000,
    pollMs: options.pollMs ?? 500,
    arch: options.arch ?? process.arch,
    nodeVersion: options.nodeVersion ?? process.version,
    nodePath: options.nodePath ?? process.execPath,
    webIndex: options.webIndex ?? WEB_INDEX,
    mainPath: options.mainPath ?? MAIN_PATH,
    serverDir: options.serverDir ?? SERVER_DIR,
  };
}

async function waitUntilHealthy(r: Resolved, port: number): Promise<Health> {
  const deadline = Date.now() + r.waitMs;
  for (;;) {
    const health = await r.health(port, 1500);
    if (health?.ok) return health;
    if (Date.now() >= deadline) return null;
    await r.sleep(r.pollMs);
  }
}

function plistFor(r: Resolved, dataDir: string): string {
  return buildPlist({
    label: r.label,
    nodePath: r.nodePath,
    mainPath: r.mainPath,
    workingDirectory: r.serverDir,
    home: r.env.HOME ?? os.homedir(),
    workdeskHome: r.env.WORKDESK_HOME ?? null,
    modelsDir: r.env.WORKDESK_MODELS_DIR ?? null,
    dataDir,
  });
}

export async function install(options: AutostartOptions = {}): Promise<number> {
  const r = resolve(options);
  const prepare = options.dryRun ? loadConfig(r.home, { create: false }) : null;
  if (options.dryRun && prepare) {
    r.out(plistFor(r, prepare.dataDir).trimEnd());
    return 0;
  }

  const early: InstallChecks = {
    arch: r.arch,
    nodeVersion: r.nodeVersion,
    webIndexExists: fs.existsSync(r.webIndex),
    port: 0,
    healthResponding: false,
  };
  const earlyError = installError(early);
  if (earlyError) {
    r.err(earlyError);
    return 1;
  }

  const config = loadConfig(r.home);
  const current = await r.health(config.port, 1000);
  const busy = installError({ ...early, port: config.port, healthResponding: Boolean(current?.ok) });
  if (busy) {
    r.err(busy);
    return 1;
  }

  const plist = plistFor(r, config.dataDir);
  try {
    // launchd пишет stderr до запуска логгера: папка должна существовать.
    fs.mkdirSync(path.join(config.dataDir, 'logs'), { recursive: true });
    fs.mkdirSync(r.plistDir, { recursive: true });
    const tmp = `${r.plistPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, plist, { mode: 0o644 });
    fs.chmodSync(tmp, 0o644);
    fs.renameSync(tmp, r.plistPath);
  } catch (err) {
    r.err(`Не удалось записать plist: ${(err as Error).message}`);
    return 1;
  }

  const bootout = await r.launchctl(['bootout', `gui/${r.uid}/${r.label}`]);
  if (!bootoutNotLoaded(bootout)) {
    r.err(`Не удалось установить автозапуск: ${launchctlError(bootout)}`);
    return 1;
  }
  const boot = await r.launchctl(['bootstrap', `gui/${r.uid}`, r.plistPath]);
  if (boot.code !== 0) {
    r.err(`Не удалось загрузить автозапуск: ${boot.stderr.trim() || `код ${boot.code}`}`);
    return 1;
  }

  const health = await waitUntilHealthy(r, config.port);
  if (!health) {
    r.err(`Сервер не ответил за ${Math.round(r.waitMs / 1000)} с. Последние строки ${launchdLogPath(config.dataDir)}:`);
    for (const line of tail(launchdLogPath(config.dataDir), 20)) r.err(line);
    return 1;
  }

  r.out(
    `Автозапуск установлен: ${r.label}, Node ${r.nodePath} (${r.nodeVersion}, arm64). Workdesk: http://localhost:${config.port}. Логи: ${path.join(config.dataDir, 'logs')}`,
  );
  return 0;
}

function rejectDryRun(r: Resolved): number {
  r.err('--dry-run поддерживается только для install');
  return 1;
}

export async function uninstall(options: AutostartOptions = {}): Promise<number> {
  const r = resolve(options);
  if (options.dryRun) return rejectDryRun(r);
  const config = loadConfig(r.home, { create: false });
  const bootout = await r.launchctl(['bootout', `gui/${r.uid}/${r.label}`]);
  if (!bootoutNotLoaded(bootout)) {
    r.err(`Автозапуск не удалён: ${launchctlError(bootout)}`);
    return 1;
  }
  fs.rmSync(r.plistPath, { force: true });
  r.out(`Автозапуск удалён. Данные в ${config.dataDir} не тронуты.`);
  return 0;
}

export async function restart(options: AutostartOptions = {}): Promise<number> {
  const r = resolve(options);
  if (options.dryRun) return rejectDryRun(r);
  const config = loadConfig(r.home, { create: false });
  const printed = await r.launchctl(['print', `gui/${r.uid}/${r.label}`]);
  if (printed.code !== 0) {
    r.err('Автозапуск не установлен: pnpm autostart:install');
    return 1;
  }
  const kick = await r.launchctl(['kickstart', '-k', `gui/${r.uid}/${r.label}`]);
  if (kick.code !== 0) {
    r.err(`Не удалось перезапустить автозапуск: ${kick.stderr.trim() || `код ${kick.code}`}`);
    return 1;
  }
  const health = await waitUntilHealthy(r, config.port);
  if (!health) {
    r.err(`Сервер не ответил за ${Math.round(r.waitMs / 1000)} с. Последние строки ${launchdLogPath(config.dataDir)}:`);
    for (const line of tail(launchdLogPath(config.dataDir), 20)) r.err(line);
    return 1;
  }
  r.out(`Автозапуск перезапущен: ${r.label}. Workdesk: http://localhost:${config.port}.`);
  return 0;
}

export async function status(options: AutostartOptions = {}): Promise<number> {
  const r = resolve(options);
  if (options.dryRun) return rejectDryRun(r);
  const config = loadConfig(r.home, { create: false });
  const exists = fs.existsSync(r.plistPath);
  r.out(exists ? `Автозапуск: установлен — ${r.label}` : `Автозапуск: не установлен — ${r.label}`);

  const loaded = await r.launchctl(['print', `gui/${r.uid}/${r.label}`]);
  if (loaded.code === 0) {
    const pid = launchctlPid(loaded.stdout);
    r.out(`launchd: загружен${pid === null ? '' : `, PID ${pid}`}`);
  } else {
    r.out('launchd: не загружен');
  }

  if (exists) {
    let xml = '';
    try {
      xml = fs.readFileSync(r.plistPath, 'utf8');
    } catch {
      /* plist мог исчезнуть */
    }
    const node = nodePathFromPlist(xml);
    if (!node) {
      r.out('Node: путь в plist не найден');
    } else if (fs.existsSync(node)) {
      r.out(`Node: ${node} — есть`);
    } else {
      r.out(`Node ${node} не найден — переустанови автозапуск: pnpm autostart:install`);
    }
  }

  const health = await r.health(config.port, 1500);
  r.out(health?.ok ? `Workdesk: отвечает, схема v${health.schemaVersion ?? '?'}` : 'Workdesk: не отвечает');
  r.out(`Логи: ${path.join(config.dataDir, 'logs')}`);
  return 0;
}

export type Command = 'install' | 'uninstall' | 'restart' | 'status';

export type ParsedArgs = { command: Command | null; label?: string; plistDir?: string; dryRun: boolean };

export function parseArgs(argv: string[]): ParsedArgs {
  const out: ParsedArgs = { command: null, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--dry-run') out.dryRun = true;
    else if (arg === '--label') out.label = argv[++i];
    else if (arg === '--plist-dir') out.plistDir = argv[++i];
    else if (arg === 'install' || arg === 'uninstall' || arg === 'restart' || arg === 'status') out.command = arg;
  }
  return out;
}

const USAGE = 'Использование: autostart.ts install|uninstall|restart|status [--label <метка>] [--plist-dir <папка>] [--dry-run]';

export async function main(argv = process.argv.slice(2)): Promise<number> {
  const args = parseArgs(argv);
  const options: AutostartOptions = { label: args.label, plistDir: args.plistDir, dryRun: args.dryRun };
  switch (args.command) {
    case 'install':
      return install(options);
    case 'uninstall':
      return uninstall(options);
    case 'restart':
      return restart(options);
    case 'status':
      return status(options);
    default:
      console.error(USAGE);
      return 1;
  }
}

const invoked = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href === pathToFileURL(fileURLToPath(import.meta.url)).href : false;
if (invoked) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (err: unknown) => {
      console.error((err as Error).message);
      process.exitCode = 1;
    },
  );
}
