import { Worker } from 'node:worker_threads';
import { chunkText } from '../../src/embed/chunk';
import { loadEmbedder, type Embedder } from '../../src/embed/embedder';
import type { EmbeddingModelKey } from '../../src/embed/models';

/** Сервис эмбеддингов для замера: тот же интерфейс в главном потоке и в worker_threads. */

export type ServiceOptions = { modelsDir: string; threads?: number; batchSize?: number };

export type ChunkResult = { texts: string[]; tokens: number };

export interface EmbedService {
  load(): Promise<void>;
  chunk(text: string): Promise<ChunkResult>;
  embedPassages(texts: string[]): Promise<Float32Array[]>;
  embedQueries(texts: string[]): Promise<Float32Array[]>;
  close(): Promise<void>;
}

export function inProcessService(key: EmbeddingModelKey, options: ServiceOptions): EmbedService {
  let embedder: Embedder | null = null;
  const need = (): Embedder => {
    if (!embedder) throw new Error('service is not loaded');
    return embedder;
  };
  return {
    async load() {
      embedder = await loadEmbedder(key, options);
    },
    async chunk(text) {
      const chunks = chunkText(text, need().chunkTokenizer);
      return { texts: chunks.map((c) => c.text), tokens: chunks.reduce((sum, c) => sum + (c.tokenEnd - c.tokenStart), 0) };
    },
    embedPassages: (texts) => need().embedPassages(texts),
    embedQueries: (texts) => need().embedQueries(texts),
    async close() {
      await embedder?.dispose();
      embedder = null;
    },
  };
}

type Reply = { id: number; ok: true; result: unknown } | { id: number; ok: false; error: string };

export type WorkerData = { key: EmbeddingModelKey; options: ServiceOptions };

export function workerService(key: EmbeddingModelKey, options: ServiceOptions, workerFile: string): EmbedService {
  const worker = new Worker(workerFile, { workerData: { key, options } satisfies WorkerData });
  let nextId = 1;
  const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  worker.on('message', (reply: Reply) => {
    const entry = pending.get(reply.id);
    if (!entry) return;
    pending.delete(reply.id);
    if (reply.ok) entry.resolve(reply.result);
    else entry.reject(new Error(reply.error));
  });
  worker.on('error', (err) => {
    for (const entry of pending.values()) entry.reject(err);
    pending.clear();
  });
  const call = <T>(op: string, payload?: unknown): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      worker.postMessage({ id, op, payload });
    });
  return {
    load: () => call<void>('load'),
    chunk: (text) => call<ChunkResult>('chunk', text),
    embedPassages: (texts) => call<Float32Array[]>('embedPassages', texts),
    embedQueries: (texts) => call<Float32Array[]>('embedQueries', texts),
    async close() {
      await call<void>('close').catch(() => undefined);
      await worker.terminate();
    },
  };
}
