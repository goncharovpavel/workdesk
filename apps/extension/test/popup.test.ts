import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import type { BackgroundMessage, SaveResult } from '../src/background/messages';
import { parseMessage } from '../src/background/messages';
import { startPopup, type PopupEnv } from '../src/popup/popup';
import { BAD_TOKEN_NOTE, BAD_TOKEN_QUEUED_NOTE, BAD_TOKEN_QUEUED_TEXT, BAD_TOKEN_TEXT, QUEUED_NOTE, QUEUED_TEXT, commentsLine, pageLine, popupView, statusText } from '../src/popup/view';

const ID = '11111111-2222-4333-8444-555555555555';
const HTML = fs.readFileSync(fileURLToPath(new URL('../src/popup/popup.html', import.meta.url)), 'utf8').replace(/<script[^>]*><\/script>/, '');

const result = (overrides: Partial<SaveResult>): SaveResult => ({ outcome: 'saved', captureId: ID, recordId: 'rec1', serverUrl: 'http://127.0.0.1:4791', ...overrides });

describe('view: текст статуса', () => {
  it.each([
    [null, 'Сохраняю…'],
    [result({ outcome: 'saved' }), 'Сохранено'],
    [result({ outcome: 'exists' }), 'Уже в памяти'],
    [result({ outcome: 'updated' }), 'Обновлено'],
    [result({ outcome: 'queued' }), 'Сохранено на этом Mac'],
    [result({ outcome: 'setup' }), 'Настройте Workdesk'],
    [result({ outcome: 'error', reason: 'bad_token' }), 'Страница не сохранена: неверный токен'],
    [result({ outcome: 'error', reason: 'bad_token_queued' }), 'Ждёт в очереди: неверный токен'],
    [result({ outcome: 'error', reason: 'restricted' }), 'Страница не сохранена: Firefox не пускает расширения на эту страницу'],
    [result({ outcome: 'error', reason: 'server_unreachable' }), 'Страница не сохранена: сервер Workdesk недоступен'],
    [result({ outcome: 'error', reason: 'queue_full' }), 'Страница не сохранена: очередь переполнена'],
    [result({ outcome: 'error' }), 'Страница не сохранена: не удалось сохранить'],
  ] as [SaveResult | null, string][])('%#: %s', (r, text) => {
    expect(statusText(r)).toBe(text);
  });

  it('«Обновляю…» во время обновления', () => {
    expect(statusText(result({ outcome: 'exists' }), 'updating')).toBe('Обновляю…');
    expect(QUEUED_TEXT).toBe('Сохранено на этом Mac');
  });

  it('«В записи …» и «Сохранено …»: все случаи и склонения', () => {
    expect(commentsLine({ savedComments: 24, totalComments: 141 }, { savedComments: 31, totalComments: 141 })).toBe(
      'В записи 24 из 141 комментария. Сейчас на странице загружено 31 — «Обновить закладку», чтобы сохранить их.',
    );
    expect(commentsLine({ savedComments: 24, totalComments: 141 }, { savedComments: 24, totalComments: 141 })).toBe('В записи 24 из 141 комментария.');
    // Загружено больше, чем в счётчике страницы (Reddit так бывает): число не обрезается.
    expect(commentsLine({ savedComments: 141, totalComments: 141 }, { savedComments: 180, totalComments: 141 })).toBe(
      'В записи 141 из 141 комментария. Сейчас на странице загружено 180 — «Обновить закладку», чтобы сохранить их.',
    );
    expect(commentsLine({ savedComments: 24, totalComments: 141 }, { savedComments: 11, totalComments: 141 })).toBe('В записи 24 из 141 комментария.');
    expect(commentsLine({ savedComments: 25, totalComments: 1470 }, null)).toBe('В записи 25 из 1470 комментариев.');
    expect(commentsLine({ savedComments: 3, totalComments: null }, { savedComments: 1, totalComments: null })).toBe('В записи 3 комментария.');
    expect(commentsLine({ savedComments: 5, totalComments: null }, null)).toBe('В записи 5 комментариев.');
    expect(commentsLine({ savedComments: 31, totalComments: 141 }, null, 'saved')).toBe('Сохранено 31 из 141 комментария.');
    expect(commentsLine({ savedComments: 31, totalComments: null }, null, 'saved')).toBe('Сохранено 31 комментарий.');
    expect(commentsLine({ savedComments: 1, totalComments: null }, null, 'saved')).toBe('Сохранено 1 комментарий.');
    expect(commentsLine({ savedComments: 2, totalComments: null }, null, 'saved')).toBe('Сохранено 2 комментария.');
    expect(commentsLine({ savedComments: 11, totalComments: null }, null, 'saved')).toBe('Сохранено 11 комментариев.');
    expect(commentsLine({ savedComments: 21, totalComments: null }, null, 'saved')).toBe('Сохранено 21 комментарий.');
    expect(commentsLine({ savedComments: 141, totalComments: null }, null, 'saved')).toBe('Сохранено 141 комментарий.');
    for (const [n, word] of [[1, 'комментарий'], [2, 'комментария'], [5, 'комментариев'], [11, 'комментариев'], [21, 'комментарий'], [141, 'комментарий']] as const) {
      expect(commentsLine({ savedComments: n, totalComments: null }, null, 'saved')).toBe(`Сохранено ${n} ${word}.`);
    }
    expect(commentsLine(null, { savedComments: 1, totalComments: 2 })).toBeNull();
  });

  it('pageLine: заголовок · хост, без www, без заголовка и адреса, about:', () => {
    expect(pageLine('Статья', 'https://www.example.com/a')).toBe('Статья · example.com');
    expect(pageLine('Статья', 'https://example.com/a')).toBe('Статья · example.com');
    expect(pageLine('  ', 'https://habr.com/ru/post/1')).toBe('habr.com');
    expect(pageLine('Статья', null)).toBe('Статья');
    expect(pageLine(null, null)).toBeNull();
    expect(pageLine('', '')).toBeNull();
    expect(pageLine('Новая вкладка', 'about:newtab')).toBe('Новая вкладка');
    expect(pageLine(null, 'about:blank')).toBeNull();
    expect(pageLine('Битая', 'не адрес')).toBe('Битая');
  });

  it('вид: поля, кнопки, ссылка', () => {
    expect(popupView(null)).toMatchObject({ fieldsEnabled: true, showFields: true, showUpdate: false, openUrl: null, tone: 'busy', icon: null });
    expect(popupView(result({ outcome: 'error', reason: 'failed', recordId: null }))).toMatchObject({ fieldsEnabled: false, showFields: false, showSettings: true, openUrl: null, tone: 'danger', icon: '!', hidePage: true });
    expect(popupView(result({ outcome: 'setup', recordId: null }))).toMatchObject({ fieldsEnabled: false, showFields: false, showSettings: true, tone: 'danger', icon: '!', hidePage: true });
    expect(popupView(result({ outcome: 'saved' }))).toMatchObject({ fieldsEnabled: true, showFields: true, openUrl: 'http://127.0.0.1:4791/r/rec1', showUpdate: false, tone: 'ok', icon: '✓', hidePage: false });
    expect(popupView(result({ outcome: 'queued' }))).toMatchObject({ showFields: true, tone: 'queued', icon: '◷', note: QUEUED_NOTE });
    expect(popupView(result({ outcome: 'exists' }))).toMatchObject({ showFields: true, tone: 'ok', icon: '✓' });
    const exists = popupView(
      result({
        outcome: 'exists',
        stored: { createdAt: '2026-03-01T12:00:00.000Z', capturedAt: '2026-03-01T12:00:00.000Z', updatedAt: '2026-03-01T12:00:00.000Z', textChars: 5, cardOnly: false, discussion: { savedComments: 2, totalComments: 9 } },
        current: { savedComments: 7, totalComments: 9 },
      }),
    );
    expect(exists).toMatchObject({ showUpdate: true, since: 'В памяти с 1 марта 2026', comments: 'В записи 2 из 9 комментариев. Сейчас на странице загружено 7 — «Обновить закладку», чтобы сохранить их.' });
    // Сохранено или обновлено: сколько комментариев с этой страницы попало в запись.
    expect(popupView(result({ outcome: 'saved', current: { savedComments: 5, totalComments: 6 } }))).toMatchObject({ comments: 'Сохранено 5 из 6 комментариев.', since: null });
    expect(popupView(result({ outcome: 'updated', current: { savedComments: 54, totalComments: 54 } }))).toMatchObject({ comments: 'Сохранено 54 из 54 комментариев.' });
    expect(popupView(result({ outcome: 'saved' }))).toMatchObject({ comments: null });
  });
});

type Fake = { env: PopupEnv; doc: Document; log: string[]; sent: BackgroundMessage[]; timers: (() => void)[]; reply: (r: unknown) => void; closed: () => boolean };

function fake(replyFor: (m: BackgroundMessage) => unknown = () => undefined): Fake {
  const dom = new JSDOM(HTML);
  const doc = dom.window.document;
  const log: string[] = [];
  const sent: BackgroundMessage[] = [];
  const timers: (() => void)[] = [];
  let resolveSave!: (r: unknown) => void;
  let closed = false;
  const env: PopupEnv = {
    doc,
    activeTab: async () => {
      log.push('query');
      return { id: 7, windowId: 3, title: 'Фикстура', url: 'https://www.example.com/page' };
    },
    send: (m) => {
      sent.push(m);
      log.push(`send:${m.type}:status=${doc.getElementById('status')!.dataset.tone}`);
      if (m.type === 'save') return new Promise((r) => (resolveSave = r));
      return Promise.resolve(replyFor(m));
    },
    openTab: async (url) => void log.push(`tab:${url}`),
    openOptions: async () => void log.push('options'),
    close: () => {
      closed = true;
    },
    randomId: () => ID,
  };
  return { env, doc, log, sent, timers, reply: (r) => resolveSave(r), closed: () => closed };
}

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
const $ = (doc: Document, id: string) => doc.getElementById(id) as HTMLElement & HTMLInputElement & HTMLTextAreaElement;
const statusOf = (doc: Document): string => doc.getElementById('status-text')!.textContent ?? '';

describe('«В памяти с …»', () => {
  it('берёт время создания записи, а не время последнего снимка (после «Обновить»)', () => {
    const v = popupView(
      result({
        outcome: 'exists',
        stored: { createdAt: '2026-03-01T12:00:00.000Z', capturedAt: '2026-05-10T12:00:00.000Z', updatedAt: '2026-05-10T12:00:00.000Z', textChars: 5, cardOnly: false, discussion: null },
      }),
    );
    expect(v.since).toBe('В памяти с 1 марта 2026');
  });
});

describe('окошко (jsdom)', () => {
  it('шлёт save до отрисовки; затем «Сохраняю…» с доступными полями', async () => {
    const f = fake();
    const started = startPopup(f.env);
    await tick();
    // Отрисовки ещё не было: tone по умолчанию из HTML, без data-tone от render — 'busy' в разметке.
    expect(f.log.slice(0, 2)).toEqual(['query', 'send:save:status=busy']);
    expect(f.sent[0]).toEqual({ type: 'save', tabId: 7, windowId: 3, captureId: ID });
    expect(statusOf(f.doc)).toBe('Сохраняю…');
    expect($(f.doc, 'why').disabled).toBe(false);
    f.reply(result({ outcome: 'saved' }));
    await started;
    expect(statusOf(f.doc)).toBe('Сохранено');
    expect($(f.doc, 'open').hidden).toBe(false);
    expect($(f.doc, 'page').hidden).toBe(false);
    expect($(f.doc, 'page').textContent).toBe('Фикстура · example.com');
    expect($(f.doc, 'status').getAttribute('data-tone')).toBe('ok');
    expect($(f.doc, 'status-icon').textContent).toBe('✓');
  });

  it('шлёт только тронутые поля: каждое изменение «зачем» сразу, галочка сразу', async () => {
    const f = fake();
    const started = startPopup(f.env);
    await tick();
    const why = $(f.doc, 'why');
    // Набор без пауз: каждое изменение уходит в фон сразу, без таймера в окошке.
    for (const v of ['д', 'дл', 'для доклада']) {
      why.value = v;
      why.dispatchEvent(new f.doc.defaultView!.Event('input'));
    }
    expect(f.sent.filter((m) => m.type === 'meta').map((m) => (m as { why?: string }).why)).toEqual(['д', 'дл', 'для доклада']);
    expect(f.timers).toHaveLength(0);
    const box = $(f.doc, 'read-later');
    box.checked = true;
    box.dispatchEvent(new f.doc.defaultView!.Event('change'));
    await tick();
    expect(f.sent.filter((m) => m.type === 'meta').at(-1)).toEqual({ type: 'meta', captureId: ID, readLater: true });
    f.reply(result({ outcome: 'saved' }));
    await started;
  });

  it('«Уже в памяти»: поля заполнены значениями записи, нетронутая галочка не отправляется', async () => {
    const f = fake();
    const started = startPopup(f.env);
    await tick();
    f.reply(result({ outcome: 'exists', why: 'было', readLater: true, stored: { createdAt: '2026-03-01T12:00:00.000Z', capturedAt: '2026-03-01T12:00:00.000Z', updatedAt: 'x', textChars: 1, cardOnly: false, discussion: null } }));
    await started;
    expect(statusOf(f.doc)).toBe('Уже в памяти');
    expect($(f.doc, 'why').value).toBe('было');
    expect($(f.doc, 'read-later').checked).toBe(true);
    expect($(f.doc, 'since').textContent).toBe('В памяти с 1 марта 2026');
    expect($(f.doc, 'update').hidden).toBe(false);
    expect(f.sent.filter((m) => m.type === 'meta')).toEqual([]);
  });

  it('тронутое во время «Сохраняю…» не перезаписывается значениями записи', async () => {
    const f = fake();
    const started = startPopup(f.env);
    await tick();
    const why = $(f.doc, 'why');
    why.value = 'новое';
    why.dispatchEvent(new f.doc.defaultView!.Event('input'));
    f.reply(result({ outcome: 'exists', why: 'было', readLater: true }));
    await started;
    expect(why.value).toBe('новое');
    expect($(f.doc, 'read-later').checked).toBe(true);
  });

  it('Enter отправляет «зачем» сразу и закрывает окошко', async () => {
    const f = fake();
    const started = startPopup(f.env);
    await tick();
    const why = $(f.doc, 'why');
    why.value = 'срочно';
    why.dispatchEvent(new f.doc.defaultView!.Event('input'));
    why.dispatchEvent(new f.doc.defaultView!.KeyboardEvent('keydown', { key: 'Enter', cancelable: true }));
    await tick();
    expect(f.sent.filter((m) => m.type === 'meta')).toEqual([{ type: 'meta', captureId: ID, why: 'срочно' }]);
    expect(f.closed()).toBe(true);
    f.reply(result({ outcome: 'saved' }));
    await started;
  });

  it('«Обновить закладку» → replace → «Обновлено»', async () => {
    const f = fake((m) => (m.type === 'replace' ? result({ outcome: 'updated' }) : undefined));
    const started = startPopup(f.env);
    await tick();
    f.reply(result({ outcome: 'exists' }));
    await started;
    $(f.doc, 'update').click();
    expect(statusOf(f.doc)).toBe('Обновляю…');
    await tick();
    await tick();
    expect(f.sent.at(-1)).toEqual({ type: 'replace', captureId: ID });
    expect(statusOf(f.doc)).toBe('Обновлено');
    expect($(f.doc, 'update').hidden).toBe(true);
  });

  it('фокус в «Зачем?» после первой отрисовки, ещё до ответа фона', async () => {
    const f = fake();
    const started = startPopup(f.env);
    await tick();
    expect(f.doc.activeElement?.id).toBe('why');
    expect($(f.doc, 'why').placeholder).toBe('Необязательно. Enter — готово');
    f.reply(result({ outcome: 'saved' }));
    await started;
  });

  it('фокус, потерянный при открытии окна, возвращается в «Зачем?» (событие focus окна и повтор по таймеру)', async () => {
    const f = fake();
    const started = startPopup(f.env);
    await tick();
    ($(f.doc, 'why') as HTMLTextAreaElement).blur();
    expect(f.doc.activeElement).toBe(f.doc.body);
    f.doc.defaultView!.dispatchEvent(new f.doc.defaultView!.Event('focus'));
    expect(f.doc.activeElement?.id).toBe('why');
    ($(f.doc, 'why') as HTMLTextAreaElement).blur();
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(f.doc.activeElement?.id).toBe('why');
    // Пользователь сам ушёл на «Прочитать позже» — повтор фокус не уводит.
    ($(f.doc, 'read-later') as HTMLInputElement).focus();
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(f.doc.activeElement?.id).toBe('read-later');
    f.reply(result({ outcome: 'saved' }));
    await started;
  });

  it('неверный токен: «Страница не сохранена…», подсказка и фокус на настройках', async () => {
    const f = fake();
    const started = startPopup(f.env);
    await tick();
    f.reply(result({ outcome: 'error', reason: 'bad_token', recordId: null }));
    await started;
    expect(statusOf(f.doc)).toBe(BAD_TOKEN_TEXT);
    expect($(f.doc, 'note').textContent).toBe(BAD_TOKEN_NOTE);
    expect($(f.doc, 'note').hidden).toBe(false);
    expect($(f.doc, 'settings').hidden).toBe(false);
    expect(f.doc.activeElement?.id).toBe('settings');
  });

  it('неверный токен в очереди: «Ждёт в очереди…» и своя подсказка', async () => {
    const v = popupView(result({ outcome: 'error', reason: 'bad_token_queued', recordId: null }));
    expect(v.status).toBe(BAD_TOKEN_QUEUED_TEXT);
    expect(v.note).toBe(BAD_TOKEN_QUEUED_NOTE);
    expect(v.icon).toBe('!');
    expect(v.tone).toBe('danger');
  });

  it('очередь: «Сохранено на этом Mac» и строка про отправку', async () => {
    const v = popupView(result({ outcome: 'queued', recordId: null }));
    expect(v.status).toBe('Сохранено на этом Mac');
    expect(v.note).toBe('Отправлю в Workdesk, когда сервер запустится.');
    expect(v.icon).toBe('◷');
    expect(v.tone).toBe('queued');
  });

  it('ошибка: поля неактивны; setup: кнопка настроек; ссылка открывает запись', async () => {
    const err = fake();
    const s1 = startPopup(err.env);
    await tick();
    err.reply(result({ outcome: 'error', reason: 'restricted', recordId: null }));
    await s1;
    expect($(err.doc, 'why').disabled).toBe(true);
    expect($(err.doc, 'read-later').disabled).toBe(true);
    expect($(err.doc, 'why').hidden).toBe(true);
    expect($(err.doc, 'read-later').hidden).toBe(true);
    expect($(err.doc, 'why-field').hidden).toBe(true);
    expect($(err.doc, 'read-later-field').hidden).toBe(true);
    expect($(err.doc, 'settings').hidden).toBe(false);
    expect($(err.doc, 'open').hidden).toBe(true);
    expect($(err.doc, 'update').hidden).toBe(true);
    expect($(err.doc, 'page').hidden).toBe(true);
    expect($(err.doc, 'status-icon').textContent).toBe('!');

    const setup = fake();
    const s2 = startPopup(setup.env);
    await tick();
    setup.reply(result({ outcome: 'setup', recordId: null, serverUrl: null }));
    await s2;
    expect(statusOf(setup.doc)).toBe('Настройте Workdesk');
    $(setup.doc, 'settings').click();
    await tick();
    expect(setup.log).toContain('options');

    const saved = fake();
    const s3 = startPopup(saved.env);
    await tick();
    saved.reply(result({ outcome: 'saved', recordId: 'abc' }));
    await s3;
    $(saved.doc, 'open').click();
    await tick();
    expect(saved.log).toContain('tab:http://127.0.0.1:4791/r/abc');
  });
});

describe('сообщения фону', () => {
  it('проверка формы', () => {
    expect(parseMessage({ type: 'save', tabId: 1, windowId: 2, captureId: ID })).toEqual({ type: 'save', tabId: 1, windowId: 2, captureId: ID });
    expect(parseMessage({ type: 'save', tabId: '1', windowId: 2, captureId: ID })).toBeNull();
    expect(parseMessage({ type: 'meta', captureId: ID, why: null })).toEqual({ type: 'meta', captureId: ID, why: null });
    expect(parseMessage({ type: 'meta', captureId: ID, readLater: 'да' })).toBeNull();
    expect(parseMessage({ type: 'replace', captureId: 'x' })).toBeNull();
    expect(parseMessage({ type: 'flush' })).toEqual({ type: 'flush' });
    expect(parseMessage({ type: 'eval' })).toBeNull();
    expect(parseMessage(null)).toBeNull();
  });
});
