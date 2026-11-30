import { JSDOM } from 'jsdom';
import { afterEach, describe, expect, it } from 'vitest';
import { LANGUAGE_HEADER, type CapturePayload } from '@workdesk/shared';
import { deliver, type DeliverDeps } from '../src/background/deliver';
import { badgeView } from '../src/background/badge';
import { LANGUAGE_KEY, getLang, initLanguage, plural, queueErrorText, rememberLanguage, setLang, translateDocument, type LanguageStorage } from '../src/i18n';
import { en } from '../src/i18n/en';
import { ru } from '../src/i18n/ru';
import { ping, pingText } from '../src/options/ping';
import { commentsLine, statusText } from '../src/popup/view';
import { startPopup, type PopupEnv } from '../src/popup/popup';
import fs from 'node:fs';

type Tree = { [key: string]: unknown };

function leaves(tree: Tree, prefix = ''): [string, unknown][] {
  return Object.entries(tree).flatMap(([key, value]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? leaves(value as Tree, path) : [[path, value] as [string, unknown]];
  });
}

const memory = (initial: Record<string, unknown> = {}): LanguageStorage & { data: Record<string, unknown> } => {
  const data = { ...initial };
  return {
    data,
    get: async (keys) => Object.fromEntries(keys.filter((k) => k in data).map((k) => [k, data[k]])),
    set: async (items) => void Object.assign(data, items),
  };
};

afterEach(() => setLang('ru'));

describe('словари плагина', () => {
  it('en повторяет ключи ru, функции — на тех же ключах', () => {
    const a = leaves(ru as unknown as Tree);
    const b = leaves(en as unknown as Tree);
    expect(b.map(([k]) => k)).toEqual(a.map(([k]) => k));
    for (const [key, value] of a) expect(typeof b.find(([k]) => k === key)![1], key).toBe(typeof value);
  });

  it('в en нет кириллицы (функции вызваны с 1, 2, 5 и 21)', () => {
    for (const [key, value] of leaves(en as unknown as Tree)) {
      const texts: string[] = [];
      if (typeof value === 'string') texts.push(value);
      else if (typeof value === 'function') {
        for (const n of [1, 2, 5, 21]) texts.push(String((value as (...a: unknown[]) => unknown)(...Array.from({ length: (value as (...a: unknown[]) => unknown).length }, () => String(n)))));
      }
      for (const text of texts) expect(/[А-Яа-яЁё]/.test(text), `${key}: ${text}`).toBe(false);
    }
  });

  it('русские формы множественного числа: 1, 2, 5, 11, 21, 22, 25', () => {
    expect([1, 2, 5, 11, 21, 22, 25].map((n) => plural('ru', n, ru.plural.comments))).toEqual(['комментарий', 'комментария', 'комментариев', 'комментариев', 'комментарий', 'комментария', 'комментариев']);
    expect([1, 2].map((n) => plural('en', n, en.plural.comments))).toEqual(['comment', 'comments']);
  });
});

describe('язык плагина', () => {
  it('до первого ответа — язык Firefox: ru* → ru, остальное en', async () => {
    expect(await initLanguage(memory(), () => 'ru-RU')).toBe('ru');
    expect(await initLanguage(memory(), () => 'en-US')).toBe('en');
    expect(await initLanguage(memory(), () => 'de')).toBe('en');
    expect(getLang()).toBe('en');
  });

  it('сохранённый язык главнее языка Firefox', async () => {
    expect(await initLanguage(memory({ [LANGUAGE_KEY]: 'en' }), () => 'ru')).toBe('en');
  });

  it('заголовок ответа сохраняется и меняет язык; мусор игнорируется', async () => {
    const storage = memory();
    expect(await rememberLanguage(storage, 'en')).toBe(true);
    expect(storage.data[LANGUAGE_KEY]).toBe('en');
    expect(getLang()).toBe('en');
    expect(await rememberLanguage(storage, 'en')).toBe(false);
    expect(await rememberLanguage(storage, 'de')).toBe(false);
    expect(await rememberLanguage(storage, null)).toBe(false);
    expect(await rememberLanguage(storage, 'ru')).toBe(true);
    expect(storage.data[LANGUAGE_KEY]).toBe('ru');
  });

  it('любой ответ сервера отдаёт заголовок фону (deliver → onLanguage)', async () => {
    const seen: (string | null)[] = [];
    const payload = { captureId: 'c', capturedAt: '2026-11-20T10:00:00.000Z', url: 'https://example.com/', tabTitle: 'T', card: {}, text: '', blocks: null, textSource: 'none', extractor: null, textTruncated: false, discussion: null, thumb: null } as unknown as CapturePayload;
    const d: DeliverDeps = {
      fetch: async () => new Response(JSON.stringify({ status: 'saved', recordId: 'r1', why: null, readLater: false }), { status: 200, headers: { [LANGUAGE_HEADER]: 'en' } }),
      sleep: async () => undefined,
      onLanguage: (v) => void seen.push(v),
    };
    await deliver({ serverUrl: 'http://127.0.0.1:4791', token: 't' }, payload, d);
    expect(seen).toEqual(['en']);
  });

  it('тексты окошка, значка и комментариев переключаются вместе с языком', () => {
    expect(statusText({ outcome: 'saved', captureId: 'x', recordId: 'r', serverUrl: null })).toBe('Сохранено');
    expect(badgeView({ kind: 'error', reason: 'bad_token' }).title).toBe('Не сохранено: неверный токен');
    setLang('en');
    expect(statusText({ outcome: 'saved', captureId: 'x', recordId: 'r', serverUrl: null })).toBe('Saved');
    expect(statusText({ outcome: 'queued', captureId: 'x', recordId: null, serverUrl: null })).toBe('Saved on this Mac');
    expect(badgeView({ kind: 'error', reason: 'bad_token' }).title).toBe('Not saved: wrong token');
    expect(badgeView({ kind: 'error', reason: 'restricted' }).title).toBe('Not saved: Firefox does not allow extensions on this page');
    expect(commentsLine({ savedComments: 24, totalComments: 141 }, null)).toBe('The item has 24 of 141 comments.');
    expect(commentsLine({ savedComments: 1, totalComments: null }, null, 'saved')).toBe('Saved 1 comment.');
  });
});

describe('окошко на английском', () => {
  const html = fs.readFileSync(new URL('../src/popup/popup.html', import.meta.url), 'utf8');
  const make = (language?: () => Promise<'ru' | 'en'>) => {
    const doc = new JSDOM(html).window.document;
    const env: PopupEnv = {
      doc,
      activeTab: async () => ({ id: 1, windowId: 1, title: 'T', url: 'https://example.com/' }),
      send: async () => ({ outcome: 'saved', captureId: 'id', recordId: 'r1', serverUrl: 'http://127.0.0.1:4791' }),
      openTab: async () => undefined,
      openOptions: async () => undefined,
      close: () => undefined,
      randomId: () => 'id',
      language,
    };
    return { doc, env };
  };

  it('язык из хранилища (пришёл заголовком ответа) меняет статичный и динамический текст', async () => {
    const storage = memory();
    await rememberLanguage(storage, 'en');
    setLang('ru');
    const { doc, env } = make(() => initLanguage(storage, () => 'ru'));
    await startPopup(env);
    expect(doc.documentElement.lang).toBe('en');
    expect(doc.getElementById('status-text')!.textContent).toBe('Saved');
    expect(doc.querySelector('.why-label')!.textContent).toBe('Why?');
    expect(doc.getElementById('why')!.getAttribute('placeholder')).toBe('Optional. Enter — done');
    expect(doc.getElementById('open')!.textContent).toBe('Open in Workdesk');
  });

  it('язык сменился до сохранения: ответ фона переключает окошко, поля не сбрасываются', async () => {
    let stored: 'ru' | 'en' = 'ru';
    let release!: (value: unknown) => void;
    let notify: () => void = () => undefined;
    const { doc, env } = make(async () => stored);
    env.send = (message) => (message.type === 'save' ? new Promise((r) => (release = r)) : Promise.resolve(undefined));
    env.onLanguageChange = (listener) => {
      notify = listener;
    };
    const started = startPopup(env);
    await new Promise((r) => setTimeout(r, 0));
    expect(doc.getElementById('status-text')!.textContent).toBe('Сохраняю…');
    const why = doc.getElementById('why') as HTMLTextAreaElement;
    const later = doc.getElementById('read-later') as HTMLInputElement;
    why.value = 'для доклада';
    why.dispatchEvent(new doc.defaultView!.Event('input'));
    later.checked = true;
    later.dispatchEvent(new doc.defaultView!.Event('change'));
    stored = 'en';
    release({ outcome: 'saved', captureId: 'id', recordId: 'r1', serverUrl: 'http://127.0.0.1:4791' });
    await started;
    expect(doc.getElementById('status-text')!.textContent).toBe('Saved');
    expect(doc.documentElement.lang).toBe('en');
    expect(doc.getElementById('open')!.textContent).toBe('Open in Workdesk');
    expect(why.value).toBe('для доклада');
    expect(later.checked).toBe(true);
    // Второй сигнал о смене языка (storage.onChanged) обратно в ru перерисовывает и статус.
    stored = 'ru';
    notify();
    await new Promise((r) => setTimeout(r, 0));
    expect(doc.getElementById('status-text')!.textContent).toBe('Сохранено');
    expect(why.value).toBe('для доклада');
  });

  it('без сохранённого языка — язык Firefox', async () => {
    const { doc, env } = make(() => initLanguage(memory(), () => 'en-GB'));
    await startPopup(env);
    expect(doc.getElementById('status-text')!.textContent).toBe('Saved');
    setLang('ru');
    const second = make(() => initLanguage(memory(), () => 'ru'));
    await startPopup(second.env);
    expect(second.doc.getElementById('status-text')!.textContent).toBe('Сохранено');
  });
});

describe('причины в очереди', () => {
  it('код форматируется на текущем языке, старые строки показываются как есть', () => {
    const stored = ['code:bad_token', 'code:server_unreachable', 'code:server_status:503', 'неверный токен', 'wrong token', 'что-то ещё'];
    expect(stored.map(queueErrorText)).toEqual(['неверный токен', 'сервер недоступен', 'ответ сервера 503', 'неверный токен', 'wrong token', 'что-то ещё']);
    setLang('en');
    expect(stored.map(queueErrorText)).toEqual(['wrong token', 'server is unreachable', 'server replied 503', 'неверный токен', 'wrong token', 'что-то ещё']);
  });
});

describe('проверка соединения', () => {
  const res = (status: number) => async () => new Response('{}', { status, headers: { [LANGUAGE_HEADER]: 'en' } });

  it('коды ok / bad_token / no_server и язык из заголовка', async () => {
    const seen: (string | null)[] = [];
    expect(await ping('http://127.0.0.1:1', 't', { fetch: res(200), onLanguage: (v) => void seen.push(v) })).toBe('ok');
    expect(await ping('http://127.0.0.1:1', 't', { fetch: res(401) })).toBe('bad_token');
    expect(await ping('http://127.0.0.1:1', 't', { fetch: res(403) })).toBe('bad_token');
    expect(await ping('http://127.0.0.1:1', 't', { fetch: res(500) })).toBe('no_server');
    expect(await ping('http://127.0.0.1:1', 't', { fetch: async () => Promise.reject(new TypeError('down')) })).toBe('no_server');
    expect(seen).toEqual(['en']);
  });

  it('текст результата на обоих языках', () => {
    expect((['ok', 'bad_token', 'no_server'] as const).map(pingText)).toEqual(['Соединение есть', 'Неверный токен', 'Сервер не отвечает']);
    setLang('en');
    expect((['ok', 'bad_token', 'no_server'] as const).map(pingText)).toEqual(['Connected', 'Wrong token', 'Server is not responding']);
  });
});

describe('статичный HTML', () => {
  it('translateDocument ставит lang и тексты настроек', () => {
    const doc = new JSDOM(fs.readFileSync(new URL('../src/options/options.html', import.meta.url), 'utf8')).window.document;
    setLang('en');
    translateDocument(doc);
    expect(doc.documentElement.lang).toBe('en');
    expect(doc.title).toBe('Workdesk — settings');
    expect(doc.querySelector('label[for="server"]')!.textContent).toBe('Server address');
    expect(doc.getElementById('check')!.textContent).toBe('Check connection');
  });
});
