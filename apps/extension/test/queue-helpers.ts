import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import type { CapturePayload, CaptureResponse } from '@workdesk/shared';
import { Queue, type QueueDeps, type SendOutcome } from '../src/background/queue';
import { openStore, type QueueOp, type QueueStore } from '../src/background/store';

let n = 0;
export const uuid = (): string => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;

export function payload(overrides: Partial<CapturePayload> = {}): CapturePayload {
  return {
    captureId: uuid(),
    capturedAt: '2026-11-20T10:00:00.000Z',
    url: 'https://example.com/a',
    tabTitle: 'T',
    card: { title: null, description: null, siteName: null, pageType: null, publishedAt: null, imageUrl: null },
    text: 'текст',
    blocks: null,
    textSource: 'visible',
    extractor: null,
    textTruncated: false,
    discussion: null,
    thumb: null,
    ...overrides,
  };
}

export const ok = (status: CaptureResponse['status'] = 'saved', extra: Partial<CaptureResponse> = {}): SendOutcome => ({
  kind: 'ok',
  response: { status, recordId: 'r1', why: null, readLater: false, ...extra },
});

export type Harness = {
  queue: Queue;
  store: QueueStore;
  sent: QueueOp[];
  alarm: { set: number; clear: number; on: boolean };
  counts: number[];
  clock: { now: number };
  /** Отложенные вызовы (`flushSoon`): запускаются тестом вручную. */
  timers: (() => void)[];
  /** Ответы отправителю: по очереди; функция — по операции. */
  respond: (op: QueueOp) => Promise<SendOutcome> | SendOutcome;
};

/** Очередь на свежей fake-indexeddb, с подменёнными отправкой, временем и alarm. */
export function harness(respond: Harness['respond'] = () => ok()): Harness {
  const store = openStore(new IDBFactory());
  const h = { store, sent: [] as QueueOp[], alarm: { set: 0, clear: 0, on: false }, counts: [] as number[], clock: { now: 1_000_000 }, timers: [] as (() => void)[], respond } as Harness;
  const deps: QueueDeps = {
    store,
    send: async (op) => {
      h.sent.push(op);
      return h.respond(op);
    },
    now: () => h.clock.now,
    randomId: uuid,
    alarm: {
      set: async () => {
        h.alarm.set += 1;
        h.alarm.on = true;
      },
      clear: async () => {
        h.alarm.clear += 1;
        h.alarm.on = false;
      },
    },
    onCount: (c) => void h.counts.push(c),
    setTimer: (fn) => h.timers.push(fn) - 1,
    clearTimer: (i) => {
      h.timers[i as number] = () => undefined;
    },
  };
  h.queue = new Queue(deps);
  return h;
}
