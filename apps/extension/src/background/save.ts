import { LIMITS, clampChars, normalizeWhy, type CaptureResponse } from '@workdesk/shared';
import type { BadgeState, ErrorReason } from './badge';
import { CaptureError, thumbNoteText, captureTab, type CaptureDeps, type TabInfo } from './capture';
import type { MetaMessage, SaveResult } from './messages';
import { QueueFullError, type OpResult, type Queue } from './queue';
import type { Settings } from './settings';
import type { MetaFields } from './store';

/** Жест или окошко → захват → очередь → итог и значок. */

export type SaveEnv = {
  settings(): Promise<Settings>;
  /** Есть ли доступ к localhost и 127.0.0.1 (в MV3 его могут не выдать при установке). */
  hasServerAccess(): Promise<boolean>;
  openOptions(): Promise<void>;
  badge(tabId: number, state: BadgeState): Promise<void>;
  captureDeps(): CaptureDeps;
  queue: Queue;
  randomId(): string;
  log?(message: string): void;
};

export type SaveOptions = {
  /** Из окошка: настройки сами не открываются, окошко покажет «Настройте Workdesk». */
  popup: boolean;
  /** captureId от окошка; иначе новый. */
  captureId?: string;
};

const reasonOf = (err: unknown): ErrorReason => (err instanceof CaptureError ? err.reason : err instanceof QueueFullError ? 'queue_full' : 'failed');

type Delivered = { response: CaptureResponse } | { error: ErrorReason } | { queued: true };

/** Итог отправки из очереди → ответ сервера, «в очереди» или причина ошибки. */
function delivered(result: OpResult): Delivered {
  switch (result.kind) {
    case 'delivered':
      return { response: result.response as CaptureResponse };
    case 'queued':
    case 'busy':
      return { queued: true };
    case 'bad_token':
      return { error: 'bad_token_queued' };
    case 'dropped':
      return { error: result.status === 413 || result.error === 'too_large' ? 'too_large' : 'failed' };
  }
}

/**
 * Захват вкладки. Без токена или доступа к localhost захват не начинается: жест открывает настройки,
 * окошко получает `setup`. Снимок сначала записывается в очередь и только потом отправляется.
 */
export async function saveTab(tab: TabInfo, env: SaveEnv, options: SaveOptions): Promise<SaveResult> {
  const captureId = options.captureId ?? env.randomId();
  // Синхронно, до первого await: поля окошка с этим captureId ждут захват.
  env.queue.beginCapture(captureId);
  const base = { captureId, recordId: null, serverUrl: null } satisfies Partial<SaveResult>;
  const settings = await env.settings();
  if (!settings.token || !(await env.hasServerAccess())) {
    await env.queue.abandonCapture(captureId);
    if (!options.popup) await env.openOptions();
    return { ...base, outcome: 'setup' };
  }
  const withServer = { ...base, serverUrl: settings.serverUrl };
  // Значок не должен задерживать скриншот: статус «…» ставится без ожидания.
  const saving = env.badge(tab.id, { kind: 'saving' }).catch(() => undefined);
  const fail = async (reason: ErrorReason): Promise<SaveResult> => {
    await saving;
    env.log?.(`not saved: ${reason}`);
    await env.badge(tab.id, { kind: 'error', reason }).catch(() => undefined);
    return { ...withServer, outcome: 'error', reason };
  };

  let snap;
  let op;
  try {
    snap = await captureTab(tab, captureId, env.captureDeps());
    op = await env.queue.add('capture', snap.payload, { reserve: true });
  } catch (err) {
    await env.queue.abandonCapture(captureId);
    return fail(reasonOf(err));
  }
  const note = thumbNoteText(snap.thumbNote);
  const current = snap.payload.discussion;
  const result = delivered(await env.queue.deliverNow(op));
  await saving;
  if ('error' in result) {
    if (result.error !== 'bad_token_queued') await env.queue.abandonCapture(captureId);
    return fail(result.error);
  }
  if ('queued' in result) {
    await env.badge(tab.id, { kind: 'queued', note }).catch(() => undefined);
    return { ...withServer, outcome: 'queued', current, thumbNote: snap.thumbNote };
  }
  const r = result.response;
  // «Уже в памяти»: снимок ждёт решения «Обновить» (из очереди — нет: окошка уже не видно).
  if (r.status === 'exists') await env.queue.hold(captureId, tab.id, snap.payload).catch(() => undefined);
  await env.badge(tab.id, { kind: r.status === 'exists' ? 'exists' : 'saved', note }).catch(() => undefined);
  return {
    ...withServer,
    outcome: r.status === 'exists' ? 'exists' : 'saved',
    recordId: r.recordId,
    why: r.why,
    readLater: r.readLater,
    stored: r.stored,
    current,
    thumbNote: snap.thumbNote,
  };
}

/** «Обновить закладку»: отложенный снимок с новым captureId → `/api/capture/replace` через очередь. */
export async function replaceHeld(captureId: string, env: SaveEnv): Promise<SaveResult> {
  const settings = await env.settings();
  const base: SaveResult = { outcome: 'error', captureId, recordId: null, serverUrl: settings.serverUrl };
  const held = await env.queue.takeHeld(captureId);
  if (!held) return { ...base, reason: 'held_expired' };
  if (!settings.token || !(await env.hasServerAccess())) return { ...base, outcome: 'setup' };
  const badge = (state: BadgeState): Promise<void> => (held.tabId === null ? Promise.resolve() : env.badge(held.tabId, state).catch(() => undefined));
  let op;
  try {
    op = await env.queue.add('replace', { ...held.payload, captureId: env.randomId() }, { reserve: true });
  } catch (err) {
    await badge({ kind: 'error', reason: reasonOf(err) });
    return { ...base, reason: reasonOf(err) };
  }
  // Снимок теперь в очереди: из held он больше не нужен.
  await env.queue.dropHeld(captureId).catch(() => undefined);
  void badge({ kind: 'saving' });
  const result = delivered(await env.queue.deliverNow(op));
  if ('error' in result) {
    await badge({ kind: 'error', reason: result.error });
    return { ...base, reason: result.error };
  }
  if ('queued' in result) {
    await badge({ kind: 'queued' });
    return { ...base, outcome: 'queued' };
  }
  const r = result.response;
  await badge({ kind: r.status === 'saved' ? 'saved' : 'updated' });
  return { ...base, outcome: r.status === 'saved' ? 'saved' : 'updated', recordId: r.recordId, why: r.why, readLater: r.readLater, current: held.payload.discussion };
}

/** Поля окошка → операция meta (слияние) → отправка, как только дойдёт закладка. */
export async function saveMeta(msg: MetaMessage, env: Pick<SaveEnv, 'queue'>): Promise<void> {
  const fields: MetaFields = {};
  if (msg.why !== undefined) {
    const why = normalizeWhy(msg.why);
    fields.why = why === null ? null : clampChars(why, LIMITS.why);
  }
  if (msg.readLater !== undefined) fields.readLater = msg.readLater;
  if (Object.keys(fields).length === 0) return;
  await env.queue.addMeta(msg.captureId, fields);
  // Окошко шлёт поле на каждое изменение: на сервер — после паузы в наборе.
  env.queue.flushSoon();
}
