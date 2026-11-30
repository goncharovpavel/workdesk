import { parentPort, workerData } from 'node:worker_threads';
import { inProcessService, type WorkerData } from './lib/embed-service';

/** Рабочий поток замера: держит модель и считает эмбеддинги по сообщениям из главного потока. */
const { key, options } = workerData as WorkerData;
const service = inProcessService(key, options);

parentPort?.on('message', async (message: { id: number; op: string; payload?: unknown }) => {
  const { id, op, payload } = message;
  try {
    switch (op) {
      case 'load':
        await service.load();
        parentPort?.postMessage({ id, ok: true, result: undefined });
        break;
      case 'chunk':
        parentPort?.postMessage({ id, ok: true, result: await service.chunk(payload as string) });
        break;
      case 'embedPassages':
      case 'embedQueries': {
        const vectors = await (op === 'embedPassages' ? service.embedPassages : service.embedQueries)(payload as string[]);
        parentPort?.postMessage({ id, ok: true, result: vectors }, vectors.map((v) => v.buffer as ArrayBuffer));
        break;
      }
      case 'close':
        await service.close();
        parentPort?.postMessage({ id, ok: true, result: undefined });
        break;
      default:
        throw new Error(`неизвестная операция ${op}`);
    }
  } catch (err) {
    parentPort?.postMessage({ id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
});
