import { describe, expect, it } from 'vitest';
import { errorText, QUEUED_BADGE, RESULT_BADGE_MS, badgeView, showBadge, showQueueCount, type BadgeApi, type BadgeState, type ErrorReason } from '../src/background/badge';
import { DEFAULT_SERVER_URL, loadSettings, parseServerUrl, saveSettings, type SettingsStorage } from '../src/background/settings';
import { encodeWithinLimit, fitWidth } from '../src/background/thumbnail';

describe('значок', () => {
  it.each([
    [{ kind: 'saving' }, '…'],
    [{ kind: 'saved' }, '✓'],
    [{ kind: 'exists' }, '='],
    [{ kind: 'updated' }, '✓'],
    [{ kind: 'queued' }, '⇡'],
    [{ kind: 'error', reason: 'server_unreachable' }, '!'],
  ] as [BadgeState, string][])('%j → %s', (state, text) => {
    expect(badgeView(state).text).toBe(text);
  });

  it('«уже в памяти» в подсказке; пометка о миниатюре', () => {
    expect(badgeView({ kind: 'exists' }).title).toBe('Уже в памяти');
    expect(badgeView({ kind: 'saved', note: 'без миниатюры' }).title).toBe('Сохранено в Workdesk · без миниатюры');
  });

  it.each([
    ['server_unreachable', 'сервер Workdesk недоступен'],
    ['bad_token', 'неверный токен'],
    ['too_large', 'страница слишком большая'],
    ['page_changed', 'страница сменилась'],
    ['restricted', 'Firefox не пускает расширения на эту страницу'],
  ] as [ErrorReason, string][])('ошибка %s: причина в подсказке', (reason, text) => {
    expect(errorText(reason)).toContain(text);
    expect(badgeView({ kind: 'error', reason }).title).toContain(text);
  });

  it('«в очереди» отличим от «…»; «обновлено» с подсказкой', () => {
    expect(QUEUED_BADGE).not.toBe(badgeView({ kind: 'saving' }).text);
    expect(badgeView({ kind: 'queued' }).title).toBe('В очереди на этом Mac');
    expect(badgeView({ kind: 'updated' }).title).toBe('Закладка обновлена');
    expect(errorText('queue_full')).toBe('очередь переполнена');
    expect(errorText('bad_token_queued')).toBe('неверный токен, сохранение ждёт в очереди');
  });

  it('глобально — число в очереди, если больше 0', async () => {
    const calls: unknown[] = [];
    const api: BadgeApi = {
      setBadgeText: async (d) => void calls.push(d),
      setTitle: async () => undefined,
      setBadgeBackgroundColor: async () => undefined,
    };
    await showQueueCount(api, 3);
    await showQueueCount(api, 0);
    expect(calls).toEqual([{ text: '3' }, { text: '' }]);
  });

  it('ставится для своей вкладки', async () => {
    const calls: unknown[] = [];
    const api: BadgeApi = {
      setBadgeText: async (d) => void calls.push(['text', d]),
      setTitle: async (d) => void calls.push(['title', d]),
      setBadgeBackgroundColor: async (d) => void calls.push(['color', d.tabId]),
    };
    await showBadge(api, 5, { kind: 'error', reason: 'bad_token' });
    expect(calls).toEqual([
      ['text', { text: '!', tabId: 5 }],
      ['title', { title: 'Не сохранено: неверный токен', tabId: 5 }],
      ['color', 5],
    ]);
  });

  it('итог сбрасывается к общему через RESULT_BADGE_MS, ошибка и «…» — нет, новое состояние отменяет сброс', async () => {
    const calls: unknown[] = [];
    const api: BadgeApi = {
      setBadgeText: async (d) => void calls.push(['text', d]),
      setTitle: async () => undefined,
      setBadgeBackgroundColor: async () => undefined,
    };
    const timers: Array<{ fn: () => void; ms: number }> = [];
    const timer = (fn: () => void, ms: number): void => void timers.push({ fn, ms });
    await showBadge(api, 7, { kind: 'saved' }, timer);
    expect(timers).toHaveLength(1);
    expect(timers[0]!.ms).toBe(RESULT_BADGE_MS);
    calls.length = 0;
    timers[0]!.fn();
    await Promise.resolve();
    expect(calls).toEqual([['text', { text: null, tabId: 7 }]]);

    await showBadge(api, 8, { kind: 'exists' }, timer);
    await showBadge(api, 8, { kind: 'error', reason: 'failed' }, timer);
    expect(timers).toHaveLength(2);
    calls.length = 0;
    timers[1]!.fn();
    await Promise.resolve();
    expect(calls).toEqual([]);

    await showBadge(api, 9, { kind: 'saving' }, timer);
    expect(timers).toHaveLength(2);
  });
});

describe('настройки: адрес сервера', () => {
  it.each([
    ['http://127.0.0.1:4791', 'http://127.0.0.1:4791'],
    ['http://localhost:4820/', 'http://localhost:4820'],
    ['  http://LOCALHOST:80  ', 'http://localhost:80'],
  ])('%s → %s', (input, out) => {
    expect(parseServerUrl(input)).toBe(out);
  });

  it.each([
    'https://127.0.0.1:4791',
    'http://127.0.0.1',
    'http://127.0.0.1:4791/api',
    'http://evil.example:4791',
    'http://localhost.evil.example:4791',
    'http://user@127.0.0.1:4791',
    'http://127.0.0.1:0',
    'http://127.0.0.1:70000',
    'http://[::1]:4791',
    '',
  ])('%s → отказ', (input) => {
    expect(parseServerUrl(input)).toBeNull();
  });

  function memory(initial: Record<string, unknown> = {}): SettingsStorage & { data: Record<string, unknown> } {
    const data = { ...initial };
    return { data, get: async () => ({ ...data }), set: async (items) => void Object.assign(data, items) };
  }

  it('по умолчанию 127.0.0.1:4791 и пустой токен; плохой сохранённый адрес не используется', async () => {
    expect(await loadSettings(memory())).toEqual({ serverUrl: DEFAULT_SERVER_URL, token: '' });
    expect(DEFAULT_SERVER_URL).toBe('http://127.0.0.1:4791');
    expect((await loadSettings(memory({ serverUrl: 'http://evil.example' }))).serverUrl).toBe(DEFAULT_SERVER_URL);
  });

  it('сохранение проверяет адрес', async () => {
    const s = memory();
    await saveSettings(s, { serverUrl: 'http://localhost:4820/', token: ' t ' });
    expect(s.data).toEqual({ serverUrl: 'http://localhost:4820', token: 't' });
    await expect(saveSettings(s, { serverUrl: 'http://example.com:1', token: 't' })).rejects.toThrow();
  });
});

describe('миниатюра', () => {
  it('ширина не больше 640, пропорции сохраняются, без увеличения', () => {
    expect(fitWidth(1280, 900)).toEqual({ width: 640, height: 450 });
    expect(fitWidth(300, 200)).toEqual({ width: 300, height: 200 });
    expect(fitWidth(0, 0)).toEqual({ width: 0, height: 0 });
  });

  it('больше 300 КБ — один раз пережать, иначе без миниатюры', async () => {
    const qualities: number[] = [];
    const sized = (sizes: number[]) => async (q: number) => {
      qualities.push(q);
      return new Blob([new Uint8Array(sizes[qualities.length - 1]!)]);
    };
    expect((await encodeWithinLimit(sized([1000])))?.size).toBe(1000);
    qualities.length = 0;
    expect((await encodeWithinLimit(sized([400_000, 200_000])))?.size).toBe(200_000);
    expect(qualities).toHaveLength(2);
    expect(qualities[1]!).toBeLessThan(qualities[0]!);
    qualities.length = 0;
    expect(await encodeWithinLimit(sized([400_000, 350_000]))).toBeNull();
  });
});
