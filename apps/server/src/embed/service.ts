import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { EmbeddingsState } from '@workdesk/shared';
import type { EmbeddingsConfig } from '../config';
import { MODELS, type EmbeddingModelKey } from './models';
import type { EmbedWorkerData, WorkerReply, WorkerRequest } from './worker';

/**
 * Сервис эмбеддингов: очередь к одному исполнителю (worker_threads) с приоритетом запросов поиска.
 * Фрагменты уходят пачками по 8, запрос поиска встаёт в начало очереди и ждёт не дольше одной пачки.
 * Модель загружается при первом вызове и выгружается (worker завершается) после простоя.
 */

export const PASSAGE_BATCH = 8;
/** Не больше фрагментов текста на запись. */
export const MAX_TEXT_CHUNKS = 400;
/** После неудачной загрузки модели — новая попытка не раньше чем через минуту. */
const LOAD_RETRY_MS = 60_000;

export class EmbedUnavailableError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'EmbedUnavailableError';
  }
}

export type EmbedStatus = { state: EmbeddingsState; reason: string | null };

export interface EmbedService {
  readonly model: string;
  readonly dim: number;
  status(): EmbedStatus;
  /** false — модель недоступна (нет файлов, не arm64, загрузка не удалась): задачи `embed` ждут. */
  available(): boolean;
  /** Начать загрузку модели, если она доступна и ещё не загружена; загруженной — сбросить таймер выгрузки. */
  warm(): void;
  chunk(text: string): Promise<string[]>;
  embedPassages(texts: string[]): Promise<Float32Array[]>;
  /** Вперёд очереди: поиск не ждёт индексацию. */
  embedQuery(text: string): Promise<Float32Array>;
  close(): Promise<void>;
}

/** Исполнитель: загружает модель и считает. Настоящий — worker_threads, в тестах — подменный в процессе. */
export interface EmbedBackend {
  load(): Promise<void>;
  chunk(text: string, max: number): Promise<string[]>;
  passages(texts: string[]): Promise<Float32Array[]>;
  queries(texts: string[]): Promise<Float32Array[]>;
  unload(): Promise<void>;
}

type Task = { run(b: EmbedBackend): Promise<unknown>; resolve(v: unknown): void; reject(e: unknown): void };

export type QueuedServiceOptions = {
  model: string;
  dim: number;
  backend: EmbedBackend;
  /** Причина недоступности до загрузки (нет файлов, не arm64) или null. */
  precheck?: () => string | null;
  idleUnloadMs?: number;
  now?: () => number;
};

export class QueuedEmbedService implements EmbedService {
  readonly model: string;
  readonly dim: number;
  private readonly backend: EmbedBackend;
  private readonly precheck: () => string | null;
  private readonly idleUnloadMs: number;
  private readonly now: () => number;
  private readonly queue: Task[] = [];
  private busy = false;
  private loaded = false;
  private loading = false;
  /** Загрузка запущена прогревом и ещё не закончилась. */
  private warming = false;
  private loadError: { reason: string; at: number } | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  private closed = false;
  /** Сколько пачек выполнено (для тестов и замера). */
  batches = 0;

  constructor(o: QueuedServiceOptions) {
    this.model = o.model;
    this.dim = o.dim;
    this.backend = o.backend;
    this.precheck = o.precheck ?? (() => null);
    this.idleUnloadMs = o.idleUnloadMs ?? 300_000;
    this.now = o.now ?? Date.now;
  }

  private unavailableReason(): string | null {
    const pre = this.precheck();
    if (pre) return pre;
    if (this.loadError && this.now() - this.loadError.at < LOAD_RETRY_MS) return this.loadError.reason;
    return null;
  }

  status(): EmbedStatus {
    const reason = this.unavailableReason();
    if (reason) return { state: 'unavailable', reason };
    if (this.loading || this.warming) return { state: 'loading', reason: null };
    return { state: this.loaded ? 'loaded' : 'idle', reason: null };
  }

  available(): boolean {
    return this.unavailableReason() === null;
  }

  /**
   * Прогрев: если модель доступна, но не загружена — начать загрузку; загруженной — заново отсчитать простой.
   * Повторные вызовы во время загрузки ничего не добавляют в очередь.
   */
  warm(): void {
    if (this.closed || this.unavailableReason() !== null) return;
    if (this.loaded) {
      if (this.idleTimer) {
        clearTimeout(this.idleTimer);
        this.idleTimer = null;
      }
      this.scheduleUnload();
      return;
    }
    if (this.loading || this.warming) return;
    this.warming = true;
    void this.push(async () => undefined, true)
      .catch(() => undefined)
      .finally(() => {
        this.warming = false;
      });
  }

  private push<T>(run: (b: EmbedBackend) => Promise<T>, front: boolean): Promise<T> {
    if (this.closed) return Promise.reject(new EmbedUnavailableError('сервис эмбеддингов остановлен'));
    const reason = this.unavailableReason();
    if (reason) return Promise.reject(new EmbedUnavailableError(reason));
    return new Promise<T>((resolve, reject) => {
      const task: Task = { run, resolve: resolve as (v: unknown) => void, reject };
      if (front) this.queue.unshift(task);
      else this.queue.push(task);
      this.pump();
    });
  }

  private pump(): void {
    if (this.busy) return;
    const task = this.queue.shift();
    if (!task) {
      this.scheduleUnload();
      return;
    }
    this.busy = true;
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    void (async () => {
      try {
        if (!this.loaded) {
          this.loading = true;
          try {
            await this.backend.load();
            this.loaded = true;
            this.loadError = null;
          } catch (err) {
            const reason = `модель не загрузилась: ${err instanceof Error ? err.message : String(err)}`;
            this.loadError = { reason, at: this.now() };
            await this.backend.unload().catch(() => undefined);
            // Все ждущие получают ту же причину.
            const waiting = [task, ...this.queue.splice(0)];
            for (const t of waiting) t.reject(new EmbedUnavailableError(reason));
            return;
          } finally {
            this.loading = false;
          }
        }
        try {
          task.resolve(await task.run(this.backend));
        } catch (err) {
          task.reject(err);
        }
      } finally {
        this.busy = false;
        this.pump();
      }
    })();
  }

  private scheduleUnload(): void {
    if (!this.loaded || this.idleTimer || this.closed) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.busy || this.queue.length > 0) return;
      this.loaded = false;
      void this.backend.unload();
    }, this.idleUnloadMs);
    this.idleTimer.unref();
  }

  chunk(text: string): Promise<string[]> {
    return this.push((b) => b.chunk(text, MAX_TEXT_CHUNKS), false);
  }

  /** Каждая пачка по 8 — отдельная задача очереди: запрос поиска может встать между пачками. */
  async embedPassages(texts: string[]): Promise<Float32Array[]> {
    const parts: Promise<Float32Array[]>[] = [];
    for (let i = 0; i < texts.length; i += PASSAGE_BATCH) {
      const batch = texts.slice(i, i + PASSAGE_BATCH);
      parts.push(
        this.push(async (b) => {
          const out = await b.passages(batch);
          this.batches += 1;
          return out;
        }, false),
      );
    }
    return (await Promise.all(parts)).flat();
  }

  async embedQuery(text: string): Promise<Float32Array> {
    const [v] = await this.push((b) => b.queries([text]), true);
    if (!v) throw new Error('модель не вернула вектор запроса');
    return v;
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    for (const t of this.queue.splice(0)) t.reject(new EmbedUnavailableError('сервис эмбеддингов остановлен'));
    this.loaded = false;
    await this.backend.unload().catch(() => undefined);
  }
}

// ---------- worker_threads ----------

const SERVER_DIR = fileURLToPath(new URL('../../', import.meta.url));
const BUILD_DIR = path.join(SERVER_DIR, '.build');
const WORKER_SOURCE = fileURLToPath(new URL('./worker.ts', import.meta.url));

let bundle: Promise<string> | null = null;

/**
 * worker.ts собирается esbuild в `apps/server/.build/` (в .gitignore): так worker стартует одинаково
 * под `tsx src/main.ts`, `node --import tsx` и в vitest. Зависимости (transformers.js) остаются внешними.
 */
export function workerBundle(): Promise<string> {
  bundle ??= (async () => {
    const { build } = await import('esbuild');
    fs.mkdirSync(BUILD_DIR, { recursive: true });
    const out = path.join(BUILD_DIR, 'embed-worker.mjs');
    const tmp = path.join(BUILD_DIR, `embed-worker.${process.pid}.${crypto.randomBytes(4).toString('hex')}.mjs`);
    await build({ entryPoints: [WORKER_SOURCE], bundle: true, platform: 'node', format: 'esm', target: 'node22', packages: 'external', outfile: tmp, logLevel: 'silent' });
    fs.renameSync(tmp, out);
    return out;
  })();
  bundle.catch(() => {
    bundle = null;
  });
  return bundle;
}

/** Исполнитель в worker_threads: одно сообщение за раз (очередь — в QueuedEmbedService). */
export class WorkerBackend implements EmbedBackend {
  private worker: Worker | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();
  /** RSS процесса, измеренный worker после загрузки модели (для отчёта). */
  lastLoadRss: number | null = null;

  constructor(private readonly data: EmbedWorkerData) {}

  private async spawn(): Promise<Worker> {
    if (this.worker) return this.worker;
    const file = await workerBundle();
    const worker = new Worker(file, { workerData: this.data });
    worker.on('message', (reply: WorkerReply) => {
      const entry = this.pending.get(reply.id);
      if (!entry) return;
      this.pending.delete(reply.id);
      if (reply.ok) entry.resolve(reply.result);
      else entry.reject(new Error(reply.error));
    });
    const failAll = (err: Error) => {
      if (this.worker === worker) this.worker = null;
      for (const e of this.pending.values()) e.reject(err);
      this.pending.clear();
    };
    worker.on('error', failAll);
    worker.on('exit', (code) => failAll(new Error(`worker эмбеддингов завершился (код ${code})`)));
    this.worker = worker;
    return worker;
  }

  private async call<T>(msg: WorkerRequest extends infer R ? (R extends { id: number } ? Omit<R, 'id'> : never) : never): Promise<T> {
    const worker = await this.spawn();
    return new Promise<T>((resolve, reject) => {
      const id = this.nextId++;
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      worker.postMessage({ ...msg, id });
    });
  }

  async load(): Promise<void> {
    const r = await this.call<{ rss: number }>({ op: 'load' });
    this.lastLoadRss = r.rss;
  }
  chunk(text: string, max: number): Promise<string[]> {
    return this.call({ op: 'chunk', text, max });
  }
  passages(texts: string[]): Promise<Float32Array[]> {
    return this.call({ op: 'passages', texts });
  }
  queries(texts: string[]): Promise<Float32Array[]> {
    return this.call({ op: 'queries', texts });
  }
  async unload(): Promise<void> {
    const w = this.worker;
    this.worker = null;
    if (w) await w.terminate();
  }
}


/** Причина, по которой модель не запустится, или null. */
export function modelPrecheck(key: EmbeddingModelKey, modelsDir: string, arch: string = process.arch): string | null {
  if (arch !== 'arm64') return `Node под ${arch}: эмбеддингам нужен Node для arm64`;
  const spec = MODELS[key];
  const dir = path.join(modelsDir, spec.modelId);
  const suffix = spec.dtype === 'q8' ? 'quantized' : spec.dtype;
  const files = ['tokenizer.json', 'config.json', `onnx/model_${suffix}.onnx`];
  const missing = files.filter((f) => !fs.existsSync(path.join(dir, f)));
  return missing.length > 0 ? `нет файлов модели в ${dir}: ${missing.join(', ')}` : null;
}

/** Настоящий сервис: модель из папки моделей, расчёт в worker_threads. */
export function createEmbedService(config: EmbeddingsConfig, { fake }: { fake?: { dim: number } } = {}): QueuedEmbedService {
  const spec = MODELS[config.model];
  if (!spec) throw new Error(`неизвестная модель эмбеддингов ${config.model}`);
  let checked: { at: number; reason: string | null } | null = null;
  return new QueuedEmbedService({
    model: fake ? `fake-${fake.dim}` : spec.key,
    dim: fake ? fake.dim : spec.dim,
    backend: new WorkerBackend({ key: spec.key, modelsDir: config.modelsDir, fake }),
    idleUnloadMs: config.idleUnloadSec * 1000,
    // Проверка файлов — не чаще раза в 10 с: status() вызывается часто.
    precheck: () => {
      if (fake) return null;
      if (!checked || Date.now() - checked.at > 10_000) checked = { at: Date.now(), reason: modelPrecheck(spec.key, config.modelsDir) };
      return checked.reason;
    },
  });
}
