import fs from 'node:fs';
import http from 'node:http';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { inProcessService, workerService, type EmbedService } from './lib/embed-service';
import { MODELS, type EmbeddingModelKey } from '../src/embed/models';

/**
 * Дочерний процесс замера: одна конфигурация модели в одном режиме (главный поток или worker_threads).
 * Пока идёт индексация корпуса, в том же процессе работает HTTP-сервер с пустым маршрутом,
 * и раз в 100 мс к нему уходит запрос: так видно, не подвисает ли сервер.
 * Запускается оркестратором bench-embeddings.ts (в собранном виде, под arm64 Node).
 */
type Corpus = { pages: Array<{ id: string; source: string; text: string }> };
type Query = { q: string; expect: string; kind: string };

function arg(name: string): string {
  const i = process.argv.indexOf(`--${name}`);
  const value = i >= 0 ? process.argv[i + 1] : undefined;
  if (value === undefined) throw new Error(`parameter --${name} is required`);
  return value;
}

const key = arg('config') as EmbeddingModelKey;
const mode = arg('mode') as 'main' | 'worker';
const corpus = JSON.parse(fs.readFileSync(arg('corpus'), 'utf8')) as Corpus;
const queries = JSON.parse(fs.readFileSync(arg('queries'), 'utf8')) as Query[];
const modelsDir = arg('models-dir');
const outFile = arg('out');
const threadsArg = process.argv.indexOf('--threads');
const threads = threadsArg >= 0 ? Number(process.argv[threadsArg + 1]) : undefined;
const workerFile = fileURLToPath(new URL('./bench-worker.mjs', import.meta.url));

const MB = 1024 * 1024;
const PROBE_INTERVAL_MS = 100;

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index] as number;
}

const median = (values: number[]): number => percentile([...values].sort((a, b) => a - b), 50);

function dot(a: Float32Array, b: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += (a[i] ?? 0) * (b[i] ?? 0);
  return sum;
}

async function main(): Promise<void> {
  let peakRss = process.memoryUsage.rss();
  const rssTimer = setInterval(() => {
    peakRss = Math.max(peakRss, process.memoryUsage.rss());
  }, 100);

  const options = { modelsDir, threads };
  const service: EmbedService = mode === 'worker' ? workerService(key, options, workerFile) : inProcessService(key, options);

  const loadStart = performance.now();
  await service.load();
  const loadMs = performance.now() - loadStart;
  const rssAfterLoad = process.memoryUsage.rss();
  peakRss = Math.max(peakRss, rssAfterLoad);

  // Прогрев: первый вызов ONNX Runtime заметно дороже остальных, в замер индексации он не входит.
  await service.embedPassages(['прогрев модели']);

  // HTTP-сервер с пустым маршрутом и пробы раз в 100 мс.
  const server = http.createServer((_req, res) => res.end());
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  const agent = new http.Agent({ keepAlive: true });
  const latencies: number[] = [];
  let probing = true;
  let due = performance.now() + PROBE_INTERVAL_MS;
  const fire = (intended: number): void => {
    http
      .get({ host: '127.0.0.1', port, agent }, (res) => {
        res.resume();
        // Задержка считается от момента, когда проба должна была уйти: если цикл событий стоял, это видно.
        res.on('end', () => latencies.push(performance.now() - intended));
      })
      .on('error', () => undefined);
  };
  const tick = (): void => {
    if (!probing) return;
    fire(due);
    due += PROBE_INTERVAL_MS;
    setTimeout(tick, Math.max(0, due - performance.now()));
  };
  setTimeout(tick, PROBE_INTERVAL_MS);
  const loopDelay = monitorEventLoopDelay({ resolution: 10 });
  loopDelay.enable();

  // Индексация: по каждой странице нарезка и эмбеддинги её фрагментов.
  const chunkTexts: string[] = [];
  const chunkOwner: string[] = [];
  const vectors: Float32Array[] = [];
  let tokens = 0;
  let chunkMs = 0;
  let embedMs = 0;
  const indexStart = performance.now();
  for (const page of corpus.pages) {
    const c0 = performance.now();
    const chunked = await service.chunk(page.text);
    chunkMs += performance.now() - c0;
    tokens += chunked.tokens;
    const e0 = performance.now();
    const pageVectors = await service.embedPassages(chunked.texts);
    embedMs += performance.now() - e0;
    for (let i = 0; i < chunked.texts.length; i++) {
      chunkTexts.push(chunked.texts[i] as string);
      chunkOwner.push(page.id);
      vectors.push(pageVectors[i] as Float32Array);
    }
  }
  const indexMs = performance.now() - indexStart;

  loopDelay.disable();
  probing = false;
  await new Promise((resolve) => setTimeout(resolve, 200));
  const probes = [...latencies].sort((a, b) => a - b);
  agent.destroy();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  server.closeAllConnections();

  // Запросы: задержка одного запроса и качество поиска.
  const queryMs: number[] = [];
  const perQuery: Array<{ q: string; kind: string; expect: string; rank: number | null; top: string }> = [];
  for (const query of queries) {
    const q0 = performance.now();
    const [qv] = await service.embedQueries([query.q]);
    queryMs.push(performance.now() - q0);
    const best = new Map<string, number>();
    vectors.forEach((v, i) => {
      const owner = chunkOwner[i] as string;
      const score = dot(qv as Float32Array, v);
      if (score > (best.get(owner) ?? -Infinity)) best.set(owner, score);
    });
    const ranking = [...best.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);
    const position = ranking.indexOf(query.expect);
    perQuery.push({ q: query.q, kind: query.kind, expect: query.expect, rank: position >= 0 ? position + 1 : null, top: ranking[0] ?? '' });
  }
  await service.close();
  clearInterval(rssTimer);
  peakRss = Math.max(peakRss, process.memoryUsage.rss());

  const metrics = (rows: typeof perQuery): { queries: number; hit1: number; hit3: number; hit5: number; mrr: number } => {
    const n = rows.length || 1;
    const hit = (k: number): number => rows.filter((r) => r.rank !== null && r.rank <= k).length / n;
    return {
      queries: rows.length,
      hit1: hit(1),
      hit3: hit(3),
      hit5: hit(5),
      mrr: rows.reduce((sum, r) => sum + (r.rank ? 1 / r.rank : 0), 0) / n,
    };
  };
  const kinds = [...new Set(perQuery.map((r) => r.kind))];
  const eldMs = (ns: number): number => ns / 1e6;

  const result = {
    config: key,
    mode,
    spec: MODELS[key],
    node: { arch: process.arch, version: process.version },
    threads: threads ?? 'default',
    loadMs: Math.round(loadMs),
    rssAfterLoadMb: Math.round(rssAfterLoad / MB),
    rssPeakMb: Math.round(peakRss / MB),
    pages: corpus.pages.length,
    chunks: chunkTexts.length,
    tokens,
    chunkMs: Math.round(chunkMs),
    embedMs: Math.round(embedMs),
    indexMs: Math.round(indexMs),
    chunksPerSec: Number((chunkTexts.length / (indexMs / 1000)).toFixed(2)),
    tokensPerSec: Math.round(tokens / (indexMs / 1000)),
    queryMedianMs: Number(median(queryMs).toFixed(1)),
    probe: {
      count: probes.length,
      p50Ms: Number(percentile(probes, 50).toFixed(1)),
      p99Ms: Number(percentile(probes, 99).toFixed(1)),
      maxMs: Number((probes[probes.length - 1] ?? 0).toFixed(1)),
    },
    eventLoopDelay: {
      meanMs: Number(eldMs(loopDelay.mean).toFixed(1)),
      p99Ms: Number(eldMs(loopDelay.percentile(99)).toFixed(1)),
      maxMs: Number(eldMs(loopDelay.max).toFixed(1)),
    },
    quality: { all: metrics(perQuery), byKind: Object.fromEntries(kinds.map((k) => [k, metrics(perQuery.filter((r) => r.kind === k))])), perQuery },
  };
  fs.writeFileSync(outFile, JSON.stringify(result, null, 2));
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
