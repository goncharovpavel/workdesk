import { describe, expect, it } from 'vitest';
import type { BadgeState } from '../src/background/badge';
import type { CaptureDeps, TabInfo } from '../src/background/capture';
import type { SendOutcome } from '../src/background/queue';
import { replaceHeld, saveMeta, saveTab, type SaveEnv } from '../src/background/save';
import type { QueueOp } from '../src/background/store';
import type { PageSnapshot } from '../src/page/index';
import { harness, ok, uuid, type Harness } from './queue-helpers';

const TAB: TabInfo = { id: 7, windowId: 3, url: 'https://example.com/a', title: 'Вкладка' };

const snap = (overrides: Partial<PageSnapshot> = {}): PageSnapshot => ({
  href: TAB.url!,
  title: 'Документ',
  card: { title: 'Заголовок' },
  text: 'Текст страницы. '.repeat(20),
  blocks: null,
  textSource: 'readability',
  extractor: null,
  textTruncated: false,
  discussion: { savedComments: 12, totalComments: 40 },
  error: null,
  ...overrides,
});

function captureDeps(calls: string[], overrides: Partial<CaptureDeps> = {}): CaptureDeps {
  return {
    captureVisible: async () => {
      calls.push('screenshot');
      return 'data:image/jpeg;base64,AAAA';
    },
    activeTabId: async () => 7,
    makeThumbnail: async () => '/9j/AAAA',
    injectPage: async () => {
      calls.push('inject');
      return snap();
    },
    tabState: async () => ({ url: TAB.url, status: 'complete' }),
    now: () => new Date('2026-11-20T10:00:00Z'),
    ...overrides,
  };
}

type Env = SaveEnv & { calls: string[]; badges: BadgeState[]; h: Harness };

function env(respond: (op: QueueOp) => SendOutcome | Promise<SendOutcome> = () => ok(), overrides: Partial<SaveEnv> = {}): Env {
  const calls: string[] = [];
  const badges: BadgeState[] = [];
  const h = harness(respond);
  return {
    calls,
    badges,
    h,
    settings: async () => ({ serverUrl: 'http://127.0.0.1:4791', token: 't' }),
    hasServerAccess: async () => true,
    openOptions: async () => void calls.push('options'),
    badge: async (_tabId, state) => {
      calls.push(`badge:${state.kind}${state.kind === 'error' ? `:${state.reason}` : ''}`);
      badges.push(state);
    },
    captureDeps: () => captureDeps(calls),
    queue: h.queue,
    randomId: uuid,
    ...overrides,
  };
}

const badgeCalls = (e: Env): string[] => e.calls.filter((c) => c.startsWith('badge'));

describe('saveTab', () => {
  it('без токена: жест открывает настройки, окошко получает setup; захвата нет', async () => {
    const e = env(undefined, { settings: async () => ({ serverUrl: 'http://127.0.0.1:4791', token: '' }) });
    expect(await saveTab(TAB, e, { popup: false })).toMatchObject({ outcome: 'setup' });
    expect(e.calls).toEqual(['options']);
    const p = env(undefined, { hasServerAccess: async () => false });
    expect(await saveTab(TAB, p, { popup: true, captureId: uuid() })).toMatchObject({ outcome: 'setup', recordId: null });
    expect(p.calls).toEqual([]);
  });

  it('saved: значок … затем ✓, очередь пуста, ответ с полями', async () => {
    const e = env(() => ok('saved', { recordId: 'rec1' }));
    const id = uuid();
    const r = await saveTab(TAB, e, { popup: true, captureId: id });
    expect(r).toMatchObject({ outcome: 'saved', captureId: id, recordId: 'rec1', serverUrl: 'http://127.0.0.1:4791', why: null, readLater: false });
    expect(badgeCalls(e)).toEqual(['badge:saving', 'badge:saved']);
    expect(e.calls.indexOf('screenshot')).toBeLessThan(e.calls.indexOf('inject'));
    expect(e.h.sent[0]!.payload).toMatchObject({ captureId: id, url: TAB.url });
    expect(await e.h.store.allOps()).toEqual([]);
  });

  it('exists: снимок отложен в held, итог с stored и «сейчас на странице»', async () => {
    const stored = { createdAt: '2026-11-01T10:00:00.000Z', capturedAt: '2026-11-01T10:00:00.000Z', updatedAt: '2026-11-01T10:00:00.000Z', textChars: 10, cardOnly: false, discussion: { savedComments: 3, totalComments: 40 } };
    const e = env(() => ok('exists', { why: 'было', readLater: true, stored }));
    const id = uuid();
    const r = await saveTab(TAB, e, { popup: true, captureId: id });
    expect(r).toMatchObject({ outcome: 'exists', why: 'было', readLater: true, stored, current: { savedComments: 12, totalComments: 40 } });
    expect(badgeCalls(e)).toEqual(['badge:saving', 'badge:exists']);
    expect(await e.h.store.getHeld(id)).toMatchObject({ tabId: 7, payload: { captureId: id } });
  });

  it('сервер недоступен → queued, значок «в очереди», операция ждёт', async () => {
    const e = env(() => ({ kind: 'retryable', error: 'сервер недоступен' }));
    const r = await saveTab(TAB, e, { popup: true, captureId: uuid() });
    expect(r.outcome).toBe('queued');
    expect(badgeCalls(e)).toEqual(['badge:saving', 'badge:queued']);
    expect(await e.h.store.allOps()).toHaveLength(1);
  });

  it('401 → ошибка «неверный токен: ждёт в очереди», операция остаётся', async () => {
    const e = env(() => ({ kind: 'bad_token' }));
    const r = await saveTab(TAB, e, { popup: true, captureId: uuid() });
    expect(r).toMatchObject({ outcome: 'error', reason: 'bad_token_queued' });
    expect(await e.h.store.allOps()).toHaveLength(1);
  });

  it.each([
    [413, 'too_large'],
    [400, 'failed'],
  ] as const)('%i → ошибка %s, операция удалена', async (status, reason) => {
    const e = env(() => ({ kind: 'drop', error: `ответ ${status}`, status }));
    expect(await saveTab(TAB, e, { popup: true, captureId: uuid() })).toMatchObject({ outcome: 'error', reason });
    expect(await e.h.store.allOps()).toEqual([]);
  });

  it('служебный адрес → ошибка без снимка; поля этого нажатия выброшены', async () => {
    const e = env();
    const id = uuid();
    const saving = saveTab({ ...TAB, url: 'about:addons' }, e, { popup: true, captureId: id });
    await saveMeta({ type: 'meta', captureId: id, why: 'x' }, e);
    expect(await saving).toMatchObject({ outcome: 'error', reason: 'restricted' });
    expect(e.calls).not.toContain('screenshot');
    expect(badgeCalls(e)).toEqual(['badge:saving', 'badge:error:restricted']);
    expect(await e.h.store.allOps()).toEqual([]);
  });

  it('страница сменилась → ошибка page_changed', async () => {
    const e = env(undefined, { captureDeps: () => captureDeps([], { injectPage: async () => snap({ href: 'https://example.com/b' }) }) });
    expect(await saveTab(TAB, e, { popup: false })).toMatchObject({ outcome: 'error', reason: 'page_changed' });
  });

  it('смена вкладки → без миниатюры, пометка на значке', async () => {
    const e = env(undefined, { captureDeps: () => captureDeps([], { activeTabId: async () => 99 }) });
    const r = await saveTab(TAB, e, { popup: false });
    expect(r).toMatchObject({ outcome: 'saved', thumbNote: 'tab_switched' });
    expect(e.badges.at(-1)).toEqual({ kind: 'saved', note: 'без миниатюры: вкладка сменилась' });
    expect(e.h.sent[0]!.payload).toMatchObject({ thumb: null });
  });

  it('очередь переполнена → ошибка', async () => {
    const e = env();
    e.h.queue.add = async () => {
      const { QueueFullError } = await import('../src/background/queue');
      throw new QueueFullError();
    };
    expect(await saveTab(TAB, e, { popup: true, captureId: uuid() })).toMatchObject({ outcome: 'error', reason: 'queue_full' });
  });

  it('поля, введённые во время «Сохраняю…», уходят после закладки', async () => {
    let release!: () => void;
    const e = env((op) => (op.kind === 'capture' ? new Promise((r) => (release = () => r(ok()))) : ok()));
    const id = uuid();
    const saving = saveTab(TAB, e, { popup: true, captureId: id });
    await saveMeta({ type: 'meta', captureId: id, why: '  зачем  ' }, e);
    await new Promise((r) => setTimeout(r, 20));
    expect(e.h.sent.map((o) => o.kind)).toEqual(['capture']);
    release();
    await saving;
    await e.h.queue.flush();
    expect(e.h.sent.map((o) => o.kind)).toEqual(['capture', 'meta']);
    expect(e.h.sent[1]!.payload).toEqual({ captureId: id, why: 'зачем' });
  });
});

describe('replaceHeld', () => {
  it('«Обновить»: тот же снимок с новым captureId → updated, held удалён, значок ✓', async () => {
    const e = env(() => ok('exists', { stored: { createdAt: 'x', capturedAt: null, updatedAt: 'x', textChars: 1, cardOnly: false, discussion: null } }));
    const id = uuid();
    await saveTab(TAB, e, { popup: true, captureId: id });
    e.h.respond = () => ok('updated', { why: 'было' });
    const r = await replaceHeld(id, e);
    expect(r).toMatchObject({ outcome: 'updated', captureId: id, why: 'было' });
    const replace = e.h.sent.at(-1)!;
    expect(replace.kind).toBe('replace');
    expect(replace.payload).toMatchObject({ url: TAB.url });
    expect(replace.captureId).not.toBe(id);
    expect(e.badges.at(-1)).toEqual({ kind: 'updated' });
    expect(await e.h.store.getHeld(id)).toBeUndefined();
  });

  it('снимка нет (прошло 15 минут) → ошибка held_expired', async () => {
    expect(await replaceHeld(uuid(), env())).toMatchObject({ outcome: 'error', reason: 'held_expired' });
  });

  it('сервер недоступен → replace ждёт в очереди', async () => {
    const e = env(() => ok('exists'));
    const id = uuid();
    await saveTab(TAB, e, { popup: true, captureId: id });
    e.h.respond = () => ({ kind: 'retryable', error: 'нет' });
    expect(await replaceHeld(id, e)).toMatchObject({ outcome: 'queued' });
    expect((await e.h.store.allOps()).map((o) => o.kind)).toEqual(['replace']);
  });
});

describe('saveMeta', () => {
  it('«зачем» обрезается и ограничивается 1000 символами; без полей — ничего', async () => {
    const e = env(() => ({ kind: 'retryable', error: 'нет' }));
    const id = uuid();
    await saveMeta({ type: 'meta', captureId: id }, e);
    expect(await e.h.store.allOps()).toEqual([]);
    await saveMeta({ type: 'meta', captureId: id, why: ` ${'я'.repeat(1200)} ` }, e);
    const [op] = await e.h.store.allOps();
    expect((op!.payload as { why: string }).why).toHaveLength(1000);
    await saveMeta({ type: 'meta', captureId: id, why: '   ' }, e);
    expect((await e.h.store.allOps()).at(-1)!.payload).toEqual({ captureId: id, why: null });
  });
});

describe('saveMeta после ревью', () => {
  it('ввод без паузы, окошко закрыто до таймера: у операции meta полное значение', async () => {
    const e = env();
    const id = uuid();
    // Окошко шлёт каждое изменение сразу; таймера в окошке нет, закрытие ничего не теряет.
    for (const why of ['д', 'дл', 'для', 'для доклада']) await saveMeta({ type: 'meta', captureId: id, why }, e);
    const metas = (await e.h.store.allOps()).filter((o) => o.kind === 'meta');
    expect(metas).toHaveLength(1);
    expect(metas[0]!.payload).toMatchObject({ why: 'для доклада' });
    expect(e.h.sent).toEqual([]);
  });
});
