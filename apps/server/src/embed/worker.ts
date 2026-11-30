import { parentPort, workerData } from 'node:worker_threads';
import { chunkText } from './chunk';
import { loadEmbedder, type Embedder } from './embedder';
import { fakeChunks, fakeVector } from './fake';
import type { EmbeddingModelKey } from './models';

/**
 * Рабочий поток эмбеддингов: держит модель и считает по сообщениям главного потока, по одному сообщению за раз.
 * Режим `fake` (тесты) — подменный эмбеддер без модели.
 */

export type EmbedWorkerData = { key: EmbeddingModelKey; modelsDir: string; fake?: { dim: number } };

export type WorkerRequest =
  | { id: number; op: 'load' }
  | { id: number; op: 'chunk'; text: string; max: number }
  | { id: number; op: 'passages' | 'queries'; texts: string[] };

export type WorkerReply = { id: number; ok: true; result: unknown } | { id: number; ok: false; error: string };

const data = workerData as EmbedWorkerData;
let embedder: Embedder | null = null;

async function load(): Promise<void> {
  if (data.fake || embedder) return;
  embedder = await loadEmbedder(data.key, { modelsDir: data.modelsDir, batchSize: 8 });
}

async function handle(msg: WorkerRequest): Promise<unknown> {
  switch (msg.op) {
    case 'load':
      await load();
      return { rss: process.memoryUsage().rss };
    case 'chunk': {
      await load();
      if (data.fake) return fakeChunks(msg.text).slice(0, msg.max);
      return chunkText(msg.text, embedder!.chunkTokenizer)
        .slice(0, msg.max)
        .map((c) => c.text);
    }
    case 'passages':
    case 'queries': {
      await load();
      if (data.fake) return msg.texts.map((t) => fakeVector(t, data.fake!.dim));
      return msg.op === 'passages' ? embedder!.embedPassages(msg.texts) : embedder!.embedQueries(msg.texts);
    }
  }
}

parentPort?.on('message', (msg: WorkerRequest) => {
  handle(msg).then(
    (result) => {
      const transfer = Array.isArray(result) && result[0] instanceof Float32Array ? (result as Float32Array[]).map((v) => v.buffer as ArrayBuffer) : [];
      parentPort?.postMessage({ id: msg.id, ok: true, result } satisfies WorkerReply, transfer);
    },
    (err: unknown) => parentPort?.postMessage({ id: msg.id, ok: false, error: err instanceof Error ? err.message : String(err) } satisfies WorkerReply),
  );
});
