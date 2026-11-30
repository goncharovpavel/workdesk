import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { FeedResponse, FullRecord, ListItem, ProcessingResponse, StorageResponse } from '@workdesk/shared';
import type { FakeAi } from '../lib/fake-ai';
import { sleep } from '../lib/procs';
import { Browser, OPTIONS_URL, SCREENS, SERVER, TMP, api, captureByButton, log, until, type Checks } from './context';
import { setupOptions } from './gestures';
import { textOf, waitText } from './notes';
import type { ServerControl } from './queue';
import { allBooleans } from './types';

/**
 * Этап 9a: короткий список и группы, «Ищу…», клавиши, пустая выдача с фильтром, сохранение ответа AI,
 * новая карточка и заметка, счётчики и раздел «Плагин», окошко при ошибке и в очереди.
 * Сценарий последний: данные создаёт сам, чужие сценарии не трогает.
 */

const KEY = { ENTER: '\uE007', DOWN: '\uE015', UP: '\uE013', ESCAPE: '\uE00C' };

async function pressKey(b: Browser, value: string): Promise<void> {
  await b.m.send('WebDriver:PerformActions', {
    actions: [{ type: 'key', id: 'keyboard', actions: [{ type: 'keyDown', value }, { type: 'keyUp', value }] }],
  });
  await b.m.send('WebDriver:ReleaseActions');
}

async function waitProcessing(id: string, timeoutMs = 60_000): Promise<boolean> {
  return (
    (await until(async () => {
      const rec = await api<FullRecord>(`/api/records/${id}`).catch(() => null);
      return rec?.processing === 'done' ? true : null;
    }, timeoutMs, 300)) === true
  );
}

async function patch(id: string, body: { why?: string | null; readLater?: boolean }): Promise<void> {
  const res = await fetch(`${SERVER}/api/records/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`PATCH /api/records/${id}: HTTP ${res.status}`);
}

async function createNote(text: string, isPrivate = false): Promise<string> {
  const res = await fetch(`${SERVER}/api/notes`, {
    method: 'POST',
    headers: { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' },
    body: JSON.stringify({ text, private: isPrivate }),
  });
  if (res.status !== 201) throw new Error(`POST /api/notes: HTTP ${res.status}`);
  return ((await res.json()) as { id: string }).id;
}

async function feedAll(): Promise<ListItem[]> {
  const out: ListItem[] = [];
  let before: string | null = null;
  do {
    const q = new URLSearchParams({ limit: '100' });
    if (before) q.set('before', before);
    const page = await api<FeedResponse>(`/api/records?${q.toString()}`);
    out.push(...page.items);
    before = page.nextCursor;
  } while (before !== null);
  return out;
}

async function waitElement(b: Browser, selector: string, present = true, timeoutMs = 10_000): Promise<boolean> {
  return (
    (await until(async () => {
      const found = await b.content<boolean>(`return Boolean(document.querySelector(arguments[0]));`, [selector]);
      return found === present ? true : null;
    }, timeoutMs, 100)) === true
  );
}

async function waitTextPart(b: Browser, selector: string, part: string, timeoutMs = 10_000): Promise<boolean> {
  return (
    (await until(async () => {
      const text = await textOf(b, selector).catch(() => '');
      return text.includes(part) ? true : null;
    }, timeoutMs, 100)) === true
  );
}

/** Хвост строки записей: «обработано 23, в очереди 2, с ошибками 1»; части только положительные. */
function parseRecordsTail(tail: string): { ready: number; queued: number; failed: number } | null {
  const out = { ready: 0, queued: 0, failed: 0 };
  for (const part of tail.split(', ')) {
    const match = /^(обработано|в очереди|с ошибками) ([1-9]\d*)$/.exec(part);
    if (!match) return null;
    const value = Number(match[2]);
    if (match[1] === 'обработано') out.ready = value;
    else if (match[1] === 'в очереди') out.queued = value;
    else out.failed = value;
  }
  return out;
}

/**
 * Снимок окошка: панель расширения живёт в отдельном процессе, и обычный снимок её не содержит.
 * Копируем уже отрисованную страницу окошка (без скриптов) в файл и снимаем как обычную вкладку.
 */
async function screenshotPopup(b: Browser, file: string): Promise<string> {
  const html = await b.inExtension<string>(
    `const clone = popup.document.documentElement.cloneNode(true);
     clone.querySelectorAll('script').forEach((el) => el.remove());
     return '<!doctype html>' + clone.outerHTML;`,
  );
  const preview = path.join(TMP, 'screens', 'popup-preview.html');
  fs.mkdirSync(path.dirname(preview), { recursive: true });
  fs.writeFileSync(preview, html);
  const tab = await b.openTab(pathToFileURL(preview).href, 500);
  try {
    return await b.screenshotPage(file);
  } finally {
    await b.closeTab(tab);
  }
}

async function popupHiddenFields(b: Browser): Promise<{ why: boolean; readLater: boolean; settings: boolean; status: string }> {
  return b.inExtension(`const d = popup.document;
    const why = d.getElementById('why');
    const readLater = d.getElementById('read-later');
    const visible = (el) => !el.hidden && Boolean(el.offsetParent);
    return {
      why: !visible(why),
      readLater: !visible(readLater),
      settings: visible(d.getElementById('settings')),
      status: d.getElementById('status-text').textContent,
    };`);
}

export async function ux9aCheck(
  b: Browser,
  fake: FakeAi,
  control: ServerControl,
  token: string,
): Promise<{ ok: boolean; checks: Checks; screenshots: string[] }> {
  const checks: Checks = {};
  const screenshots: string[] = [];
  const originalRect = await b.m.send<{ x: number; y: number; width: number; height: number }>('WebDriver:GetWindowRect');
  // Снимки не должны зависеть от системной темы Mac: обычные — светлые, отдельный — тёмный.
  await b.chrome(`Services.prefs.setIntPref('layout.css.prefers-color-scheme.content-override', 1); return true;`);

  // Данные: статья с длинным пересказом, закладка без siteName (хост в строке сведений), заметка слева.
  const article = await captureByButton(b, 'fixture-ux9a-article', b.fx.url('article.html?variant=ux9a-long'));
  const bookmark = await captureByButton(b, 'fixture-ux9a-why', b.fx.url('short.html?variant=ux9a-why'));
  const removable = await captureByButton(b, 'fixture-ux9a-delete', b.fx.url('short.html?variant=ux9a-delete'));
  checks.saved = Boolean(article.recordId && bookmark.recordId && removable.recordId);
  if (!article.recordId || !bookmark.recordId || !removable.recordId) return { ok: false, checks, screenshots };
  checks.articleReady = await waitProcessing(article.recordId);
  checks.bookmarkReady = await waitProcessing(bookmark.recordId);
  const articleTitle = (await api<FullRecord>(`/api/records/${article.recordId}`)).title;
  const whyText = 'нужно для проверки списка';
  await patch(article.recordId, { why: whyText });
  const noteId = await createNote('Заметка для левой колонки\nПроверка одинаковой ширины.\n'.repeat(4));
  await b.m.send('WebDriver:SetWindowRect', { x: originalRect.x, y: originalRect.y, width: 1280, height: 900 });
  await sleep(450);

  // 1. Короткий список: две строки описания, «зачем», одна вертикаль у заметки и закладки; теги — в превью.
  const feed = await b.openTab(`${SERVER}/`, 1500);
  try {
    checks.feedItem = await waitElement(b, `#feed-item-${article.recordId}`);
    const layout = await b.content<{ desc: { client: number; line: number }; tags: number; why: string; thumb: { w: number; h: number }; noteX: number; bookX: number; noteGlyph: string; thumbX: number }>(
      `const id = arguments[0];
       const item = document.getElementById('feed-item-' + id);
       const snippet = item && item.querySelector('.snippet');
       const cs = snippet ? getComputedStyle(snippet) : null;
       const note = [...document.querySelectorAll('li.item[data-kind="note"]')][0];
       const thumb = item && item.querySelector('.thumb');
       const tRect = thumb ? thumb.getBoundingClientRect() : null;
       const noteThumb = note && note.querySelector('.thumb');
       return {
         desc: { client: snippet ? snippet.clientHeight : -1, line: cs ? parseFloat(cs.lineHeight) : -1 },
         tags: item ? item.querySelectorAll('.tag').length : -1,
         why: item && item.querySelector('.item-why') ? item.querySelector('.item-why').textContent : '',
         thumb: { w: tRect ? tRect.width : -1, h: tRect ? tRect.height : -1 },
         noteX: note ? note.querySelector('.body').getBoundingClientRect().x : -1,
         bookX: item ? item.querySelector('.body').getBoundingClientRect().x : -1,
         noteGlyph: noteThumb ? noteThumb.textContent.trim() : '',
         thumbX: tRect ? tRect.x : -1,
       };`,
      [article.recordId],
    );
    checks.descClamp = layout.desc.client > 0 && layout.desc.line > 0 && layout.desc.client <= layout.desc.line * 2 + 2;
    // В строке ленты тегов нет — они остаются в превью.
    checks.tagsMax3 = layout.tags === 0;
    checks.itemWhy = layout.why === `Зачем: ${whyText}`;
    checks.thumbSize = Math.round(layout.thumb.w) === 64 && Math.round(layout.thumb.h) === 48;
    checks.leftColumnSame = layout.noteX > 0 && Math.abs(layout.noteX - layout.bookX) <= 1 && Math.abs(layout.thumbX + 64 + 16 - layout.bookX) <= 2;
    checks.noteGlyph = layout.noteGlyph === '✎' || layout.noteGlyph === '❝';
    checks.whyInList = layout.why.includes(whyText);
    await b.content(`document.getElementById(arguments[0]).click(); return true;`, [`feed-item-${article.recordId}`]);
    checks.previewOpened = (await until(async () => ((await textOf(b, '.record-preview .preview-title')) === articleTitle ? true : null), 10_000, 100)) === true;
    const previewTags = await b.content<number>(`return document.querySelectorAll('.record-preview .tag').length;`);
    checks.previewTagsMax3 = previewTags >= 1 && previewTags <= 3;
  } finally {
    screenshots.push(await b.screenshotPage(path.join(SCREENS, '9a-feed.png')));
    await b.closeTab(feed);
  }

  // 2. Группы по дате в ленте; в поиске групп нет.
  const groupTab = await b.openTab(`${SERVER}/`, 1200);
  try {
    const groups = await b.content<string[]>(`return [...document.querySelectorAll('h2.feed-group')].map((h) => h.textContent);`);
    checks.todayGroup = groups.includes('Сегодня');
    checks.groupCount = groups.length;
  } finally {
    await b.closeTab(groupTab);
  }
  const searchTab = await b.openTab(`${SERVER}/?q=${encodeURIComponent('кеширование')}`, 1500);
  try {
    checks.searchResults = await waitElement(b, `#feed-item-${article.recordId}`);
    const groups = await b.content<number>(`return document.querySelectorAll('h2.feed-group').length;`);
    checks.searchNoGroups = groups === 0;
    screenshots.push(await b.screenshotPage(path.join(SCREENS, '9a-search.png')));
  } finally {
    await b.closeTab(searchTab);
  }

  // 3. «Ищу…»: задержка ответа поиска → старый список бледный и aria-busy, после ответа — новые результаты.
  const busyTab = await b.openTab(`${SERVER}/`, 1500);
  try {
    await b.content(`window.__wdFetch = window.fetch;
      window.fetch = (input, init) => {
        const url = typeof input === 'string' ? input : input.url;
        if (url.includes('/api/search')) {
          return new Promise((resolve, reject) => setTimeout(() => window.__wdFetch(input, init).then(resolve, reject), 1200));
        }
        return window.__wdFetch(input, init);
      };
      return true;`);
    const oldCount = await b.content<number>(`return document.querySelectorAll('li.item').length;`);
    await b.typeInto('input.search', 'кеширование');
    const during = await until(async () => {
      const state = await b.content<{ text: string; busy: string | null; opacity: string; items: number }>(
        `const list = document.querySelector('.list');
         return {
           text: document.querySelector('.search-state')?.textContent ?? '',
           busy: list ? list.getAttribute('aria-busy') : null,
           opacity: list ? getComputedStyle(list).opacity : '',
           items: document.querySelectorAll('li.item').length,
         };`,
      );
      return state.text === 'Ищу…' && state.busy === 'true' ? state : null;
    }, 5000, 100);
    checks.searchingState = during !== null;
    checks.oldListPale = during !== null && during.opacity === '0.45' && during.items === oldCount && oldCount > 0;
    const after = await until(async () => {
      const state = await b.content<{ busy: string | null; text: string; has: boolean }>(
        `const list = document.querySelector('.list');
         return {
           busy: list ? list.getAttribute('aria-busy') : null,
           text: document.querySelector('.search-state')?.textContent ?? '',
           has: Boolean(document.getElementById('feed-item-' + arguments[0])),
         };`,
        [article.recordId],
      );
      return state.has && state.busy === null && state.text === '' ? state : null;
    }, 15_000, 100);
    checks.searchDone = after !== null;
    await b.content(`window.fetch = window.__wdFetch; return true;`);
  } finally {
    await b.closeTab(busyTab);
  }

  // 4. Клавиши: /, ↓, Enter, Esc, n вне поля и n в поле поиска.
  const keysTab = await b.openTab(`${SERVER}/`, 1500);
  try {
    await b.content(`if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); return true;`);
    await pressKey(b, '/');
    const focus = await b.content<{ cls: string; selected: boolean }>(
      `const el = document.activeElement;
       return { cls: el ? el.className : '', selected: Boolean(el && el.selectionStart === 0 && el.selectionEnd === el.value.length) };`,
    );
    checks.slashFocus = focus.cls === 'search' && focus.selected;
    await b.typeInto('input.search', 'кеширование');
    await until(async () => ((await b.content<boolean>(`return Boolean(document.querySelector('.list:not(.loading) li.item'));`)) ? true : null), 15_000, 100);
    const expected = (await api<{ items: { id: string }[] }>(`/api/search?q=${encodeURIComponent('кеширование')}&limit=20`)).items[0]?.id ?? '';
    await pressKey(b, KEY.DOWN);
    const selected = await b.content<boolean>(`return Boolean(document.querySelector('li.item.selected[aria-selected="true"]'));`);
    checks.arrowSelects = selected;
    await pressKey(b, KEY.ENTER);
    checks.enterOpens = (await until(async () => ((await b.currentUrl()) === `${SERVER}/r/${expected}` ? true : null), 10_000, 100)) === true;
    checks.openedFirst = (await b.currentUrl()) === `${SERVER}/r/${expected}`;
  } finally {
    await b.closeTab(keysTab);
  }

  const escTab = await b.openTab(`${SERVER}/?q=${encodeURIComponent('кеширование')}`, 1500);
  try {
    await b.clickElement('input.search');
    await pressKey(b, KEY.ESCAPE);
    checks.escClears = (await until(async () => ((await b.content<string>(`return document.querySelector('input.search')?.value ?? '';`)) === '' ? true : null), 5_000, 100)) === true;
    checks.escUrl = (await until(async () => ((await b.currentUrl()) === `${SERVER}/` ? true : null), 5_000, 100)) === true;
  } finally {
    await b.closeTab(escTab);
  }

  const nTab = await b.openTab(`${SERVER}/`, 1000);
  try {
    await b.content(`if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); return true;`);
    await pressKey(b, 'n');
    checks.nOpensNote = (await until(async () => ((await b.currentUrl()).endsWith('/n/new') ? true : null), 5_000, 100)) === true;
  } finally {
    await b.closeTab(nTab);
  }

  const nInputTab = await b.openTab(`${SERVER}/`, 1000);
  try {
    await b.clickElement('input.search');
    await pressKey(b, 'n');
    await sleep(300);
    const value = await b.content<string>(`return document.querySelector('input.search')?.value ?? '';`);
    checks.nStaysInInput = value === 'n' && !(await b.currentUrl()).endsWith('/n/new');
  } finally {
    await b.closeTab(nInputTab);
  }

  // 5. Пустая выдача с фильтром: текст про раздел и «Искать во всех» сбрасывает только фильтр.
  const emptyTab = await b.openTab(`${SERVER}/?q=${encodeURIComponent('квазар гиперболоид')}&f=article`, 1500);
  try {
    checks.emptyFilterText = await waitTextPart(b, 'p.hint', 'Ничего не нашлось в разделе «Статьи».');
    await b.clickElement('button.all-search');
    checks.emptyNoFilterText = await waitTextPart(b, 'p.hint', 'Ничего не нашлось. Попробуйте короче или другими словами.');
    checks.queryKept = (await b.content<string>(`return document.querySelector('input.search')?.value ?? '';`)) === 'квазар гиперболоид';
    checks.filterReset = (await textOf(b, '.filter.active')) === 'Все';
    const url = await b.currentUrl();
    checks.filterUrlReset = url.includes('q=') && !url.includes('f=');
  } finally {
    await b.closeTab(emptyTab);
  }

  // 6. Ответ AI с списком, сохранение после перехода по цитате, «Скопировать» и «Закрыть».
  const question = 'список кеширование ответов сервера';
  const beforeAsk = fake.requests.length;
  const askTab = await b.openTab(`${SERVER}/?q=${encodeURIComponent(question)}`, 1200);
  const askUrl = await b.currentUrl();
  try {
    await b.clickElement('.ask-button');
    checks.askDone = (await until(async () => ((await b.content<string>(`return document.querySelector('.ask-panel')?.getAttribute('data-phase') ?? '';`)) === 'done' ? true : null), 30_000, 100)) === true;
    // Число ask-вызовов фиксируем до перехода по цитате: возврат не должен добавить ни одного.
    const requestsAtAnswer = fake.requests.length;
    checks.askOneCall = requestsAtAnswer > beforeAsk;
    const list = await b.content<{ lis: number; cite: boolean; text: string }>(
      `const lis = [...document.querySelectorAll('.ask-answer ul.ask-list > li')];
       return { lis: lis.length, cite: Boolean(lis[0]?.querySelector('a.cite')), text: lis.map((li) => li.textContent).join(' | ') };`,
    );
    checks.askList = list.lis >= 2 && list.cite;
    screenshots.push(await b.screenshotPage(path.join(SCREENS, '9a-ask.png')));
    await b.clickElement('.ask-answer a.cite');
    checks.citeOpensCard = (await until(async () => (/\/r\/[A-Za-z0-9_-]+$/.test(await b.currentUrl()) ? true : null), 10_000, 100)) === true;
    checks.backLabel = (await textOf(b, 'a.back')) === '← Назад';
    await b.clickElement('a.back');
    checks.backReturns = (await until(async () => ((await b.currentUrl()) === askUrl ? true : null), 10_000, 100)) === true;
    checks.askRestored = await waitElement(b, '.ask-panel[data-phase="done"]');
    const restored = await b.content<{ text: string; list: number }>(
      `return { text: document.querySelector('.ask-answer')?.textContent ?? '', list: document.querySelectorAll('.ask-answer ul.ask-list > li').length };`,
    );
    checks.askTextKept = restored.text.includes('Первая запись') && restored.list >= 2;
    await sleep(600);
    checks.askNoSecondRequest = fake.requests.length === requestsAtAnswer;
    await b.clickElement('.ask-copy');
    checks.copied = (await until(async () => ((await textOf(b, '.ask-copy')) === 'Скопировано' ? true : null), 3_000, 100)) === true;
    await b.clickElement('.ask-close');
    checks.askClosed = await waitElement(b, '.ask-panel', false, 3000);
  } finally {
    await b.closeTab(askTab);
  }

  // 7. Карточка: строка сведений, нет dl.facts, «Похожие» до текста, меню «Удалить», «Зачем».
  const cardTab = await b.openTab(`${SERVER}/r/${bookmark.recordId}`, 1500);
  try {
    const card = await b.content<{
      facts: boolean;
      pageTypeText: boolean;
      meta: string;
      similarBeforeText: boolean;
      menu: boolean;
      firstAction: { tag: string; cls: string; text: string; href: string | null; target: string | null; rel: string | null };
      marks: number;
      marksWrap: boolean;
      readDone: boolean;
    }>(
      `const similar = document.querySelector('.similar');
       const text = document.querySelector('article.text');
       const first = document.querySelector('.record-actions')?.firstElementChild;
       return {
         facts: Boolean(document.querySelector('dl.facts')),
         pageTypeText: (document.body.textContent || '').includes('Тип страницы'),
         meta: document.querySelector('.record-meta')?.textContent ?? '',
         similarBeforeText: Boolean(similar && text && (similar.compareDocumentPosition(text) & Node.DOCUMENT_POSITION_FOLLOWING)),
         menu: Boolean(document.querySelector('button.menu-toggle[aria-haspopup="menu"][aria-label="Ещё"]')),
         firstAction: first
           ? { tag: first.tagName, cls: first.className, text: (first.textContent || '').trim(), href: first.getAttribute('href'), target: first.getAttribute('target'), rel: first.getAttribute('rel') }
           : { tag: 'нет', cls: '', text: '', href: null, target: null, rel: null },
         marks: document.querySelectorAll('.record-intro .marks, .record-intro .mark').length,
         marksWrap: Boolean(document.querySelector('.record-intro .marks')),
         readDone: [...document.querySelectorAll('button')].some((el) => (el.textContent || '').trim() === 'Прочитано'),
       };`,
    );
    checks.noFacts = card.facts === false;
    checks.noPageType = card.pageTypeText === false;
    checks.metaHost = card.meta.includes(new URL(b.fx.origin).hostname);
    checks.metaOriginal =
      !card.meta.includes('Открыть оригинал') &&
      card.firstAction.tag === 'A' &&
      card.firstAction.cls === 'record-original' &&
      card.firstAction.text === 'Открыть оригинал ↗' &&
      card.firstAction.target === '_blank' &&
      (card.firstAction.rel ?? '').includes('noopener') &&
      (card.firstAction.rel ?? '').includes('noreferrer') &&
      card.firstAction.href !== null &&
      new URL(card.firstAction.href).href === new URL(bookmark.url).href;
    checks.originalHref = card.firstAction.href ?? '';
    checks.noMarks = card.marks === 0 && !card.marksWrap;
    checks.noReadDone = card.readDone === false;
    checks.similarBeforeText = card.similarBeforeText;
    checks.menuButton = card.menu;
    // «Зачем»: пусто → кнопка → поле → Enter → «Сохранено»; после перезагрузки текст на месте.
    checks.whyAdd = (await textOf(b, '.why-add')) === '+ Зачем сохранил';
    await b.clickElement('.why-add');
    checks.whyFocus = await b.content<boolean>(`return document.activeElement === document.querySelector('input.why-input');`);
    await b.typeInto('input.why-input', 'проверка зачем в карточке');
    await pressKey(b, KEY.ENTER);
    checks.whySaved = await waitText(b, '.field-status', 'Сохранено');
    await b.reload(1200);
    checks.whyFilled = await waitTextPart(b, '.why-filled', 'Зачем: проверка зачем в карточке');
  } finally {
    screenshots.push(await b.screenshotPage(path.join(SCREENS, '9a-card.png')));
    await b.closeTab(cardTab);
  }

  const deleteTab = await b.openTab(`${SERVER}/r/${removable.recordId}`, 1200);
  try {
    await b.clickElement('button.menu-toggle');
    checks.menuOpen = await waitElement(b, '.menu-popup[role="menu"]');
    await b.clickElement('.menu-item.danger');
    checks.deleteConfirm = await b.acceptAlert();
    const gone = await until(async () => {
      try {
        await api(`/api/records/${removable.recordId}`);
        return null;
      } catch (err) {
        return String(err).includes('404') ? true : null;
      }
    }, 8_000, 200);
    checks.deleted = gone === true;
    checks.deleteUrl = (await until(async () => ((await b.currentUrl()) === `${SERVER}/` ? true : null), 5000, 100)) === true;
  } finally {
    await b.closeTab(deleteTab);
  }

  // 8. Заметка: «Приватная» до поля, поле растёт, приватный текст не уходит AI.
  const noteTab = await b.openTab(`${SERVER}/n/new`, 1000);
  try {
    screenshots.push(await b.screenshotPage(path.join(SCREENS, '9a-note-new.png')));
    const order = await b.content<boolean>(
      `const p = document.querySelector('label.private');
       const t = document.querySelector('textarea.note-text');
       return Boolean(p && t && (p.compareDocumentPosition(t) & Node.DOCUMENT_POSITION_FOLLOWING));`,
    );
    checks.privateBeforeText = order;
    const initialHeight = await b.content<number>(`return document.querySelector('textarea.note-text').clientHeight;`);
    const lines = Array.from({ length: 30 }, (_, i) => `Строка ${i + 1} для проверки роста поля.`).join('\n');
    await b.content(
      `const ta = document.querySelector('textarea.note-text');
       const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
       set.call(ta, arguments[0]); ta.dispatchEvent(new Event('input', { bubbles: true }));`,
      [lines],
    );
    await sleep(300);
    const grownHeight = await b.content<number>(`return document.querySelector('textarea.note-text').clientHeight;`);
    checks.textareaGrows = grownHeight > initialHeight;
  } finally {
    await b.closeTab(noteTab);
  }

  // Отдельная новая заметка: «Приватная» включается до первого символа, первая запись сразу приватная.
  const canary = `UX9A-PRIVATE-${Date.now().toString(36)}`;
  const before = fake.requests.length;
  const privateTab = await b.openTab(`${SERVER}/n/new`, 1000);
  try {
    await b.clickElement('label.private input');
    checks.privateCheckedFirst = await b.content<boolean>(`return document.querySelector('label.private input')?.checked === true;`);
    await b.content(
      `const ta = document.querySelector('textarea.note-text');
       const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
       set.call(ta, arguments[0]); ta.dispatchEvent(new Event('input', { bubbles: true }));`,
      [`Приватная проверка\n${canary}. ${'Приватный текст не должен уйти AI. '.repeat(10)}`],
    );
    checks.privateSaved = await waitText(b, '.autosave', 'Сохранено');
    const privateId = /\/r\/([A-Za-z0-9_-]+)$/.exec(await b.currentUrl())?.[1] ?? '';
    const firstRecord = privateId ? await api<FullRecord>(`/api/records/${privateId}`) : null;
    checks.privateFirstRecord = firstRecord?.kind === 'note' && firstRecord.private === true;
  } finally {
    await b.closeTab(privateTab);
  }

  // Контрольная обычная заметка создаётся позже и обрабатывается AI: по её готовности проверяем журнал.
  const controlMarker = `UX9A-CONTROL-${Date.now().toString(36)}`;
  const controlId = await createNote(`Контрольная заметка ${controlMarker}\n${'Обычный текст для контрольной обработки AI. '.repeat(8)}`);
  checks.controlReady = await waitProcessing(controlId);
  const journal = fake.requests.slice(before).map((r) => JSON.stringify(r));
  checks.controlInAi = journal.some((body) => body.includes(controlMarker));
  checks.privateNotToAi = journal.every((body) => !body.includes(canary));

  const publicNote = await createNote('Обычная заметка для поздней приватности\nКороткий текст.');
  const lateTab = await b.openTab(`${SERVER}/r/${publicNote}`, 1200);
  try {
    await b.clickElement('label.private input');
    checks.privateLate = await waitText(b, '.private-late', 'Успели: AI этот текст не получал.');
  } finally {
    await b.closeTab(lateTab);
  }

  // 9. Настройки: одна строка по записям и раздел «Плагин» без токена.
  const records = await feedAll();
  const bookmarks = records.filter((r) => r.kind === 'bookmark').length;
  const notes = records.filter((r) => r.kind === 'note').length;
  // /api/storage кэширует счётчики на 30 с; ждём ответ с нашими числами, иначе строка будет без скобок.
  const freshStorage = await until(async () => {
    const value = await api<StorageResponse>('/api/storage').catch(() => null);
    return value && value.records.bookmarks === bookmarks && value.records.notes === notes ? value : null;
  }, 60_000, 1000);
  checks.storageFresh = freshStorage !== null;
  const processing = await api<ProcessingResponse>('/api/processing');
  const settingsTab = await b.openTab(`${SERVER}/settings`, 1500);
  try {
    checks.recordsLine = await waitElement(b, '.records-count');
    const line = await until(async () => {
      const text = (await textOf(b, '.records-count')).trim();
      return text.includes('(') ? text : null;
    }, 15_000, 200);
    checks.recordsLineTextValue = line ?? '';
    const parsed = /^(\d+) (?:запись|записи|записей) \((\d+) (?:закладка|закладки|закладок), (\d+) (?:заметка|заметки|заметок)\)(, все обработаны|: (.+))$/.exec(line ?? '');
    checks.recordsLineText =
      parsed !== null &&
      Number(parsed[1]) === records.length &&
      Number(parsed[1]) === processing.records.total &&
      Number(parsed[2]) === bookmarks &&
      Number(parsed[3]) === notes;
    if (parsed && parsed[4] === ', все обработаны') {
      // Показанная ветка «все обработаны» должна совпадать с API: очереди и ошибок нет.
      checks.recordsAllDone = processing.records.queued === 0 && processing.records.failed === 0;
      checks.recordsCounts = true;
      checks.recordsSum = processing.records.ready === processing.records.total;
    } else if (parsed) {
      // Ветка с очередью/ошибками: части только положительные, числа и сумма — с API.
      const parts = parseRecordsTail(parsed[5] ?? '');
      checks.recordsAllDone = processing.records.queued > 0 || processing.records.failed > 0;
      checks.recordsPositive = parts !== null;
      checks.recordsCounts =
        parts !== null && parts.ready === processing.records.ready && parts.queued === processing.records.queued && parts.failed === processing.records.failed;
      checks.recordsSum = parts !== null && parts.ready + parts.queued + parts.failed === Number(parsed[1]);
    } else {
      checks.recordsAllDone = false;
      checks.recordsPositive = false;
      checks.recordsCounts = false;
      checks.recordsSum = false;
    }
    const plugin = await textOf(b, '.settings-plugin');
    const pageHtml = await b.content<string>(`return document.documentElement.outerHTML;`);
    const config = JSON.parse(fs.readFileSync(path.join(TMP, 'home', 'config.json'), 'utf8')) as { token?: string };
    checks.pluginSection = plugin.includes('Адрес сервера:') && plugin.includes(SERVER) && plugin.includes('Токен — поле "token" в');
    checks.pluginVersion = /Версия плагина: \d+\.\d+\.\d+ \(запрос/.test(plugin) && !plugin.includes('перезагрузите');
    checks.pluginNoToken = typeof config.token === 'string' && config.token !== '' && !pageHtml.includes(config.token);
    await b.content(`document.querySelector('.settings-plugin')?.scrollIntoView({ block: 'end' }); return true;`);
    await sleep(300);
    screenshots.push(await b.screenshotPage(path.join(SCREENS, '9a-settings.png')));
  } finally {
    await b.closeTab(settingsTab);
  }

  // 10. Окошко плагина: при неверном токене полей нет, при остановленном сервере — текст очереди.
  await setupOptions(b, 'bad-token');
  const errorTab = await b.openTab(b.fx.url('short.html?variant=ux9a-popup-error'), 600);
  try {
    await b.clickButton();
    await b.waitPopup(20_000);
    const hidden = await popupHiddenFields(b);
    checks.popupErrorHidden = hidden.why === true && hidden.readLater === true;
    checks.popupErrorSettings = hidden.settings === true;
    checks.popupErrorStatus = hidden.status.startsWith('Ждёт в очереди: неверный токен');
    screenshots.push(await screenshotPopup(b, path.join(SCREENS, '9a-popup-error.png')));
  } finally {
    await b.closePopup().catch(() => undefined);
    await b.closeTab(errorTab);
  }
  await setupOptions(b, token);

  await control.stop();
  const queuedTab = await b.openTab(b.fx.url('short.html?variant=ux9a-queued'), 600);
  try {
    const t0 = Date.now();
    await b.clickButton();
    await b.waitBadge(t0, 20_000);
    const popup = await b.waitPopup(20_000);
    checks.popupQueued = popup.status === 'Сохранено на этом Mac';
    checks.popupQueuedFields = popup.fieldsEnabled === true;
  } finally {
    await b.closePopup().catch(() => undefined);
    await b.closeTab(queuedTab);
    await control.start();
  }

  // 10a. Настройки плагина: подсказка про токен и тёмная тема в цвет окошка.
  const optionsTab = await b.openTab(OPTIONS_URL, 800);
  try {
    checks.optionsHint =
      (await textOf(b, '.hint')) === 'Токен — поле "token" в ~/Workdesk/config.json (или в config.json вашей папки Workdesk).';
    await b.chrome(`Services.prefs.setIntPref('layout.css.prefers-color-scheme.content-override', 0); return true;`);
    await b.reload(600);
    const colors = await b.content<{ bg: string; fg: string }>(
      `const cs = getComputedStyle(document.body); return { bg: cs.backgroundColor, fg: cs.color };`,
    );
    checks.optionsDark = colors.bg === 'rgb(20, 26, 33)' && colors.fg === 'rgb(220, 227, 234)';
    await b.chrome(`Services.prefs.setIntPref('layout.css.prefers-color-scheme.content-override', 1); return true;`);
  } finally {
    await b.chrome(`Services.prefs.setIntPref('layout.css.prefers-color-scheme.content-override', 1); return true;`).catch(() => undefined);
    await b.closeTab(optionsTab);
  }

  // 11. Тёмная тема и ширина 500: отдельные снимки, без изменений у пользователя.
  await b.chrome(`Services.prefs.setIntPref('layout.css.prefers-color-scheme.content-override', 0); return true;`);
  const darkTab = await b.openTab(`${SERVER}/`, 1500);
  try {
    screenshots.push(await b.screenshotPage(path.join(SCREENS, '9a-feed-dark.png')));
  } finally {
    await b.closeTab(darkTab);
    await b.chrome(`Services.prefs.setIntPref('layout.css.prefers-color-scheme.content-override', 1); return true;`);
  }

  const rect = await b.m.send<{ x: number; y: number; width: number; height: number }>('WebDriver:GetWindowRect');
  const narrow = await b.openTab(`${SERVER}/r/${article.recordId}`, 1200);
  try {
    await b.m.send('WebDriver:SetWindowRect', { x: rect.x, y: rect.y, width: 500, height: 900 });
    await sleep(500);
    const fits = await b.content<boolean>(
      `const main = document.querySelector('main');
       const els = [...document.querySelectorAll('.record-meta, .record-actions, .why-add, .why-filled')];
       return els.length > 0 && els.every((el) => el.getBoundingClientRect().right <= main.getBoundingClientRect().right + 1);`,
    );
    checks.narrowFits = fits;
    screenshots.push(await b.screenshotPage(path.join(SCREENS, '9a-card-500.png')));
  } finally {
    await b.m.send('WebDriver:SetWindowRect', { x: rect.x, y: rect.y, width: rect.width, height: rect.height });
    await b.closeTab(narrow);
  }
  await b.chrome(`Services.prefs.clearUserPref('layout.css.prefers-color-scheme.content-override'); return true;`).catch(() => undefined);
  await b.m.send('WebDriver:SetWindowRect', originalRect);
  await sleep(300);

  const ok = allBooleans(checks);
  log(`этап 9a: ${JSON.stringify(checks)}`);
  return { ok, checks, screenshots };
}
