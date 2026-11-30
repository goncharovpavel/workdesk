import { describe, expect, it } from 'vitest';
import { LIMITS, utf8Length, type SelectionPayload } from '@workdesk/shared';
import type { BadgeState } from '../src/background/badge';
import type { SendOutcome } from '../src/background/queue';
import type { SaveEnv } from '../src/background/save';
import { SELECTION_TEXT_MAX, normalizeSelection, readSelection, rememberSelection, selectionText, type SelectionClick, type SelectionDeps } from '../src/background/selection';
import type { QueueOp } from '../src/background/store';
import { htmlDoc } from './helpers';
import { harness, ok, uuid, type Harness } from './queue-helpers';

const PAGE = `<!doctype html><html><body>
  <p id="a">Первый абзац для выделения.</p>
  <p id="b">Второй абзац.</p>
  <textarea id="t">начало ВЫДЕЛЕННОЕ конец</textarea>
  <input id="i" type="text" value="поле ввода">
</body></html>`;

describe('readSelection', () => {
  it('кадр: текст getSelection()', () => {
    const doc = htmlDoc(PAGE);
    doc.defaultView!.getSelection()!.selectAllChildren(doc.getElementById('a')!);
    expect(readSelection(doc)).toBe('Первый абзац для выделения.');
  });

  it('поле ввода: selectionStart/selectionEnd активного элемента', () => {
    const doc = htmlDoc(PAGE);
    const ta = doc.getElementById('t') as HTMLTextAreaElement;
    ta.focus();
    ta.setSelectionRange(7, 17);
    expect(readSelection(doc)).toBe('ВЫДЕЛЕННОЕ');
    const input = doc.getElementById('i') as HTMLInputElement;
    input.focus();
    input.setSelectionRange(0, 4);
    expect(readSelection(doc)).toBe('поле');
  });

  it('поле в фокусе без выделения → выделение документа', () => {
    const doc = htmlDoc(PAGE);
    (doc.getElementById('i') as HTMLInputElement).focus();
    doc.defaultView!.getSelection()!.selectAllChildren(doc.getElementById('b')!);
    expect(doc.activeElement?.id).toBe('i');
    expect(readSelection(doc)).toBe('Второй абзац.');
  });

  it('самодостаточна: исходник без импортов и внешних имён (внедряется как func)', () => {
    const src = readSelection.toString();
    expect(src).not.toMatch(/import|require|__vite|_shared/);
  });
});

describe('normalizeSelection', () => {
  it('\\r\\n → \\n, края, не больше одной пустой строки подряд', () => {
    expect(normalizeSelection('  \r\nПервый\r\n\r\n\r\n  \r\nВторой  \n\n\n\nТретий \t\n ')).toEqual({ text: 'Первый\n\nВторой\n\nТретий', truncated: false });
  });

  it('обрезка по лимиту с флагом', () => {
    const big = 'я'.repeat(LIMITS.noteBytes);
    const r = normalizeSelection(big);
    expect(r.truncated).toBe(true);
    expect(utf8Length(r.text)).toBeLessThanOrEqual(LIMITS.noteBytes);
    expect(normalizeSelection('коротко', 100)).toEqual({ text: 'коротко', truncated: false });
  });
});

describe('selectionText: кадр или запасной путь', () => {
  const click: SelectionClick = { tabId: 7, frameId: 3, selectionText: 'из меню', tabUrl: 'https://example.com/a', tabTitle: 'T' };

  it('кадр: внедрение в frameId выделения', async () => {
    const seen: [number, number][] = [];
    const r = await selectionText(click, { injectSelection: async (t, f) => (seen.push([t, f]), 'из кадра'), now: () => new Date() });
    expect(r).toEqual({ raw: 'из кадра', source: 'frame' });
    expect(seen).toEqual([[7, 3]]);
  });

  it('внедрение не удалось или пусто → info.selectionText', async () => {
    expect(await selectionText(click, { injectSelection: async () => null, now: () => new Date() })).toEqual({ raw: 'из меню', source: 'selectionText' });
    expect(await selectionText(click, { injectSelection: async () => Promise.reject(new Error('Missing host permission')), now: () => new Date() })).toEqual({ raw: 'из меню', source: 'selectionText' });
    expect(await selectionText(click, { injectSelection: async () => '  ', now: () => new Date() })).toEqual({ raw: 'из меню', source: 'selectionText' });
    expect(await selectionText({ ...click, selectionText: undefined }, { injectSelection: async () => null, now: () => new Date() })).toEqual({ raw: '', source: 'none' });
  });
});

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
    captureDeps: () => {
      throw new Error('выделению скриншот не нужен');
    },
    queue: h.queue,
    randomId: uuid,
    ...overrides,
  };
}

const CLICK: SelectionClick = { tabId: 7, frameId: 0, selectionText: 'запас', tabUrl: 'https://example.com/a?utm_source=x', tabTitle: 'Вкладка' };
const deps = (text: string | null = 'Выделенный\r\n\r\n\r\nтекст'): SelectionDeps => ({ injectSelection: async () => text, now: () => new Date('2026-11-20T10:00:00Z') });

describe('rememberSelection', () => {
  it('saved: операция selection записана до отправки, значок ✓ «Выделенное сохранено заметкой»', async () => {
    let storedAtSend: QueueOp[] = [];
    const e = env(async (op) => {
      storedAtSend = await e.h.store.allOps();
      expect(op.kind).toBe('selection');
      return ok('saved', { recordId: 'note1' });
    });
    const r = await rememberSelection(CLICK, e, deps());
    expect(r).toEqual({ outcome: 'saved', recordId: 'note1', source: 'frame' });
    expect(storedAtSend).toHaveLength(1);
    expect(storedAtSend[0]!.kind).toBe('selection');
    const p = e.h.sent[0]!.payload as SelectionPayload;
    expect(p).toEqual({ captureId: expect.any(String), capturedAt: '2026-11-20T10:00:00.000Z', url: 'https://example.com/a?utm_source=x', tabTitle: 'Вкладка', text: 'Выделенный\n\nтекст', textTruncated: false });
    expect(e.calls.filter((c) => c.startsWith('badge'))).toEqual(['badge:saving', 'badge:noted']);
    expect(await e.h.store.allOps()).toEqual([]);
  });

  it('сеть недоступна → queued, операция ждёт в очереди', async () => {
    const e = env(() => ({ kind: 'retryable', error: 'сервер недоступен' }));
    const r = await rememberSelection(CLICK, e, deps());
    expect(r).toEqual({ outcome: 'queued', source: 'frame' });
    const ops = await e.h.store.allOps();
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({ kind: 'selection', attempts: 1, lastError: 'сервер недоступен' });
    expect(e.badges.at(-1)).toEqual({ kind: 'queued' });
    expect(e.h.alarm.on).toBe(true);
  });

  it('каждое выделение — своя операция с новым captureId', async () => {
    const e = env(() => ({ kind: 'retryable', error: 'нет' }));
    await rememberSelection(CLICK, e, deps());
    await rememberSelection(CLICK, e, deps());
    const ops = await e.h.store.allOps();
    expect(ops).toHaveLength(2);
    expect(ops[0]!.captureId).not.toBe(ops[1]!.captureId);
  });

  it('без токена или доступа к localhost → настройки, без очереди', async () => {
    const e = env(undefined, { settings: async () => ({ serverUrl: 'http://127.0.0.1:4791', token: '' }) });
    expect(await rememberSelection(CLICK, e, deps())).toEqual({ outcome: 'setup' });
    expect(e.calls).toEqual(['options']);
    const p = env(undefined, { hasServerAccess: async () => false });
    expect(await rememberSelection(CLICK, p, deps())).toEqual({ outcome: 'setup' });
    expect(await p.h.store.allOps()).toEqual([]);
  });

  it('служебная страница → ошибка restricted; пустое выделение → empty_selection', async () => {
    const e = env();
    expect(await rememberSelection({ ...CLICK, tabUrl: 'about:reader?url=x' }, e, deps())).toEqual({ outcome: 'error', reason: 'restricted' });
    expect(await rememberSelection({ ...CLICK, selectionText: '' }, e, deps('   '))).toEqual({ outcome: 'error', reason: 'empty_selection' });
    expect(e.h.sent).toEqual([]);
    expect(e.badges.at(-1)).toEqual({ kind: 'error', reason: 'empty_selection' });
  });

  it('запасной путь selectionText, если внедрение не удалось', async () => {
    const e = env();
    const r = await rememberSelection(CLICK, e, deps(null));
    expect(r).toMatchObject({ outcome: 'saved', source: 'selectionText' });
    expect((e.h.sent[0]!.payload as SelectionPayload).text).toBe('запас');
  });

  it('selectionText длиной 16 384 (предел Firefox) → textTruncated', async () => {
    const e = env();
    await rememberSelection({ ...CLICK, selectionText: 'а'.repeat(SELECTION_TEXT_MAX) }, e, deps(null));
    expect((e.h.sent[0]!.payload as SelectionPayload).textTruncated).toBe(true);
    const f = env();
    await rememberSelection({ ...CLICK, selectionText: 'а'.repeat(SELECTION_TEXT_MAX - 1) }, f, deps(null));
    expect((f.h.sent[0]!.payload as SelectionPayload).textTruncated).toBe(false);
    // Из кадра та же длина — не обрезка.
    const g = env();
    await rememberSelection(CLICK, g, deps('а'.repeat(SELECTION_TEXT_MAX)));
    expect((g.h.sent[0]!.payload as SelectionPayload).textTruncated).toBe(false);
  });

  it('401 → «неверный токен: ждёт в очереди», операция остаётся', async () => {
    const e = env(() => ({ kind: 'bad_token' }));
    expect(await rememberSelection(CLICK, e, deps())).toEqual({ outcome: 'error', reason: 'bad_token_queued' });
    expect(await e.h.store.allOps()).toHaveLength(1);
  });
});
