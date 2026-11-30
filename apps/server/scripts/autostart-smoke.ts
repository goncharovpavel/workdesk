import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { acquireHeavyLock } from '@workdesk/shared/heavy-lock';
import { nodePathFromPlist } from '../src/autostart/plist';
import { defaultLaunchctl, install, restart, status, uninstall, type LaunchctlResult } from './autostart';

/**
 * Проверка автозапуска настоящим launchd. Метка — только local.workdesk.e2e-<port>,
 * plist — только в <TMP>/launchagents. Всё под общим замком тяжёлых шагов.
 * Отчёт: reports/autostart-smoke.json.
 */

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const REPORT_FILE = path.join(REPO_ROOT, 'reports/autostart-smoke.json');
const ARCH = process.arch;
const NODE = process.version;

function arg(name: string, fallback: string): string {
  const argv = process.argv.slice(2);
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1]! : fallback;
}

const PORT = Number(arg('port', '4801'));
const TMP = path.resolve(arg('tmp', path.join(process.env.TMPDIR ?? '/tmp', 'workdesk-autostart')));

const label = `local.workdesk.e2e-${PORT}`;
const home = path.join(TMP, 'autostart-home');
const plistDir = path.join(TMP, 'launchagents');
const plistPath = path.join(plistDir, `${label}.plist`);
const uid = process.getuid?.() ?? 0;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function health(): Promise<{ ok?: boolean; schemaVersion?: number } | null> {
  try {
    const res = await fetch(`http://127.0.0.1:${PORT}/api/health`, {
      headers: { 'sec-fetch-site': 'same-origin' },
      signal: AbortSignal.timeout(1500),
    });
    return res.ok ? ((await res.json()) as { ok?: boolean; schemaVersion?: number }) : null;
  } catch {
    return null;
  }
}

async function waitHealth(timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if ((await health())?.ok) return true;
    if (Date.now() > deadline) return false;
    await sleep(300);
  }
}

async function launchctl(args: string[]): Promise<LaunchctlResult> {
  return defaultLaunchctl(args);
}

async function launchdPid(): Promise<number | null> {
  const printed = await launchctl(['print', `gui/${uid}/${label}`]);
  if (printed.code !== 0) return null;
  const match = /^\s*pid = (\d+)\s*$/m.exec(printed.stdout);
  return match ? Number(match[1]) : null;
}

async function waitPid(predicate: (pid: number | null) => boolean, timeoutMs: number): Promise<number | null> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const pid = await launchdPid();
    if (predicate(pid)) return pid;
    if (Date.now() > deadline) return null;
    await sleep(300);
  }
}

async function portFree(): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port: PORT });
    socket.setTimeout(1000);
    socket.once('connect', () => {
      socket.destroy();
      resolve(false);
    });
    socket.once('error', () => resolve(true));
    socket.once('timeout', () => {
      socket.destroy();
      resolve(true);
    });
  });
}

async function waitPortFree(timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await portFree()) return true;
    if (Date.now() > deadline) return false;
    await sleep(300);
  }
}

async function api(pathname: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`http://127.0.0.1:${PORT}${pathname}`, {
    ...init,
    headers: { 'sec-fetch-site': 'same-origin', ...(init.body ? { 'content-type': 'application/json' } : {}), ...init.headers },
  });
}

type Processing = { jobs: { embed: Record<string, number> } };

async function embedDone(): Promise<boolean> {
  try {
    const res = await api('/api/processing');
    if (!res.ok) return false;
    const body = (await res.json()) as Processing;
    const embed = body.jobs.embed;
    return (embed.done ?? 0) >= 1 && (embed.pending ?? 0) === 0 && (embed.running ?? 0) === 0;
  } catch {
    return false;
  }
}

async function waitEmbedDone(timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await embedDone()) return true;
    if (Date.now() > deadline) return false;
    await sleep(1000);
  }
}

type Steps = Record<string, boolean | number | string | null>;

async function run(): Promise<{ steps: Steps; notes: string[] }> {
  const steps: Steps = {};
  const notes: string[] = [];
  fs.rmSync(home, { recursive: true, force: true });
  fs.mkdirSync(home, { recursive: true });
  const dataDir = path.join(home, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const config = {
    port: PORT,
    dataDir,
    token: crypto.randomBytes(32).toString('base64url'),
    ai: {
      processing: { baseUrl: 'http://127.0.0.1:9/v1', apiKey: '', model: 'deepseek-flash' },
      answers: { baseUrl: 'http://127.0.0.1:9/v1', apiKey: '', model: 'deepseek-flash' },
    },
  };
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify(config, null, 2), { mode: 0o600 });
  process.env.WORKDESK_HOME = home;
  if (!process.env.WORKDESK_MODELS_DIR) throw new Error('WORKDESK_MODELS_DIR is not set: embeddings will not run in the check');

  const options = { label, plistDir, home, waitMs: 60_000, pollMs: 500 };

  // Убрать возможный хвост прошлой проверки.
  await uninstall(options);
  await sleep(500);

  // 1–2. Установка, health, launchd PID, plutil.
  steps.install = (await install(options)) === 0;
  steps.healthAfterInstall = await waitHealth(20_000);
  const pid1 = await waitPid((pid) => typeof pid === 'number' && pid > 0, 15_000);
  steps.launchdPid = pid1;
  steps.pidFound = pid1 !== null;
  steps.plistExists = fs.existsSync(plistPath);
  try {
    execFileSync('plutil', ['-lint', plistPath], { encoding: 'utf8' });
    steps.plutil = true;
  } catch {
    steps.plutil = false;
  }
  if (!steps.install || !steps.healthAfterInstall || !steps.pidFound || pid1 === null || !steps.plistExists || !steps.plutil) {
    notes.push('install did not finish');
    return { steps, notes };
  }

  // 3. Заметка → задача embed дошла до done под launchd.
  const text = 'Проверка автозапуска Workdesk. '.repeat(10);
  const created = await api('/api/notes', { method: 'POST', body: JSON.stringify({ text, private: false }) });
  steps.noteCreated = created.status === 201;
  steps.embedDone = await waitEmbedDone(180_000);
  if (!steps.noteCreated || !steps.embedDone) {
    notes.push('embedding under launchd did not reach done');
    return { steps, notes };
  }

  // 4. kill -9 своего PID → launchd перезапускает, health и другой PID не позже 30 с.
  process.kill(pid1, 'SIGKILL');
  steps.restartedHealth = await waitHealth(30_000);
  const pid2 = await waitPid((pid) => typeof pid === 'number' && pid !== pid1, 30_000);
  steps.restartedPidChanged = pid2 !== null && pid2 !== pid1;
  if (!steps.restartedHealth || !steps.restartedPidChanged || pid2 === null) {
    notes.push('launchd did not restart the server after kill -9');
    return { steps, notes };
  }

  // 5. restart → PID сменился, health отвечает.
  steps.restart = (await restart(options)) === 0;
  steps.healthAfterRestart = await waitHealth(20_000);
  const pid3 = await waitPid((pid) => typeof pid === 'number' && pid !== pid2, 20_000);
  steps.restartPidChanged = pid3 !== null && pid3 !== pid2;
  if (!steps.restart || !steps.healthAfterRestart || !steps.restartPidChanged) {
    notes.push('restart did not change the PID');
    return { steps, notes };
  }

  // 6. status: «загружен», PID, существующий node.
  const lines: string[] = [];
  steps.statusCode = await status({ ...options, stdout: (line) => lines.push(line), stderr: (line) => lines.push(line) });
  const textStatus = lines.join('\n');
  steps.statusLoaded = textStatus.includes('launchd: loaded');
  steps.statusPid = textStatus.includes(`PID ${pid3}`);
  let node: string | null = null;
  try {
    node = nodePathFromPlist(fs.readFileSync(plistPath, 'utf8'));
  } catch {
    node = null;
  }
  steps.statusNode = node !== null && textStatus.includes(node) && fs.existsSync(node);
  steps.healthAfterStatus = (await health())?.ok === true;
  notes.push(...lines);

  // 7. uninstall: метки нет, plist удалён, порт свободен, данные на месте.
  steps.uninstall = (await uninstall(options)) === 0;
  const printed = await launchctl(['print', `gui/${uid}/${label}`]);
  steps.labelGone = printed.code !== 0;
  steps.plistGone = !fs.existsSync(plistPath);
  steps.portFree = await waitPortFree(10_000);
  steps.dataKept = fs.existsSync(dataDir) && fs.existsSync(path.join(home, 'config.json'));
  if (!steps.labelGone || !steps.plistGone || !steps.portFree || !steps.dataKept) notes.push('uninstall left leftovers');
  return { steps, notes };
}

type Cleanup = { labelGone: boolean; plistGone: boolean; portFree: boolean; dataKept: boolean };

function writeReport(report: Record<string, unknown>): void {
  report.finishedAt = new Date().toISOString();
  fs.mkdirSync(path.dirname(REPORT_FILE), { recursive: true });
  fs.writeFileSync(REPORT_FILE, JSON.stringify(report, null, 2) + '\n');
}

async function cleanupLabel(): Promise<Cleanup> {
  try {
    await uninstall({ label, plistDir, home, waitMs: 5000, stdout: () => undefined, stderr: () => undefined });
  } catch {
    /* уборка не должна скрывать исходную ошибку */
  }
  const printed = await launchctl(['print', `gui/${uid}/${label}`]);
  return {
    labelGone: printed.code !== 0,
    plistGone: !fs.existsSync(plistPath),
    portFree: await waitPortFree(10_000),
    dataKept: fs.existsSync(home) && fs.existsSync(path.join(home, 'config.json')),
  };
}

async function main(): Promise<void> {
  const startedAt = new Date().toISOString();
  const report: Record<string, unknown> = { startedAt, port: PORT, label, arch: ARCH, node: NODE, tmp: TMP };
  let lock: Awaited<ReturnType<typeof acquireHeavyLock>> | null = null;
  let cleaning: Promise<Cleanup> | null = null;
  // Уборку регистрируем только после захвата замка: без замка чужая метка не наша забота.
  const cleanup = (): Promise<Cleanup> => {
    cleaning ??= cleanupLabel();
    return cleaning;
  };
  const finish = async (signal?: string): Promise<void> => {
    const result = await cleanup();
    report.cleanup = result;
    report.labelGone = result.labelGone;
    if (signal) {
      report.signal = signal;
      report.ok = false;
    } else {
      const steps = report.steps as Steps | undefined;
      const booleans = steps ? Object.values(steps).filter((v): v is boolean => typeof v === 'boolean') : [];
      report.ok = report.fatal === undefined && booleans.length > 0 && booleans.every(Boolean) && result.labelGone;
    }
    lock?.release();
    lock = null;
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
    writeReport(report);
    console.log(`[autostart-smoke] ${JSON.stringify({ ok: report.ok, steps: report.steps ?? null, labelGone: report.labelGone })}`);
    console.log(`report: ${REPORT_FILE}`);
  };
  const onSignal = (_signal: string): void => {
    void (async () => {
      await finish(_signal);
      process.exit(_signal === 'SIGINT' ? 130 : 143);
    })();
  };

  try {
    lock = await acquireHeavyLock({ label: `stage7-autostart:${PORT}` });
    process.once('SIGINT', onSignal);
    process.once('SIGTERM', onSignal);
    const result = await run();
    report.steps = result.steps;
    report.notes = result.notes;
  } catch (err) {
    report.ok = false;
    report.fatal = (err as Error).stack ?? String(err);
  } finally {
    if (lock) {
      await finish();
    } else {
      report.ok = false;
      report.finishedAt = new Date().toISOString();
      writeReport(report);
      console.log(`[autostart-smoke] ${JSON.stringify({ ok: false, steps: report.steps ?? null, labelGone: false })}`);
    }
  }
  if (report.ok !== true) process.exitCode = 1;
}

await main();
