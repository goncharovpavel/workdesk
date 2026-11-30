import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { FeedResponse, FullRecord, ListItem } from '@workdesk/shared';
import { sleep } from '../lib/procs';
import { Browser, OPTIONS_URL, SCREENS, SERVER, TMP, api, captureByButton, log, until, type Checks } from './context';
import { setupOptions } from './gestures';
import { textOf, waitText } from './notes';
import { point, selectChildren } from './selection';
import { allBooleans } from './types';

/**
 * Этап 9b: шрифты из бандла, цвета, две колонки на главной (ответ AI и превью), две колонки карточки,
 * один редактор заметки, отсутствие анимации при prefers-reduced-motion, снимки.
 * Сценарий последний: данные создаёт сам, чужие сценарии не трогает.
 */

const KEY = { ENTER: '\uE007', DOWN: '\uE015', UP: '\uE013', ESCAPE: '\uE00C' };
const LONG_QUESTION = 'длинный ответ про кеширование ответов сервера';
const PAPER = 'rgb(243, 245, 247)';
const INK = 'rgb(29, 39, 51)';
const MARKER = 'rgb(232, 245, 90)';
const MATCH = 'rgb(255, 184, 212)';
const ACTION = 'rgb(47, 75, 216)';

type Rect = { left: number; top: number; right: number; bottom: number; width: number; height: number };
type WindowRect = { x: number; y: number; width: number; height: number };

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

async function createNote(text: string): Promise<string> {
  const res = await fetch(`${SERVER}/api/notes`, {
    method: 'POST',
    headers: { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' },
    body: JSON.stringify({ text, private: false }),
  });
  if (res.status !== 201) throw new Error(`POST /api/notes: HTTP ${res.status}`);
  return ((await res.json()) as { id: string }).id;
}

async function patchWhy(id: string, why: string): Promise<void> {
  const res = await fetch(`${SERVER}/api/records/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' },
    body: JSON.stringify({ why }),
  });
  if (!res.ok) throw new Error(`PATCH /api/records/${id}: HTTP ${res.status}`);
}

async function feedPage(limit = 30): Promise<FeedResponse> {
  return api<FeedResponse>(`/api/records?limit=${limit}`);
}

async function waitElement(b: Browser, selector: string, present = true, timeoutMs = 10_000): Promise<boolean> {
  return (
    (await until(async () => {
      const found = await b.content<boolean>(`return Boolean(document.querySelector(arguments[0]));`, [selector]);
      return found === present ? true : null;
    }, timeoutMs, 100)) === true
  );
}

async function setWidth(b: Browser, width: number, height = 900): Promise<WindowRect> {
  const rect = await b.m.send<WindowRect>('WebDriver:GetWindowRect');
  await b.m.send('WebDriver:SetWindowRect', { x: rect.x, y: rect.y, width, height });
  await sleep(450);
  return rect;
}

async function restoreWidth(b: Browser, rect: WindowRect): Promise<void> {
  await b.m.send('WebDriver:SetWindowRect', rect);
  await sleep(300);
}

async function waitPreviewTitle(b: Browser, title: string, timeoutMs = 10_000): Promise<boolean> {
  return (
    (await until(async () => {
      const t = await textOf(b, '.record-preview .preview-title').catch(() => '');
      return t === title ? true : null;
    }, timeoutMs, 100)) === true
  );
}

/** Ждёт `document.fonts.ready` и грань нужного семейства со статусом loaded. */
async function fontFaceLoaded(b: Browser, family: string, timeoutMs = 15_000): Promise<boolean> {
  await b.content(`return Promise.resolve(document.fonts.ready).then(() => true);`).catch(() => undefined);
  return (
    (await until(async () => {
      const faces = await b.content<{ family: string; status: string }[]>(
        `return [...document.fonts].map((f) => ({ family: f.family, status: f.status }));`,
      );
      return faces.some((f) => f.family.includes(family) && f.status === 'loaded') ? true : null;
    }, timeoutMs, 200)) === true
  );
}

/** Все сетевые запросы страницы — только на свой сервер. */
async function checkResources(b: Browser): Promise<{ ok: boolean; count: number; bad: string[] }> {
  const urls = await b.content<string[]>(`return performance.getEntriesByType('resource').map((e) => e.name).filter((n) => /^https?:/.test(n));`);
  const bad = urls.filter((u) => new URL(u).origin !== SERVER);
  return { ok: urls.length > 0 && bad.length === 0, count: urls.length, bad: bad.slice(0, 3) };
}

/** Снимок окошка: панель расширения живёт отдельно, копируем уже отрисованную страницу без скриптов. */
async function screenshotPopup(b: Browser, file: string): Promise<string> {
  const html = await b.inExtension<string>(
    `const clone = popup.document.documentElement.cloneNode(true);
     clone.querySelectorAll('script').forEach((el) => el.remove());
     return '<!doctype html>' + clone.outerHTML;`,
  );
  const preview = path.join(TMP, 'screens', 'popup-preview-9b.html');
  fs.mkdirSync(path.dirname(preview), { recursive: true });
  fs.writeFileSync(preview, html);
  const tab = await b.openTab(pathToFileURL(preview).href, 500);
  try {
    return await b.screenshotPage(file);
  } finally {
    await b.closeTab(tab);
  }
}

async function selectionNote(): Promise<FullRecord | null> {
  const feed = await api<FeedResponse>('/api/records?filter=notes&limit=100');
  const item = feed.items.find((i) => i.noteSource === 'selection');
  return item ? api<FullRecord>(`/api/records/${item.id}`) : null;
}

/** Заметка из выделения для проверки видимого h1: берём готовую или создаём через меню фикстуры. */
async function ensureSelectionNote(b: Browser): Promise<FullRecord | null> {
  const existing = await selectionNote();
  if (existing) return existing;
  const before = new Set((await api<FeedResponse>('/api/records?filter=notes&limit=100')).items.map((i) => i.id));
  const tab = await b.openTab(b.fx.url('selection.html'), 1200);
  try {
    await selectChildren(b, '#p1');
    const [x, y] = await point(b, '#p1');
    const t0 = Date.now();
    await b.contextMenuItem('Запомнить выделенное', x, y);
    await b.waitBadge(t0, 20_000);
    return await until(async () => {
      const feed = await api<FeedResponse>('/api/records?filter=notes&limit=100');
      const fresh = feed.items.find((i) => !before.has(i.id) && i.noteSource === 'selection');
      return fresh ? api<FullRecord>(`/api/records/${fresh.id}`) : null;
    }, 20_000, 300);
  } finally {
    await b.closeTab(tab);
  }
}

export async function ux9bCheck(b: Browser, token: string): Promise<{ ok: boolean; checks: Checks; screenshots: string[] }> {
  const checks: Checks = {};
  const screenshots: string[] = [];
  const originalRect = await b.m.send<WindowRect>('WebDriver:GetWindowRect');
  // Снимки не зависят от системной темы Mac: обычные — светлые, отдельные — тёмные.
  await b.chrome(`Services.prefs.setIntPref('layout.css.prefers-color-scheme.content-override', 1); return true;`);
  await setWidth(b, 1280);

  // Данные: статья с текстом и миниатюрой, вторая закладка и три заметки про кеширование для источников ответа.
  const article = await captureByButton(b, 'fixture-ux9b-article', b.fx.url('article.html?variant=ux9b'));
  const second = await captureByButton(b, 'fixture-ux9b-second', b.fx.url('short.html?variant=ux9b'));
  checks.saved = Boolean(article.recordId && second.recordId);
  if (!article.recordId || !second.recordId) return { ok: false, checks, screenshots };
  checks.articleReady = await waitProcessing(article.recordId);
  checks.secondReady = await waitProcessing(second.recordId);
  const noteIds: string[] = [];
  for (let i = 1; i <= 3; i += 1) {
    noteIds.push(
      await createNote(
        `Кеширование ответов сервера ${i}\nЗаголовки Cache-Control и ETag помогают держать свежесть данных. ` +
          `Эта заметка про кеширование ответов сервера номер ${i}. `.repeat(2),
      ),
    );
  }
  for (const id of noteIds) await waitProcessing(id);
  checks.notesReady = noteIds.length === 3;
  const whyPage = await captureByButton(b, 'fixture-ux9b-why', b.fx.url('landing.html?variant=ux9b-why'));
  checks.whySaved = Boolean(whyPage.recordId);
  if (whyPage.recordId) await patchWhy(whyPage.recordId, 'нужно для проверки списка');
  await b.chrome(`Services.prefs.setIntPref('layout.css.prefers-color-scheme.content-override', 1); return true;`);

  // 1. Шрифты из бандла и только свои запросы страницы: главная, карточка, главная с превью.
  const feedTab = await b.openTab(`${SERVER}/`, 1500);
  try {
    checks.golosFont = await fontFaceLoaded(b, 'Golos Text');
    await waitElement(b, `#feed-item-${whyPage.recordId}`);
    const why = await b.content<{ has: boolean; width: number; row: number }>(
      `const el = document.querySelector('li.item .item-why');
       if (!el) return { has: false, width: -1, row: -1 };
       const row = el.closest('li.item').getBoundingClientRect();
       return { has: true, width: el.getBoundingClientRect().width, row: row.width };`,
    );
    checks.whyFitContent = why.has && why.width < why.row - 100;
    const resources = await checkResources(b);
    checks.localResources = resources.ok;
    checks.localResourcesMain = resources.ok;
    checks.resourceCount = resources.count;
    if (resources.bad.length > 0) checks.resourceBad = resources.bad.join(' ');
    screenshots.push(await b.screenshotPage(path.join(SCREENS, '9b-feed-1280.png')));
  } finally {
    await b.closeTab(feedTab);
  }
  const cardFontTab = await b.openTab(`${SERVER}/r/${article.recordId}`, 1500);
  try {
    checks.literataFont = await fontFaceLoaded(b, 'Literata');
    const family = await b.content<string>(`return getComputedStyle(document.querySelector('article.text')).fontFamily;`);
    checks.literataText = family.startsWith('Literata');
    checks.textFamily = family;
    const resources = await checkResources(b);
    checks.localResourcesCard = resources.ok;
    checks.cardResourceCount = resources.count;
  } finally {
    await b.closeTab(cardFontTab);
  }

  // 2. Цвета: бумага, маркер у совпадений и активного фильтра, заголовок записи — не синий.
  const colorTab = await b.openTab(`${SERVER}/?q=${encodeURIComponent('кеширование')}`, 1500);
  try {
    await waitElement(b, 'mark');
    checks.markAnimation = (await b.content<string>(`return getComputedStyle(document.querySelector('mark')).animationName;`)) === 'marker-sweep';
    // Дать анимации закончиться: в начале ключевых кадров фон прозрачный, сплошной маркер — в конце.
    await sleep(450);
    const colors = await b.content<{ body: string; mark: string; active: string; decoration: string; title: string; underline: string; weight: string }>(
      `const active = document.querySelector('.filter.active');
       const cs = active ? getComputedStyle(active) : null;
       const title = document.querySelector('li.item a.title');
       return {
         body: getComputedStyle(document.body).backgroundColor,
         mark: (() => { const m = document.querySelector('mark'); return m ? getComputedStyle(m).backgroundColor : ''; })(),
         active: cs ? cs.backgroundColor : '',
         decoration: cs ? cs.textDecorationLine : '',
         underline: cs ? cs.textDecorationThickness : '',
         weight: cs ? cs.fontWeight : '',
         title: title ? getComputedStyle(title).color : '',
       };`,
    );
    checks.paperBody = colors.body === PAPER;
    checks.markerHighlight = colors.mark === MATCH;
    checks.markerNotMarker = colors.mark !== MARKER;
    // Активный фильтр — жирный с подчёркиванием, без жёлтого маркера.
    checks.activeFilterPlain = colors.active === 'rgba(0, 0, 0, 0)' || colors.active === 'transparent';
    checks.activeFilterWeight = Number.parseInt(colors.weight, 10) >= 600;
    checks.activeFilterUnderline = colors.decoration.includes('underline');
    checks.titleNotAction = colors.title !== ACTION;
    checks.titleInk = colors.title === INK;
  } finally {
    await b.closeTab(colorTab);
  }

  // 3. Ответ в основной колонке над выдачей на 1280 и 1000; строка ответа ≤ 75 знаков на 1280.
  const askTab = await b.openTab(`${SERVER}/?q=${encodeURIComponent(LONG_QUESTION)}`, 1500);
  try {
    await b.clickElement('.ask-button');
    const done = await until(async () => ((await b.content<string>(`return document.querySelector('.ask-panel')?.getAttribute('data-phase') ?? '';`)) === 'done' ? true : null), 40_000, 100);
    checks.askDone = done === true;
    const collapsed = await b.content<{ toggle: string; list: boolean; inMain: boolean }>(
      `const panel = document.querySelector('.ask-panel');
       return {
         toggle: document.querySelector('.feed-toggle')?.textContent?.trim() ?? '',
         list: Boolean(document.querySelector('.list')),
         inMain: Boolean(panel && panel.closest('.feed-main')),
       };`,
    );
    checks.askInMain = collapsed.inMain;
    checks.askCollapsed = /^Совпадения \(\d+\) — показать$/.test(collapsed.toggle) && !collapsed.list;
    await b.clickElement('.feed-toggle');
    checks.askExpanded = (await until(async () => ((await b.content<boolean>(`const t = document.querySelector('.feed-toggle')?.textContent?.trim() ?? ''; return / — скрыть$/.test(t) && Boolean(document.querySelector('.list'));`)) ? true : null), 5000, 100)) === true;
    const wide = await b.content<{ answer: Rect; list: Rect; phase: string }>(
      `const a = document.querySelector('.ask-answer').getBoundingClientRect();
       const l = document.querySelector('.list').getBoundingClientRect();
       return { answer: { left: a.left, top: a.top, right: a.right, bottom: a.bottom, width: a.width, height: a.height },
                list: { left: l.left, top: l.top, right: l.right, bottom: l.bottom, width: l.width, height: l.height },
                phase: document.querySelector('.ask-panel').getAttribute('data-phase') };`,
    );
    checks.askAboveList1280 = wide.answer.bottom <= wide.list.top;
    const cites = await b.content<{ count: number; bg: string; color: string }>(
      `const items = [...document.querySelectorAll('.ask-answer a.cite')];
       const cs = items[0] ? getComputedStyle(items[0]) : null;
       return { count: items.length, bg: cs ? cs.backgroundColor : '', color: cs ? cs.color : '' };`,
    );
    checks.citationsActionColor = cites.count >= 3 && (cites.bg === 'rgba(0, 0, 0, 0)' || cites.bg === 'transparent') && cites.color === ACTION;
    const line = await b.content<{ width: number; zero: number; chars: number }>(
      `const panel = document.querySelector('.ask-answer');
       const cs = getComputedStyle(panel);
       const c = document.createElement('canvas').getContext('2d');
       c.font = cs.fontSize + ' ' + cs.fontFamily;
       const zero = c.measureText('0').width;
       const r = panel.getBoundingClientRect();
       return { width: r.width, zero, chars: zero > 0 ? r.width / zero : 0 };`,
    );
    checks.answerLineChars1280 = Math.round(line.chars * 10) / 10;
    checks.answerFits1280 = line.chars > 0 && line.chars <= 75;
    screenshots.push(await b.screenshotPage(path.join(SCREENS, '9b-ask-1280.png')));

    await setWidth(b, 1100);
    screenshots.push(await b.screenshotPage(path.join(SCREENS, '9b-try-ask-1100.png')));

    await setWidth(b, 1000);
    const narrow = await b.content<{ answer: Rect; list: Rect }>(
      `const a = document.querySelector('.ask-answer').getBoundingClientRect();
       const l = document.querySelector('.list').getBoundingClientRect();
       return { answer: { left: a.left, top: a.top, right: a.right, bottom: a.bottom, width: a.width, height: a.height },
                list: { left: l.left, top: l.top, right: l.right, bottom: l.bottom, width: l.width, height: l.height } };`,
    );
    checks.askAboveList1000 = narrow.answer.bottom <= narrow.list.top;
    await setWidth(b, 1280);
  } finally {
    await b.closeTab(askTab);
  }

  // 4. Превью выбранной записи на 1280; на 1000 превью нет.
  const previewTab = await b.openTab(`${SERVER}/`, 1500);
  try {
    await waitElement(b, '.list:not(.loading) li.item');
    const feed = await feedPage();
    const first = feed.items[0];
    const next = feed.items[1];
    checks.twoFeedItems = Boolean(first && next);
    if (first && next) {
      await b.clickElement('input.search');
      await pressKey(b, KEY.DOWN);
      checks.previewFirst = await waitPreviewTitle(b, first.title);
      const actions = await b.content<{ exists: boolean; texts: string[]; aboveMeta: boolean; pressed: string | null; original: boolean }>(
        `const row = document.querySelector('.preview-actions');
         const title = document.querySelector('.preview-title');
         const meta = document.querySelector('.preview-meta');
         return {
           exists: Boolean(row),
           texts: row ? [...row.querySelectorAll('a, button')].map((el) => (el.textContent || '').trim()) : [],
           aboveMeta: Boolean(row && title && meta && row.getBoundingClientRect().top >= title.getBoundingClientRect().bottom - 1 && row.getBoundingClientRect().bottom <= meta.getBoundingClientRect().top + 1),
           pressed: row?.querySelector('.preview-read-later')?.getAttribute('aria-pressed') ?? null,
           original: Boolean(row?.querySelector('a.preview-original[target="_blank"][rel="noopener noreferrer"]')),
         };`,
      );
      checks.previewActionRow = actions.exists && actions.aboveMeta;
      checks.previewActionTexts = actions.texts.join(' | ');
      checks.previewActionsText = actions.texts[0] === 'Оригинал ↗' && !actions.texts.includes('Открыть') && actions.texts.some((t) => t.includes('Прочитать позже'));
      checks.previewOriginal = actions.original;
      checks.previewReadLaterPressed = actions.pressed === 'false';
      const resources = await checkResources(b);
      checks.localResourcesPreview = resources.ok;
      checks.previewResourceCount = resources.count;
      screenshots.push(await b.screenshotPage(path.join(SCREENS, '9b-preview-1280.png')));
      await pressKey(b, KEY.DOWN);
      checks.previewSecond = await waitPreviewTitle(b, next.title);
      await pressKey(b, KEY.ENTER);
      checks.previewOpens = (await until(async () => ((await b.currentUrl()) === `${SERVER}/r/${next.id}` ? true : null), 10_000, 100)) === true;
    }
  } finally {
    await b.closeTab(previewTab);
  }
  await setWidth(b, 1000);
  const noPreviewTab = await b.openTab(`${SERVER}/`, 1500);
  try {
    await b.clickElement('input.search');
    await b.content(`performance.clearResourceTimings(); return true;`);
    await pressKey(b, KEY.DOWN);
    await sleep(300);
    await pressKey(b, KEY.DOWN);
    await sleep(500);
    checks.noPreview1000 = await b.content<boolean>(
      `const el = document.querySelector('.record-preview');
       return !el || getComputedStyle(el).display === 'none' || el.offsetParent === null;`,
    );
    const recordRequests = await b.content<string[]>(
      `return performance.getEntriesByType('resource').map((e) => new URL(e.name).pathname).filter((p) => /^\\/api\\/records\\/[A-Za-z0-9_-]+$/.test(p));`,
    );
    checks.noPreviewRequests1000 = recordRequests.length === 0;
    if (recordRequests.length > 0) checks.previewRequests1000 = recordRequests.join(' ');
  } finally {
    await b.closeTab(noPreviewTab);
    await setWidth(b, 1280);
  }

  // 5. Карточка: правая колонка, «Зачем» и «Похожие» внутри aside, текст до 68ch; на 1000 — одна колонка.
  const cardTab = await b.openTab(`${SERVER}/r/${article.recordId}`, 1500);
  try {
    const wide = await b.content<{ aside: Rect; text: Rect; textWidth: number; max68: number; hasWhy: boolean; introHasWhy: boolean; hasSimilar: boolean; hasType: boolean; introBeforeSide: boolean; labelBeforeText: boolean }>(
      `const aside = document.querySelector('aside.record-side');
       const a = aside.getBoundingClientRect();
       const text = document.querySelector('article.text');
       const t = text.getBoundingClientRect();
       const intro = document.querySelector('.record-intro');
       const label = document.querySelector('.text-label');
       const cs = getComputedStyle(text);
       const probe = document.createElement('span');
       probe.style.font = cs.fontSize + ' ' + cs.fontFamily;
       probe.style.whiteSpace = 'nowrap';
       probe.style.position = 'absolute';
       probe.style.visibility = 'hidden';
       probe.textContent = '0'.repeat(68);
       document.body.append(probe);
       const max68 = probe.getBoundingClientRect().width;
       probe.remove();
       return {
         aside: { left: a.left, top: a.top, right: a.right, bottom: a.bottom, width: a.width, height: a.height },
         text: { left: t.left, top: t.top, right: t.right, bottom: t.bottom, width: t.width, height: t.height },
         textWidth: t.width,
         max68,
         hasWhy: Boolean(aside.querySelector('.why-add, .why-filled')),
         introHasWhy: Boolean(intro && intro.querySelector('.why-add, .why-filled')),
         hasSimilar: Boolean(aside.querySelector('.similar')),
         hasType: Boolean(aside.querySelector('.type-control')),
         introBeforeSide: Boolean(intro && (intro.compareDocumentPosition(aside) & Node.DOCUMENT_POSITION_FOLLOWING)),
         labelBeforeText: Boolean(label && (label.compareDocumentPosition(text) & Node.DOCUMENT_POSITION_FOLLOWING)),
       };`,
    );
    checks.sideRightOfText = wide.aside.left >= wide.text.right;
    // «Зачем» переехало из боковой колонки в основной блок карточки.
    checks.sideHasWhy = wide.introHasWhy && !wide.hasWhy;
    checks.sideHasSimilar = wide.hasSimilar;
    checks.sideHasType = wide.hasType;
    checks.introBeforeSide = wide.introBeforeSide;
    checks.labelBeforeText = wide.labelBeforeText;
    checks.textWidth68 = wide.textWidth <= wide.max68 + 2;
    checks.textWidth = Math.round(wide.textWidth);
    screenshots.push(await b.screenshotPage(path.join(SCREENS, '9b-card-1280.png')));
    // Увеличенная миниатюра — диалог: плотный фон, «×» в фокусе, Esc закрывает и возвращает фокус.
    await b.clickElement('button.shot-toggle');
    const thumbDialog = await until(async () => {
      const state = await b.content<{
        open: boolean;
        role: string;
        modal: string;
        label: string;
        background: string;
        focusClose: boolean;
        closeLabel: string;
        expanded: string | null;
      }>(
        `const dialog = document.querySelector('.thumb-dialog');
         const close = dialog ? dialog.querySelector('.thumb-close') : null;
         const cs = dialog ? getComputedStyle(dialog) : null;
         return {
           open: Boolean(dialog),
           role: dialog ? dialog.getAttribute('role') ?? '' : '',
           modal: dialog ? dialog.getAttribute('aria-modal') ?? '' : '',
           label: dialog ? dialog.getAttribute('aria-label') ?? '' : '',
           background: cs ? cs.backgroundColor : '',
           focusClose: Boolean(close && document.activeElement === close),
           closeLabel: close ? close.getAttribute('aria-label') ?? '' : '',
           expanded: document.querySelector('button.shot-toggle')?.getAttribute('aria-expanded') ?? null,
         };`,
      );
      return state.open ? state : null;
    }, 5000, 100);
    checks.thumbDialog = thumbDialog !== null && thumbDialog.role === 'dialog' && thumbDialog.modal === 'true' && thumbDialog.label === 'Миниатюра страницы';
    checks.thumbDialogFocus = thumbDialog !== null && thumbDialog.focusClose;
    checks.thumbCloseLabel = thumbDialog !== null && thumbDialog.closeLabel === 'Закрыть';
    const alpha = (color: string): number => {
      if (color.startsWith('rgba(')) {
        const value = Number(color.slice(color.lastIndexOf(',') + 1).replace(')', '').trim());
        return Number.isFinite(value) ? value : 0;
      }
      return color.startsWith('rgb(') ? 1 : 0;
    };
    checks.thumbDialogAlpha = thumbDialog !== null ? alpha(thumbDialog.background) : 0;
    checks.thumbDialogOpaque = thumbDialog !== null && typeof checks.thumbDialogAlpha === 'number' && checks.thumbDialogAlpha >= 0.97;
    checks.thumbExpanded = thumbDialog !== null && thumbDialog.expanded === 'true';
    await pressKey(b, KEY.ESCAPE);
    checks.thumbEsc = (await until(async () => {
      const state = await b.content<{ open: boolean; expanded: string | null; focused: boolean }>(
        `const button = document.querySelector('button.shot-toggle');
         return { open: Boolean(document.querySelector('.thumb-dialog')), expanded: button.getAttribute('aria-expanded'), focused: document.activeElement === button };`,
      );
      return !state.open && state.expanded === 'false' && state.focused ? true : null;
    }, 3000, 100)) === true;

    await setWidth(b, 1000);
    const narrow = await b.content<{ aside: Rect; text: Rect; similarBeforeText: boolean; introBeforeSide: boolean }>(
      `const a = document.querySelector('aside.record-side');
       const t = document.querySelector('article.text');
       const ar = a.getBoundingClientRect();
       const tr = t.getBoundingClientRect();
       const intro = document.querySelector('.record-intro');
       return {
         aside: { left: ar.left, top: ar.top, right: ar.right, bottom: ar.bottom, width: ar.width, height: ar.height },
         text: { left: tr.left, top: tr.top, right: tr.right, bottom: tr.bottom, width: tr.width, height: tr.height },
         similarBeforeText: Boolean(document.querySelector('.similar') && (document.querySelector('.similar').compareDocumentPosition(t) & Node.DOCUMENT_POSITION_FOLLOWING)),
         introBeforeSide: Boolean(intro && (intro.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_FOLLOWING)),
       };`,
    );
    checks.oneColumn1000 = Math.abs(narrow.aside.left - narrow.text.left) <= 2 && narrow.aside.top < narrow.text.top;
    checks.introBeforeSide1000 = narrow.introBeforeSide;
    checks.similarBeforeText = narrow.similarBeforeText;
    screenshots.push(await b.screenshotPage(path.join(SCREENS, '9b-card-1000.png')));

    await setWidth(b, 500);
    const fits = await b.content<boolean>(
      `const main = document.querySelector('main').getBoundingClientRect();
       const els = [document.querySelector('h1'), document.querySelector('.record-meta'), document.querySelector('.record-actions'), document.querySelector('aside.record-side'), document.querySelector('article.text')];
       return els.every((el) => el && el.getBoundingClientRect().right <= main.right + 1) && document.documentElement.scrollWidth <= window.innerWidth + 1;`,
    );
    checks.narrow500Fits = fits;
    screenshots.push(await b.screenshotPage(path.join(SCREENS, '9b-card-500.png')));
    await setWidth(b, 1280);
  } finally {
    await b.closeTab(cardTab);
  }

  // 6. Заметка: у своей нет видимого h1, заголовок вкладки — первая строка; у выделения видимый h1 есть.
  const noteTab = await b.openTab(`${SERVER}/n/new`, 1000);
  try {
    await b.typeInto('textarea.note-text', 'Первая строка этапа 9b\nВторой абзац заметки для проверки редактора.');
    checks.noteSaved = await waitText(b, '.autosave', 'Сохранено');
    const note = await b.content<{ hidden: boolean; h1Text: string; title: string; visibleHeadings: number; width: number; max68: number; border: string }>(
      `const h = document.querySelector('h1');
       const ta = document.querySelector('textarea.note-text');
       const cs = getComputedStyle(ta);
       const c = document.createElement('canvas').getContext('2d');
       c.font = cs.fontSize + ' ' + cs.fontFamily;
       const zero = c.measureText('0').width;
       return {
         hidden: h.classList.contains('visually-hidden') && getComputedStyle(h).position === 'absolute',
         h1Text: h.textContent,
         title: document.title,
         visibleHeadings: [...document.querySelectorAll('h1')].filter((el) => !el.classList.contains('visually-hidden')).length,
         width: ta.getBoundingClientRect().width,
         max68: zero * 68,
         border: cs.borderTopWidth,
       };`,
    );
    checks.noteH1Hidden = note.hidden && note.visibleHeadings === 0;
    checks.noteH1Text = note.h1Text === 'Первая строка этапа 9b';
    checks.noteDocTitle = note.title.includes('Первая строка этапа 9b');
    checks.noteTextareaWidth = note.width <= note.max68 + 2;
    checks.noteNoBorder = note.border === '0px';
    screenshots.push(await b.screenshotPage(path.join(SCREENS, '9b-note-1280.png')));
  } finally {
    await b.closeTab(noteTab);
  }

  const selection = await ensureSelectionNote(b);
  checks.selectionNote = selection !== null;
  if (selection) {
    const selTab = await b.openTab(`${SERVER}/r/${selection.id}`, 1500);
    try {
      const heading = await b.content<{ visible: boolean; text: string }>(
        `const h = document.querySelector('h1');
         return { visible: !h.classList.contains('visually-hidden') && getComputedStyle(h).position !== 'absolute', text: h.textContent };`,
      );
      checks.selectionVisibleH1 = heading.visible && heading.text === selection.title;
      const row = await b.content<{ menuTop: number; metaTop: number }>(
        `const menu = document.querySelector('.note-head .menu').getBoundingClientRect();
         const meta = document.querySelector('.note-head .meta').getBoundingClientRect();
         return { menuTop: menu.top, metaTop: meta.top };`,
      );
      checks.selectionMenuRow = Math.abs(row.menuTop - row.metaTop) <= 32;
      screenshots.push(await b.screenshotPage(path.join(SCREENS, '9b-note-selection-1280.png')));
    } finally {
      await b.closeTab(selTab);
    }
  }

  // 7. prefers-reduced-motion: у mark нет animation и transition.
  await b.chrome(`Services.prefs.setIntPref('ui.prefersReducedMotion', 1); return true;`);
  const motionTab = await b.openTab(`${SERVER}/?q=${encodeURIComponent('кеширование')}`, 1500);
  try {
    await waitElement(b, 'mark');
    const motion = await b.content<{ name: string; duration: string; transition: string }>(
      `const cs = getComputedStyle(document.querySelector('mark'));
       return { name: cs.animationName, duration: cs.animationDuration, transition: cs.transitionDuration };`,
    );
    checks.noMotion = motion.name === 'none' && motion.duration.split(',').every((v) => v.trim() === '0s') && motion.transition.split(',').every((v) => v.trim() === '0s');
  } finally {
    await b.closeTab(motionTab);
    await b.chrome(`Services.prefs.clearUserPref('ui.prefersReducedMotion'); return true;`).catch(() => undefined);
  }

  // 8. Снимки: настройки, тёмная тема, текст статьи и окошко плагина.
  await setWidth(b, 500);
  const narrowFeedTab = await b.openTab(`${SERVER}/`, 1200);
  try {
    const scrollbar = await b.content<string>(`return getComputedStyle(document.querySelector('.filters')).scrollbarWidth;`);
    checks.filterScrollbarHidden = scrollbar === 'none';
    screenshots.push(await b.screenshotPage(path.join(SCREENS, '9b-feed-500.png')));
  } finally {
    await b.closeTab(narrowFeedTab);
    await setWidth(b, 1280);
  }

  const settingsTab = await b.openTab(`${SERVER}/settings`, 1200);
  try {
    screenshots.push(await b.screenshotPage(path.join(SCREENS, '9b-settings.png')));
  } finally {
    await b.closeTab(settingsTab);
  }

  const textTab = await b.openTab(`${SERVER}/r/${article.recordId}`, 1200);
  try {
    await setWidth(b, 1100);
    await b.content(`document.querySelector('article.text')?.scrollIntoView({ block: 'start' }); return true;`);
    await sleep(400);
    screenshots.push(await b.screenshotPage(path.join(SCREENS, '9b-try-text.png')));
    await setWidth(b, 1280);
  } finally {
    await b.closeTab(textTab);
  }

  await b.chrome(`Services.prefs.setIntPref('layout.css.prefers-color-scheme.content-override', 0); return true;`);
  const darkFeed = await b.openTab(`${SERVER}/`, 1500);
  try {
    screenshots.push(await b.screenshotPage(path.join(SCREENS, '9b-feed-dark.png')));
  } finally {
    await b.closeTab(darkFeed);
  }
  const darkCard = await b.openTab(`${SERVER}/r/${article.recordId}`, 1500);
  try {
    screenshots.push(await b.screenshotPage(path.join(SCREENS, '9b-card-dark.png')));
  } finally {
    await b.closeTab(darkCard);
    await b.chrome(`Services.prefs.setIntPref('layout.css.prefers-color-scheme.content-override', 1); return true;`);
  }

  await setupOptions(b, token);
  const popupTab = await b.openTab(b.fx.url('short.html?variant=ux9b-popup'), 600);
  try {
    const t0 = Date.now();
    await b.clickButton();
    await b.waitBadge(t0, 20_000);
    await b.waitPopup(20_000);
    screenshots.push(await screenshotPopup(b, path.join(SCREENS, '9b-popup.png')));
  } finally {
    await b.closePopup().catch(() => undefined);
    await b.closeTab(popupTab);
  }

  await restoreWidth(b, originalRect);
  await b.chrome(`Services.prefs.clearUserPref('layout.css.prefers-color-scheme.content-override'); return true;`).catch(() => undefined);

  const ok = allBooleans(checks);
  log(`этап 9b: ${JSON.stringify(checks)}`);
  return { ok, checks, screenshots };
}
