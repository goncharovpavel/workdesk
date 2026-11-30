import { describe, expect, it } from 'vitest';
import { captureTab, type CaptureDeps, type TabInfo } from '../src/background/capture';
import type { PageSnapshot } from '../src/page/index';

const ID = '11111111-2222-4333-8444-555555555555';

const TAB: TabInfo = { id: 7, windowId: 3, url: 'https://user:pw@example.com/a?utm_source=x#part', title: '  Вкладка  ' };

function snap(overrides: Partial<PageSnapshot> = {}): PageSnapshot {
  return {
    href: 'https://user:pw@example.com/a?utm_source=x#other',
    title: 'Документ',
    card: { title: ' Заголовок ', imageUrl: '/cover.png', publishedAt: 'не дата' },
    text: 'Текст страницы. '.repeat(20),
    blocks: null,
    textSource: 'readability',
    extractor: null,
    textTruncated: false,
    discussion: null,
    error: null,
    ...overrides,
  };
}

function makeDeps(calls: string[], overrides: Partial<CaptureDeps> = {}): { deps: CaptureDeps } {
  const deps: CaptureDeps = {
    captureVisible: async (windowId) => {
      calls.push(`screenshot:${windowId}`);
      return 'data:image/jpeg;base64,AAAA';
    },
    activeTabId: async (windowId) => {
      calls.push(`active:${windowId}`);
      return 7;
    },
    makeThumbnail: async () => {
      calls.push('thumb');
      return '/9j/AAAA';
    },
    injectPage: async (tabId) => {
      calls.push(`inject:${tabId}`);
      return snap();
    },
    tabState: async () => ({ url: TAB.url, status: 'complete' }),
    now: () => new Date('2026-11-20T10:00:00Z'),
    ...overrides,
  };
  return { deps };
}

describe('captureTab', () => {
  it('скриншот раньше внедрения; тело по контракту, без отправки', async () => {
    const calls: string[] = [];
    const { deps } = makeDeps(calls);
    const outcome = await captureTab(TAB, ID, deps);
    expect(calls).toEqual(['screenshot:3', 'active:3', 'thumb', 'inject:7']);
    expect(outcome.thumbNote).toBe('ok');
    expect(outcome.thumbBytes).toBe(6);
    const p = outcome.payload;
    expect(p.captureId).toBe('11111111-2222-4333-8444-555555555555');
    expect(p.capturedAt).toBe('2026-11-20T10:00:00.000Z');
    // Адрес — из вкладки, без логина; остальное как есть.
    expect(p.url).toBe('https://example.com/a?utm_source=x#part');
    expect(p.tabTitle).toBe('Вкладка');
    expect(p.card).toEqual({ title: 'Заголовок', description: null, siteName: null, pageType: null, publishedAt: null, imageUrl: 'https://example.com/cover.png' });
    expect(p.thumb).toBe('/9j/AAAA');
    expect(p.textSource).toBe('readability');
  });

  it('миниатюра отбрасывается, если активна уже другая вкладка; захват продолжается', async () => {
    const calls: string[] = [];
    const { deps } = makeDeps(calls, { activeTabId: async () => 99 });
    const outcome = await captureTab(TAB, ID, deps);
    expect(outcome.thumbNote).toBe('tab_switched');
    expect(calls).not.toContain('thumb');
    expect(outcome.payload.thumb).toBeNull();
    expect(outcome.payload.text).toContain('Текст страницы');
  });

  it('миниатюра больше лимита → без неё', async () => {
    const { deps } = makeDeps([], { makeThumbnail: async () => null });
    const outcome = await captureTab(TAB, ID, deps);
    expect(outcome.thumbNote).toBe('too_large');
    expect(outcome.payload.thumb).toBeNull();
  });

  it('страница сменилась → ошибка', async () => {
    const { deps } = makeDeps([], { injectPage: async () => snap({ href: 'https://example.com/b' }) });
    await expect(captureTab(TAB, ID, deps)).rejects.toMatchObject({ reason: 'page_changed' });
  });

  it.each(['about:addons', 'moz-extension://x/options.html', 'file:///tmp/a.html', '', undefined])('служебный адрес %s → ошибка без вызовов', async (url) => {
    const calls: string[] = [];
    const { deps } = makeDeps(calls);
    await expect(captureTab({ ...TAB, url }, ID, deps)).rejects.toMatchObject({ reason: 'restricted' });
    expect(calls).toEqual([]);
  });

  it('Firefox отказал в скриншоте или внедрении → «не пускает»', async () => {
    const shot = makeDeps([], { captureVisible: async () => Promise.reject(new Error('Missing activeTab permission')) });
    await expect(captureTab(TAB, ID, shot.deps)).rejects.toMatchObject({ reason: 'restricted' });
    const inject = makeDeps([], { injectPage: async () => Promise.reject(new Error('Missing host permission for the tab')) });
    await expect(captureTab(TAB, ID, inject.deps)).rejects.toMatchObject({ reason: 'restricted' });
  });

  it('внедрение отказало после ухода со страницы (адрес скрыт или другой) → «страница сменилась»', async () => {
    const fail = { injectPage: async () => Promise.reject(new Error('Missing host permission for the tab')) };
    for (const state of [{}, { url: 'https://example.com/b', status: 'complete' }, { url: TAB.url, status: 'loading' }]) {
      await expect(captureTab(TAB, ID, makeDeps([], { ...fail, tabState: async () => state }).deps)).rejects.toMatchObject({ reason: 'page_changed' });
    }
  });
});
