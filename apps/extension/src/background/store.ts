import type { CapturePayload, MetaPayload, SelectionPayload } from '@workdesk/shared';

/**
 * IndexedDB фона, база `workdesk`: всё, что должно пережить выгрузку фона.
 * - `ops` — операции очереди (сохранение, обновление, поля окошка, выделение);
 * - `held` — снимки после «Уже в памяти»: ждут решения «Обновить» не дольше 15 минут.
 */
export const DB_NAME = 'workdesk';
const DB_VERSION = 1;

export type OpKind = 'capture' | 'replace' | 'meta' | 'selection';

export type MetaFields = Omit<MetaPayload, 'captureId'>;

export type QueueOp =
  | (OpBase & { kind: 'capture' | 'replace'; payload: CapturePayload })
  | (OpBase & { kind: 'meta'; payload: MetaPayload })
  /** «Запомнить выделенное»: каждое выделение — отдельная заметка. */
  | (OpBase & { kind: 'selection'; payload: SelectionPayload });

type OpBase = {
  opId: string;
  /** Для capture, replace и selection — captureId тела; для meta — captureId нажатия, к которому относятся поля. */
  captureId: string;
  /** мс; порядок отправки. */
  createdAt: number;
  attempts: number;
  lastError: string | null;
  /** Размер тела, байт: для лимита очереди. */
  bytes: number;
};

export type HeldSnapshot = { captureId: string; tabId: number | null; payload: CapturePayload; heldAt: number };

export type QueueStore = {
  /** Все операции по порядку `createdAt`. */
  allOps(): Promise<QueueOp[]>;
  getOp(opId: string): Promise<QueueOp | undefined>;
  putOp(op: QueueOp): Promise<void>;
  deleteOp(opId: string): Promise<void>;
  putHeld(held: HeldSnapshot): Promise<void>;
  getHeld(captureId: string): Promise<HeldSnapshot | undefined>;
  deleteHeld(captureId: string): Promise<void>;
  /** Удаляет снимки, отложенные раньше `before` (мс). Возвращает их число. */
  pruneHeld(before: number): Promise<number>;
};

const promised = <T>(req: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB: ошибка запроса'));
  });

function openDb(factory: IDBFactory, name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = factory.open(name, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('ops')) db.createObjectStore('ops', { keyPath: 'opId' }).createIndex('createdAt', 'createdAt');
      if (!db.objectStoreNames.contains('held')) db.createObjectStore('held', { keyPath: 'captureId' }).createIndex('heldAt', 'heldAt');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB: база не открылась'));
    req.onblocked = () => reject(new Error('IndexedDB: открытие заблокировано'));
  });
}

/** Обёртка над IndexedDB: одна транзакция на вызов; запись считается сделанной после `complete`. */
export function openStore(factory: IDBFactory = indexedDB, name: string = DB_NAME): QueueStore {
  let dbPromise: Promise<IDBDatabase> | null = null;
  const db = (): Promise<IDBDatabase> => {
    dbPromise ??= openDb(factory, name).then((d) => {
      // Закрыта извне (обновление версии, очистка данных): следующий вызов откроет заново.
      d.onclose = () => {
        dbPromise = null;
      };
      return d;
    });
    return dbPromise.catch((err: unknown) => {
      dbPromise = null;
      throw err;
    });
  };

  async function run<T>(storeName: 'ops' | 'held', mode: IDBTransactionMode, body: (store: IDBObjectStore) => IDBRequest<T> | Promise<T>): Promise<T> {
    const tx = (await db()).transaction(storeName, mode);
    const done = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB: транзакция не прошла'));
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB: транзакция прервана'));
    });
    const out = body(tx.objectStore(storeName));
    const value = out instanceof Promise ? await out : await promised(out);
    await done;
    return value;
  }

  return {
    allOps: async () => {
      const ops = await run('ops', 'readonly', (s) => s.index('createdAt').getAll() as IDBRequest<QueueOp[]>);
      return ops.sort((a, b) => a.createdAt - b.createdAt || (a.opId < b.opId ? -1 : 1));
    },
    getOp: (opId) => run('ops', 'readonly', (s) => s.get(opId) as IDBRequest<QueueOp | undefined>),
    putOp: async (op) => void (await run('ops', 'readwrite', (s) => s.put(op))),
    deleteOp: async (opId) => void (await run('ops', 'readwrite', (s) => s.delete(opId))),
    putHeld: async (held) => void (await run('held', 'readwrite', (s) => s.put(held))),
    getHeld: (captureId) => run('held', 'readonly', (s) => s.get(captureId) as IDBRequest<HeldSnapshot | undefined>),
    deleteHeld: async (captureId) => void (await run('held', 'readwrite', (s) => s.delete(captureId))),
    pruneHeld: (before) =>
      run('held', 'readwrite', (s) => {
        return new Promise<number>((resolve, reject) => {
          let removed = 0;
          const req = s.index('heldAt').openCursor(IDBKeyRange.upperBound(before, true));
          req.onsuccess = () => {
            const cursor = req.result;
            if (!cursor) return resolve(removed);
            cursor.delete();
            removed += 1;
            cursor.continue();
          };
          req.onerror = () => reject(req.error ?? new Error('IndexedDB: курсор'));
        });
      }),
  };
}
