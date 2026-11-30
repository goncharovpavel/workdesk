import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { acquireHeavyLock, onShutdown } from '@workdesk/shared/heavy-lock';
import { MODEL_KEYS, type EmbeddingModelKey } from '../src/embed/models';
import { redditJsonToText } from './lib/corpus';

/**
 * Замер эмбеддингов (этап 1, G). Оркестратор: под общим замком строит корпус из данных прогона захвата,
 * собирает дочерний процесс и worker, затем по очереди гоняет конфигурации и режимы, каждую в отдельном
 * процессе под `/usr/bin/time -l`. Результат: reports/embeddings.json и таблица в stdout.
 *
 * Параметры: --data <папка данных прогона C> --tmp <TMP> [--configs a,b] [--modes main,worker]
 *            [--pages id1,id2] [--threads N] [--node <arm64 node>] [--out <файл>] [--smoke]
 * --smoke: проверка самого скрипта на фикстурах (корпус из fixture-*, один запрос), в отчёт не идёт.
 *
 * Дочерний процесс запускается под arm64 Node: onnxruntime-node 1.30 не содержит сборки darwin/x64,
 * а Node из nvm на этом Mac — x64 (Rosetta).
 */
const SERVER_DIR = fileURLToPath(new URL('..', import.meta.url));
const REPO_ROOT = path.resolve(SERVER_DIR, '../..');
const MODELS_DIR = process.env.WORKDESK_MODELS_DIR ?? path.join(process.env.HOME ?? '', 'Workdesk', 'models');
/** arm64 Node для дочернего процесса: `--node`, затем `WORKDESK_ARM64_NODE`, затем текущий node, если он сам arm64. */
function defaultArm64Node(): string {
  if (process.env.WORKDESK_ARM64_NODE) return process.env.WORKDESK_ARM64_NODE;
  if (process.arch === 'arm64') return process.execPath;
  throw new Error('Нужен Node под arm64: запустите бенч под ним или укажите путь в WORKDESK_ARM64_NODE (или --node).');
}
const CHILD_TIMEOUT_MS = 20 * 60_000;

function arg(name: string, fallback?: string): string {
  const i = process.argv.indexOf(`--${name}`);
  const value = i >= 0 ? process.argv[i + 1] : undefined;
  if (value !== undefined) return value;
  if (fallback !== undefined) return fallback;
  throw new Error(`нужен параметр --${name}`);
}

type TestSet = {
  pages: Array<{ id: string }>;
  queries: Array<{ q: string; expect: string; kind: string }>;
};
type SpikeRecord = { label: string | null; decoy: boolean; error: string | null; text: string; redditFiles: Record<string, string> };
type CorpusPage = { id: string; source: string; text: string };

function readRecords(dataDir: string): SpikeRecord[] {
  const dir = path.join(dataDir, 'spike');
  return fs
    .readdirSync(dir)
    .filter((n) => /^[A-Za-z0-9_-]{16,64}\.json$/.test(n))
    .map((n) => JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')) as SpikeRecord);
}

/** Корпус: для Reddit — тред из `.json` (где комментариев больше), иначе текст страницы. */
function buildCorpus(dataDir: string, testSet: TestSet, onlyPages: string[] | null): { pages: CorpusPage[]; excluded: Array<{ id: string; reason: string }> } {
  const records = readRecords(dataDir);
  const pages: CorpusPage[] = [];
  const excluded: Array<{ id: string; reason: string }> = [];
  for (const page of testSet.pages) {
    if (onlyPages && !onlyPages.includes(page.id)) continue;
    const record = records.find((r) => r.label === page.id && !r.decoy && !r.error);
    if (!record) {
      excluded.push({ id: page.id, reason: 'нет захвата' });
      continue;
    }
    let text = record.text;
    let source = 'page-text';
    let bestComments = -1;
    for (const file of Object.values(record.redditFiles)) {
      try {
        const parsed = redditJsonToText(JSON.parse(fs.readFileSync(path.join(dataDir, 'spike', file), 'utf8')));
        if (parsed && parsed.comments > bestComments && parsed.text.trim()) {
          bestComments = parsed.comments;
          text = parsed.text;
          source = `reddit-json (${parsed.comments} комментариев)`;
        }
      } catch {
        /* битый ответ: останется текст страницы */
      }
    }
    if (!text.trim()) {
      excluded.push({ id: page.id, reason: 'нет текста' });
      continue;
    }
    pages.push({ id: page.id, source, text });
  }
  return { pages, excluded };
}

function capture(command: string, args: string[] = []): string {
  try {
    return execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch (err) {
    return (err as { stdout?: string }).stdout?.toString().trim() ?? '';
  }
}

function machineState(): Record<string, unknown> {
  const firefox = capture('pgrep', ['-x', 'firefox']).split('\n').filter(Boolean);
  const pressure = capture('memory_pressure', ['-Q']);
  return {
    at: new Date().toISOString(),
    userFirefoxRunning: firefox.length > 0,
    firefoxMainProcesses: firefox.length,
    memoryPressure: pressure.split('\n').filter((l) => /free percentage|total/i.test(l)).join(' | '),
    swap: capture('sysctl', ['-n', 'vm.swapusage']),
    vmStat: capture('vm_stat').split('\n').slice(0, 6).join(' | '),
  };
}

function parseTime(stderr: string): { maxRssMb: number | null; peakFootprintMb: number | null; realSec: number | null } {
  const pick = (label: RegExp): number | null => {
    const m = new RegExp(`^\\s*([0-9.]+)\\s+${label.source}`, 'm').exec(stderr);
    return m ? Number(m[1]) : null;
  };
  const rss = pick(/maximum resident set size/);
  const peak = pick(/peak memory footprint/);
  const real = /^\s*([0-9.]+)\s+real/m.exec(stderr);
  return {
    maxRssMb: rss === null ? null : Math.round(rss / (1024 * 1024)),
    peakFootprintMb: peak === null ? null : Math.round(peak / (1024 * 1024)),
    realSec: real ? Number(real[1]) : null,
  };
}

async function runChild(node: string, script: string, args: string[], logFile: string): Promise<{ code: number | null; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn('/usr/bin/time', ['-l', node, script, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    onShutdown(() => child.kill('SIGKILL'));
    let stderr = '';
    const log = fs.createWriteStream(logFile);
    child.stdout.pipe(log, { end: false });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
      log.write(chunk);
    });
    const timer = setTimeout(() => child.kill('SIGKILL'), CHILD_TIMEOUT_MS);
    child.on('error', reject);
    child.on('close', (code) => {
      clearTimeout(timer);
      log.end();
      resolve({ code, stderr });
    });
  });
}

async function main(): Promise<void> {
  const dataDir = arg('data');
  const tmp = arg('tmp');
  const out = arg('out', path.join(REPO_ROOT, 'reports/embeddings.json'));
  const configs = arg('configs', MODEL_KEYS.join(',')).split(',') as EmbeddingModelKey[];
  const modes = arg('modes', 'main,worker').split(',') as Array<'main' | 'worker'>;
  const onlyPages = process.argv.includes('--pages') ? arg('pages').split(',') : null;
  const smoke = process.argv.includes('--smoke');
  const node = process.argv.includes('--node') ? arg('node') : defaultArm64Node();
  const threads = process.argv.includes('--threads') ? arg('threads') : null;

  const lock = await acquireHeavyLock({ label: 'bench-embeddings' });
  console.log(`[bench] ожидание замка: ${(lock.waitedMs / 1000).toFixed(1)} с`);
  fs.mkdirSync(tmp, { recursive: true });
  fs.appendFileSync(path.join(tmp, 'lock-waits.log'), `${new Date().toISOString()} bench-embeddings ${lock.waitedMs} мс\n`);
  const benchDir = path.join(tmp, 'bench');
  fs.mkdirSync(benchDir, { recursive: true });

  try {
    let testSet = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'eval/test-set.json'), 'utf8')) as TestSet;
    if (smoke) {
      testSet = {
        pages: [{ id: 'fixture-article' }, { id: 'fixture-landing' }],
        queries: [{ q: 'как сохранить страницу целиком вместе с картинками', expect: 'fixture-article', kind: 'ru' }],
      };
    }
    const { pages, excluded } = buildCorpus(dataDir, testSet, onlyPages);
    const queries = testSet.queries.filter((q) => pages.some((p) => p.id === q.expect));
    fs.writeFileSync(path.join(benchDir, 'corpus.json'), JSON.stringify({ pages }));
    fs.writeFileSync(path.join(benchDir, 'queries.json'), JSON.stringify(queries));
    console.log(`[bench] корпус: ${pages.length} страниц, исключено ${excluded.length} (${excluded.map((e) => `${e.id}: ${e.reason}`).join('; ')}), запросов ${queries.length}`);

    // Сборка дочернего процесса и worker: tsx в arm64 Node не работает (esbuild x64), поэтому заранее собираем в JS.
    const buildDir = path.join(SERVER_DIR, 'dist/bench');
    fs.rmSync(buildDir, { recursive: true, force: true });
    await build({
      entryPoints: {
        'bench-child': path.join(SERVER_DIR, 'scripts/bench-child.ts'),
        'bench-worker': path.join(SERVER_DIR, 'scripts/bench-worker.ts'),
      },
      outdir: buildDir,
      outExtension: { '.js': '.mjs' },
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node22',
      external: ['@huggingface/transformers'],
      logLevel: 'warning',
    });

    const state = machineState();
    console.log(`[bench] состояние машины: ${JSON.stringify(state)}`);

    const results: unknown[] = [];
    const failures: Array<{ config: string; mode: string; error: string }> = [];
    for (const config of configs) {
      for (const mode of modes) {
        const outFile = path.join(benchDir, `${config}-${mode}.json`);
        fs.rmSync(outFile, { force: true });
        const args = [
          '--config', config, '--mode', mode, '--corpus', path.join(benchDir, 'corpus.json'), '--queries', path.join(benchDir, 'queries.json'),
          '--models-dir', MODELS_DIR, '--out', outFile,
          ...(threads ? ['--threads', threads] : []),
        ];
        const started = Date.now();
        console.log(`[bench] ${config} / ${mode} ...`);
        const { code, stderr } = await runChild(node, path.join(buildDir, 'bench-child.mjs'), args, path.join(benchDir, `${config}-${mode}.log`));
        const time = parseTime(stderr);
        if (code !== 0 || !fs.existsSync(outFile)) {
          failures.push({ config, mode, error: `код ${code}: ${stderr.split('\n').filter((l) => !/^\s+[0-9]/.test(l)).slice(-5).join(' ').slice(0, 400)}` });
          console.log(`[bench] ${config} / ${mode}: ошибка (код ${code})`);
          continue;
        }
        const result = JSON.parse(fs.readFileSync(outFile, 'utf8')) as Record<string, unknown>;
        results.push({ ...result, timeL: time, wallSec: Number(((Date.now() - started) / 1000).toFixed(1)) });
        console.log(`[bench] ${config} / ${mode}: готово за ${((Date.now() - started) / 1000).toFixed(0)} с, пик RSS ${time.maxRssMb} МБ`);
      }
    }

    const report = {
      generatedAt: new Date().toISOString(),
      machine: { ...state, cpu: capture('sysctl', ['-n', 'machdep.cpu.brand_string']), ramGb: Number(capture('sysctl', ['-n', 'hw.memsize'])) / 1024 ** 3 },
      node: { used: node, orchestratorArch: process.arch },
      corpus: { pages: pages.map((p) => ({ id: p.id, source: p.source, chars: p.text.length })), excluded, queries: queries.length },
      failures,
      results,
    };
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify(report, null, 2) + '\n');
    console.log(`[bench] записано ${out}`);
  } finally {
    lock.release();
  }
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(err);
    process.exit(1);
  },
);
