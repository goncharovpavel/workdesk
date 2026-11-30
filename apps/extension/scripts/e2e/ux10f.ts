import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import type { FullRecord } from '@workdesk/shared';
import { sleep } from '../lib/procs';
import { Browser, SCREENS, SERVER, TMP, api, log, until, type Checks } from './context';
import type { FakeAi } from '../lib/fake-ai';
import { allBooleans } from './types';

/**
 * Этап 10f: заметка из выделения как цитата, строка без повтора заголовка, даты вне групп,
 * неподвижные фильтры, номера источников, ответ при правке вопроса и плейсхолдер в тёмной теме.
 */

const KEY = { ESCAPE: '\uE00C', BACKSPACE: '\uE003' };
const DB_FILE = path.join(TMP, 'home', 'data', 'workdesk.db');
// «???» не входит в поисковые слова, но по нему поддельный AI отвечает цитатами [3] и [1].
const ASK_QUESTION = 'кеширование ответов сервера???';

type WindowRect = { x: number; y: number; width: number; height: number };
type Rect = { top: number; left: number; width: number; height: number };

async function pressKey(b: Browser, value: string): Promise<void> {
  await b.m.send('WebDriver:PerformActions', {
    actions: [{ type: 'key', id: 'keyboard', actions: [{ type: 'keyDown', value }, { type: 'keyUp', value }] }],
  });
  await b.m.send('WebDriver:ReleaseActions');
}

async function setWidth(b: Browser, width: number, height = 900): Promise<void> {
  const rect = await b.m.send<WindowRect>('WebDriver:GetWindowRect');
  await b.m.send('WebDriver:SetWindowRect', { x: rect.x, y: rect.y, width, height });
  await sleep(450);
}

async function waitElement(b: Browser, selector: string, present = true, timeoutMs = 10_000): Promise<boolean> {
  return (
    (await until(async () => {
      const found = await b.content<boolean>(`return Boolean(document.querySelector(arguments[0]));`, [selector]);
      return found === present ? true : null;
    }, timeoutMs, 100)) === true
  );
}

async function textOf(b: Browser, selector: string): Promise<string> {
  return b.content<string>(`const el = document.querySelector(arguments[0]); return el ? (el.textContent || '').trim() : '';`, [selector]);
}

async function untilText(b: Browser, selector: string, expected: string, timeoutMs = 10_000): Promise<boolean> {
  return (await until(async () => ((await textOf(b, selector)) === expected ? true : null), timeoutMs, 100)) === true;
}

async function waitProcessing(id: string, timeoutMs = 60_000): Promise<boolean> {
  return (
    (await until(async () => {
      const rec = await api<FullRecord>(`/api/records/${id}`).catch(() => null);
      return rec?.processing === 'done' ? true : null;
    }, timeoutMs, 300)) === true
  );
}

async function directCapture(token: string, url: string, cardTitle: string, text: string): Promise<string | null> {
  const res = await fetch(`${SERVER}/api/capture`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-workdesk-token': token },
    body: JSON.stringify({
      captureId: crypto.randomUUID(),
      capturedAt: new Date().toISOString(),
      url,
      tabTitle: cardTitle,
      card: { title: cardTitle, description: null, siteName: null, pageType: null, publishedAt: null, imageUrl: null },
      text,
      textSource: 'readability',
      extractor: null,
      textTruncated: false,
      discussion: null,
      thumb: null,
    }),
  });
  if (!res.ok) return null;
  return ((await res.json()) as { recordId: string | null }).recordId;
}

async function createSelection(token: string, url: string, tabTitle: string, text: string): Promise<string | null> {
  const res = await fetch(`${SERVER}/api/capture/selection`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-workdesk-token': token },
    body: JSON.stringify({ captureId: crypto.randomUUID(), capturedAt: new Date().toISOString(), url, tabTitle, text, textTruncated: false }),
  });
  if (!res.ok) return null;
  return ((await res.json()) as { recordId: string | null }).recordId;
}

async function patchRecord(id: string, body: { readLater?: boolean }): Promise<void> {
  const res = await fetch(`${SERVER}/api/records/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`PATCH /api/records/${id}: HTTP ${res.status}`);
}

function sqlite(sql: string): string {
  return execFileSync('sqlite3', ['-cmd', '.timeout 5000', DB_FILE, sql], { encoding: 'utf8' }).trim();
}

const quote = (value: string): string => `'${value.replace(/'/g, "''")}'`;

async function rect(b: Browser, selector: string): Promise<Rect | null> {
  return b.content<Rect | null>(
    `const el = document.querySelector(arguments[0]); if (!el) return null;
     const r = el.getBoundingClientRect(); return { top: r.top, left: r.left, width: r.width, height: r.height };`,
    [selector],
  );
}

function channels(value: string): [number, number, number] | null {
  const match = /^rgba?\(([^)]+)\)$/.exec(value.trim());
  if (!match) return null;
  const parts = match[1]!.split(/[,/\s]+/).filter(Boolean).map(Number);
  return parts.length >= 3 && parts.slice(0, 3).every(Number.isFinite) ? [parts[0]!, parts[1]!, parts[2]!] : null;
}

function luminance([r, g, b]: [number, number, number]): number {
  const channel = (v: number): number => {
    const x = v / 255;
    return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrast(first: string, second: string): number | null {
  const a = channels(first);
  const b = channels(second);
  if (!a || !b) return null;
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** Цвет и фон плейсхолдера: `::placeholder` в Firefox может не отдаваться — тогда цвет берём из `--pencil`. */
const PLACEHOLDER = `const el = document.querySelector(arguments[0]);
  if (!el) return null;
  const cs = getComputedStyle(el);
  let color = '';
  try { color = getComputedStyle(el, '::placeholder').color; } catch { color = ''; }
  if (!color) {
    const probe = document.createElement('span');
    probe.style.color = 'var(--pencil)';
    document.body.append(probe);
    color = getComputedStyle(probe).color;
    probe.remove();
  }
  let node = el;
  let background = 'rgba(0, 0, 0, 0)';
  while (node && background === 'rgba(0, 0, 0, 0)') {
    background = getComputedStyle(node).backgroundColor;
    node = node.parentElement;
  }
  return { color, background };`;

export async function ux10fCheck(b: Browser, token: string, fake: FakeAi): Promise<{ ok: boolean; checks: Checks; screenshots: string[] }> {
  const checks: Checks = {};
  const screenshots: string[] = [];
  const originalRect = await b.m.send<WindowRect>('WebDriver:GetWindowRect');
  await b.chrome(`Services.prefs.setIntPref('layout.css.prefers-color-scheme.content-override', 1); return true;`);
  await setWidth(b, 1280, 900);

  try {
    const stamp = Date.now().toString(36);

    // 1–3. Заметка из выделения: цитата, порядок блоков, правка через «Редактировать».
    const prose = `Выделение для этапа 10f ${stamp}.\n\n${'Это достаточно длинный текст, чтобы сервер отправил его AI-провайдеру для пересказа и тегов. '.repeat(6)}`;
    const proseUrl = `https://10f-quote-${stamp}.example/article`;
    const proseId = await createSelection(token, proseUrl, `Статья про цитаты ${stamp}`, prose);
    checks.proseCreated = proseId !== null;
    if (!proseId) return { ok: false, checks, screenshots };
    checks.proseProcessing = await waitProcessing(proseId);

    const noteTab = await b.openTab(`${SERVER}/r/${proseId}`, 1500);
    try {
      await waitElement(b, 'figure.selection-quote');
      await waitElement(b, '.note-ai');
      const quoteView = await b.content<{
        noTextarea: boolean;
        noOldSource: boolean;
        figure: boolean;
        text: string;
        border: string;
        padding: string;
        font: string;
        whiteSpace: string;
        caption: string;
        href: string;
        target: string;
        rel: string;
        headBeforeAi: boolean;
        aiBeforeHint: boolean;
        hintBeforeQuote: boolean;
        editBelow: boolean;
      }>(
        `const fig = document.querySelector('figure.selection-quote');
         const bq = fig?.querySelector('blockquote.quote-text');
         const cap = fig?.querySelector('figcaption.source');
         const a = cap?.querySelector('a');
         const cs = bq ? getComputedStyle(bq) : null;
         const head = document.querySelector('.note-head');
         const ai = document.querySelector('.note-ai');
         const hint = document.querySelector('.private-hint');
         const edit = document.querySelector('.quote-edit');
         return {
           noTextarea: !document.querySelector('textarea.note-text'),
           noOldSource: !document.querySelector('p.source'),
           figure: Boolean(fig && bq),
           text: bq ? bq.textContent : '',
           border: cs ? cs.borderLeftWidth : '',
           padding: cs ? cs.paddingLeft : '',
           font: cs ? cs.fontFamily : '',
           whiteSpace: cs ? cs.whiteSpace : '',
           caption: cap ? (cap.textContent || '').trim() : '',
           href: a ? a.getAttribute('href') || '' : '',
           target: a ? a.getAttribute('target') || '' : '',
           rel: a ? a.getAttribute('rel') || '' : '',
           headBeforeAi: Boolean(head && ai && (head.compareDocumentPosition(ai) & Node.DOCUMENT_POSITION_FOLLOWING)),
           aiBeforeHint: Boolean(ai && hint && (ai.compareDocumentPosition(hint) & Node.DOCUMENT_POSITION_FOLLOWING)),
           hintBeforeQuote: Boolean(hint && fig && (hint.compareDocumentPosition(fig) & Node.DOCUMENT_POSITION_FOLLOWING)),
           editBelow: Boolean(edit && fig && (fig.compareDocumentPosition(edit) & Node.DOCUMENT_POSITION_FOLLOWING)),
         };`,
      );
      checks.quoteNoTextarea = quoteView.noTextarea;
      checks.quoteNoOldSource = quoteView.noOldSource;
      checks.quoteFigure = quoteView.figure;
      checks.quoteText = quoteView.text === prose;
      checks.quoteBorder = quoteView.border === '3px';
      checks.quotePadding = quoteView.padding === '16px';
      checks.quoteFont = /Literata|Georgia|serif/i.test(quoteView.font) && !/mono/i.test(quoteView.font);
      checks.quotePreWrap = quoteView.whiteSpace === 'pre-wrap';
      checks.quoteCaption = quoteView.caption === `Источник: Статья про цитаты ${stamp} ↗`;
      checks.quoteHref = quoteView.href === proseUrl;
      checks.quoteTarget = quoteView.target === '_blank';
      checks.quoteRel = quoteView.rel.includes('noopener') && quoteView.rel.includes('noreferrer');
      checks.orderHeadAi = quoteView.headBeforeAi;
      checks.orderAiHint = quoteView.aiBeforeHint;
      checks.orderHintQuote = quoteView.hintBeforeQuote;
      checks.quoteEditBelow = quoteView.editBelow;
      screenshots.push(await b.screenshotPage(path.join(SCREENS, '10f-note-quote.png')));

      // 3. «Редактировать» → поле в фокусе; дописать слово, Esc, снова цитата.
      const urlBefore = await b.currentUrl();
      await b.clickElement('.quote-edit');
      await waitElement(b, 'textarea.note-text');
      const edit = await b.content<{ focused: boolean; value: string }>(
        `const ta = document.querySelector('textarea.note-text');
         return { focused: document.activeElement === ta, value: ta ? ta.value : '' };`,
      );
      checks.editFocused = edit.focused;
      checks.editValue = edit.value === prose;
      screenshots.push(await b.screenshotPage(path.join(SCREENS, '10f-note-edit.png')));
      await b.typeInto('textarea.note-text', ' Дописано.');
      checks.editSaved = await untilText(b, '.autosave', 'Сохранено', 20_000);
      await pressKey(b, KEY.ESCAPE);
      checks.editBackToQuote = await waitElement(b, 'figure.selection-quote');
      checks.editTextareaGone = await waitElement(b, 'textarea.note-text', false, 3000);
      checks.editFocusButton = await b.content<boolean>(`return document.activeElement === document.querySelector('.quote-edit');`);
      checks.editUrlStays = (await b.currentUrl()) === urlBefore;
      const updated = `${prose} Дописано.`;
      checks.editApiText = (await api<FullRecord>(`/api/records/${proseId}`)).text === updated;
      await b.reload(1500);
      await waitElement(b, 'figure.selection-quote');
      checks.quoteAfterReload = (await textOf(b, 'blockquote.quote-text')) === updated;

      // 1. Узкая ширина и тёмная тема — та же цитата.
      await setWidth(b, 500);
      screenshots.push(await b.screenshotPage(path.join(SCREENS, '10f-note-quote-500.png')));
      await setWidth(b, 1280, 900);
      await b.chrome(`Services.prefs.setIntPref('layout.css.prefers-color-scheme.content-override', 0); return true;`);
      await sleep(400);
      screenshots.push(await b.screenshotPage(path.join(SCREENS, '10f-note-quote-dark.png')));
      await b.chrome(`Services.prefs.setIntPref('layout.css.prefers-color-scheme.content-override', 1); return true;`);
    } finally {
      await b.closeTab(noteTab);
    }

    // 1. Табличный текст — моноширинный, `pre`, прокрутка внутри цитаты, страница не шире окна.
    const tabular = `Модель\tБаллы\tМесто\nGPT-5\t92\t1\nClaude\t88\t2\nGemini\t85\t3`;
    const tabularId = await createSelection(token, `https://10f-table-${stamp}.example/table`, `LiveBench ${stamp}`, tabular);
    checks.tabularCreated = tabularId !== null;
    if (tabularId) {
      const tab = await b.openTab(`${SERVER}/r/${tabularId}`, 1500);
      try {
        await waitElement(b, 'blockquote.quote-tabular');
        const table = await b.content<{
          noTextarea: boolean;
          font: string;
          whiteSpace: string;
          tabSize: string;
          overflowX: string;
          fontSize: string;
          scrollFits: boolean;
          scrollWidth: number;
          innerWidth: number;
        }>(
          `const bq = document.querySelector('blockquote.quote-text.quote-tabular');
           const cs = getComputedStyle(bq);
           return {
             noTextarea: !document.querySelector('textarea.note-text'),
             font: cs.fontFamily,
             whiteSpace: cs.whiteSpace,
             tabSize: cs.tabSize,
             overflowX: cs.overflowX,
             fontSize: cs.fontSize,
             scrollFits: document.documentElement.scrollWidth <= window.innerWidth + 1,
             scrollWidth: document.documentElement.scrollWidth,
             innerWidth: window.innerWidth,
           };`,
        );
        checks.quoteTabularNoTextarea = table.noTextarea;
        checks.quoteTabularMono = /mono/i.test(table.font);
        checks.quoteTabularPre = table.whiteSpace === 'pre';
        checks.quoteTabularTabSize = table.tabSize === '8';
        checks.quoteTabularOverflow = table.overflowX === 'auto';
        checks.quoteTabularFontSize = table.fontSize === '15px';
        checks.quoteTabularScrollFits = table.scrollFits;
        checks.quoteTabularScrollWidth = table.scrollWidth;
        checks.quoteTabularInnerWidth = table.innerWidth;
        screenshots.push(await b.screenshotPage(path.join(SCREENS, '10f-note-quote-tabular.png')));
      } finally {
        await b.closeTab(tab);
      }
    }

    // 4. Своя заметка не изменилась: поле ввода, без «Редактировать».
    const ownTab = await b.openTab(`${SERVER}/n/new`, 1000);
    try {
      checks.ownTextarea = await waitElement(b, 'textarea.note-text');
      checks.ownNoQuote = !(await b.content<boolean>(`return Boolean(document.querySelector('.selection-quote, .quote-edit'));`));
    } finally {
      await b.closeTab(ownTab);
    }

    // 5. Строка без повтора заголовка: подменяем пересказ фикстуры в базе, общий поддельный AI не трогаем.
    const echoMarker = `echo10f${stamp}`;
    const echoId = await directCapture(
      token,
      `https://10f-echo-${stamp}.example/page`,
      `Prism Echo ${echoMarker}`,
      `Текст страницы ${echoMarker}. ${'Достаточно длинный текст статьи для обработки поддельным AI. '.repeat(5)}`,
    );
    checks.echoCreated = echoId !== null;
    const keepId = await directCapture(
      token,
      `https://10f-keep-${stamp}.example/page`,
      `Другая страница ${stamp}`,
      `Текст страницы ${stamp}. ${'Ещё один достаточно длинный текст статьи для обработки поддельным AI. '.repeat(5)}`,
    );
    checks.keepCreated = keepId !== null;
    if (echoId && keepId) {
      checks.echoProcessing = (await waitProcessing(echoId)) && (await waitProcessing(keepId));
      const echo = await api<FullRecord>(`/api/records/${echoId}`);
      const expectedEcho = `${echo.title} — Бесплатный лаунчер для сборок Minecraft и других игр. Второе предложение.`;
      const expectedKeep = 'Совсем другой пересказ без повтора заголовка, который должен остаться как есть.';
      sqlite(`UPDATE record_ai SET summary = ${quote(expectedEcho)} WHERE record_id = ${quote(echoId)};`);
      sqlite(`UPDATE record_ai SET summary = ${quote(expectedKeep)} WHERE record_id = ${quote(keepId)};`);

      const feedTab = await b.openTab(`${SERVER}/`, 1500);
      try {
        checks.echoInFeed = await waitElement(b, `#feed-item-${echoId}`);
        checks.keepInFeed = await waitElement(b, `#feed-item-${keepId}`);
        const rows = await b.content<{ echo: string; keep: string }>(
          `const text = (id) => document.querySelector('#feed-item-' + id + ' .snippet')?.textContent?.trim() ?? '';
           return { echo: text(arguments[0]), keep: text(arguments[1]) };`,
          [echoId, keepId],
        );
        checks.feedEchoText = rows.echo;
        checks.feedKeepText = rows.keep;
        checks.echoStripped = rows.echo === 'Бесплатный лаунчер для сборок Minecraft и других игр. Второе предложение.';
        checks.echoNoTitle = !rows.echo.includes(echo.title);
        checks.echoCapital = /^[А-ЯЁA-Z]/.test(rows.echo);
        checks.keepUnchanged = rows.keep === expectedKeep;
        screenshots.push(await b.screenshotPage(path.join(SCREENS, '10f-feed.png')));
      } finally {
        await b.closeTab(feedTab);
      }
    }

    // 6. Даты: сегодня и вчера в поиске словами, в ленте с группами — только время.
    const dateMarker = `date10f${stamp}`;
    const dateId = await directCapture(
      token,
      `https://10f-date-${stamp}.example/page`,
      `Вчерашняя запись ${dateMarker}`,
      `Текст вчерашней записи ${dateMarker}. ${'Проверка даты в выдаче поиска. '.repeat(5)}`,
    );
    checks.dateCreated = dateId !== null;
    if (dateId) {
      const yesterday = new Date();
      yesterday.setDate(yesterday.getDate() - 1);
      yesterday.setHours(8, 27, 0, 0);
      sqlite(`UPDATE records SET created_at = ${quote(yesterday.toISOString())} WHERE id = ${quote(dateId)};`);
      await patchRecord(dateId, { readLater: true });

      const searchTab = await b.openTab(`${SERVER}/?q=${encodeURIComponent(dateMarker)}`, 1800);
      try {
        await waitElement(b, `#feed-item-${dateId}`);
        const meta = await textOf(b, `#feed-item-${dateId} .meta`);
        checks.yesterdayMeta = meta;
        checks.yesterdayWords = meta.includes('вчера, ');
        checks.yesterdayTime = meta.includes('08:27');
        screenshots.push(await b.screenshotPage(path.join(SCREENS, '10f-search-dates.png')));
      } finally {
        await b.closeTab(searchTab);
      }

      const todayTab = await b.openTab(`${SERVER}/?q=${encodeURIComponent(echoMarker)}`, 1800);
      try {
        await waitElement(b, `#feed-item-${echoId}`);
        const meta = await textOf(b, `#feed-item-${echoId} .meta`);
        checks.todayMeta = meta;
        checks.todayWords = meta.includes('сегодня, ');
      } finally {
        await b.closeTab(todayTab);
      }

      const laterTab = await b.openTab(`${SERVER}/?f=readLater`, 1800);
      try {
        await waitElement(b, `#feed-item-${dateId}`);
        const group = await b.content<string[]>(`return [...document.querySelectorAll('h2.feed-group')].map((h) => h.textContent || '');`);
        const meta = await textOf(b, `#feed-item-${dateId} .meta`);
        checks.groupedHasYesterday = group.includes('Вчера');
        checks.groupedMeta = meta;
        checks.groupedTimeOnly = meta.includes('08:27') && !meta.includes('вчера');
        await b.content(`document.getElementById('feed-item-' + arguments[0]).click(); return true;`, [dateId]);
        const previewMeta = await until(async () => {
          const text = await b.content<string>(`return document.querySelector('.record-preview .preview-meta')?.textContent?.trim() ?? '';`);
          return text.includes('вчера, 08:27') ? text : null;
        }, 10_000, 100);
        checks.previewYesterday = previewMeta !== null;
        checks.previewYesterdayText = previewMeta ?? '';
      } finally {
        await b.closeTab(laterTab);
      }
    }

    // 7. Первый символ в поиске не двигает фильтры на 1280 и 1000.
    for (const width of [1280, 1000] as const) {
      await setWidth(b, width);
      const tab = await b.openTab(`${SERVER}/`, 1200);
      try {
        const before = await rect(b, '.filters');
        const hidden = await b.content<{ visibility: string; aria: string | null }>(
          `const el = document.querySelector('.ask-hint');
           return { visibility: el ? getComputedStyle(el).visibility : '', aria: el ? el.getAttribute('aria-hidden') : null };`,
        );
        await b.typeInto('input.search', 'к');
        const visible = await until(async () => {
          const state = await b.content<{ visibility: string; aria: string | null }>(
            `const el = document.querySelector('.ask-hint');
             return { visibility: el ? getComputedStyle(el).visibility : '', aria: el ? el.getAttribute('aria-hidden') : null };`,
          );
          return state.visibility === 'visible' ? state : null;
        }, 5000, 100);
        await sleep(700);
        const after = await rect(b, '.filters');
        checks[`filtersBefore${width}`] = before?.top ?? -1;
        checks[`filtersAfter${width}`] = after?.top ?? -1;
        checks[`filtersNoJump${width}`] = before !== null && after !== null && Math.abs(before.top - after.top) <= 1;
        checks[`hintHidden${width}`] = hidden.visibility === 'hidden' && hidden.aria === 'true';
        checks[`hintVisible${width}`] = visible !== null && visible.aria === null;
      } finally {
        await b.closeTab(tab);
      }
    }
    await setWidth(b, 1280, 900);

    // 8–9. Номера источников и ответ при правке вопроса.
    // Три записи с общими словами: поддельный AI должен процитировать [3] и [1], даже в отладочном прогоне без фикстур.
    for (const i of [1, 2, 3]) {
      await directCapture(
        token,
        `https://10f-ask-${stamp}-${i}.example/page`,
        `Кеширование ${i} ${stamp}`,
        `Кеширование ответов сервера, запись ${i}. ${'Заголовки Cache-Control, ETag и свежесть данных. '.repeat(8)}`,
      );
    }
    checks.askSeeds = (await until(async () => {
      const found = await api<{ items: unknown[] }>(`/api/search?q=${encodeURIComponent('кеширование ответов сервера')}&limit=20`);
      return found.items.length >= 3 ? true : null;
    }, 20_000, 200)) === true;
    const askTab = await b.openTab(`${SERVER}/?q=${encodeURIComponent(ASK_QUESTION)}`, 1500);
    try {
      await b.clickElement('.ask-button');
      const done = await until(async () => {
        const phase = await b.content<string>(`return document.querySelector('.ask-panel')?.getAttribute('data-phase') ?? '';`);
        return phase === 'done' ? true : null;
      }, 45_000, 100);
      checks.askDone = done === true;
      if (done) {
        const view = await b.content<{
          cites: { text: string; n: string | null }[];
          sources: { n: string | null; shown: string | null; label: string; cited: boolean }[];
          text: string;
        }>(
          `return {
             cites: [...document.querySelectorAll('.ask-answer a.cite')].map((a) => ({ text: (a.textContent || '').trim(), n: a.getAttribute('data-n') })),
             sources: [...document.querySelectorAll('li.ask-source')].map((li) => ({
               n: li.getAttribute('data-n'),
               shown: li.getAttribute('data-shown'),
               label: (li.querySelector('.ask-source-n')?.textContent || '').trim(),
               cited: li.classList.contains('cited'),
             })),
             text: document.querySelector('.ask-answer')?.textContent || '',
           };`,
        );
        checks.askCites = view.cites.map((c) => c.text).join(',');
        checks.askCiteN = view.cites.map((c) => c.n ?? '').join(',');
        checks.askCiteText = view.cites.map((c) => c.text).join(',') === '1,2,1';
        checks.askCiteOriginal = view.cites.map((c) => c.n ?? '').join(',') === '3,1,3';
        const cited = view.sources.filter((s) => s.cited);
        checks.askSourceShown = cited.map((s) => s.shown ?? '').join(',');
        checks.askSourceN = cited.map((s) => s.n ?? '').join(',');
        checks.askShownNumbers = cited.map((s) => s.shown ?? '').join(',') === '1,2';
        checks.askOriginalNumbers = cited.map((s) => s.n ?? '').join(',') === '3,1';
        checks.askSourceLabels = cited.map((s) => s.label).join(' ') === '[1] [2]';
        checks.askBodyShown = /Сначала третья запись 1, потом первая 2\. Снова третья 1\./.test(view.text);
        screenshots.push(await b.screenshotPage(path.join(SCREENS, '10f-ask-renumbered.png')));

        const original = await b.content<string>(`return document.querySelector('input.search')?.value ?? '';`);
        const requestsBefore = fake.requests.length;
        await b.content(
          `const el = document.querySelector('input.search'); el.focus(); el.setSelectionRange(el.value.length, el.value.length); return true;`,
        );
        await b.typeInto('input.search', '!');
        checks.staleShown = await waitElement(b, '.ask-stale', true, 5000);
        checks.staleText = (await textOf(b, '.ask-stale')) === `Это ответ на «${original}». Нажмите «Спросить AI», чтобы спросить заново.`;
        checks.staleOpacity = await b.content<string>(`return getComputedStyle(document.querySelector('.ask-answer')).opacity;`);
        checks.staleDimmed = checks.staleOpacity === '0.6';
        screenshots.push(await b.screenshotPage(path.join(SCREENS, '10f-ask-stale.png')));
        await sleep(700);
        checks.staleNoRequest = fake.requests.length === requestsBefore;

        await pressKey(b, KEY.BACKSPACE);
        checks.staleGone = await waitElement(b, '.ask-stale', false, 5000);

        // Возврат с карточки после правки вопроса не делает нового запроса к провайдеру.
        await b.content(
          `const el = document.querySelector('input.search'); el.focus(); el.setSelectionRange(el.value.length, el.value.length); return true;`,
        );
        await b.typeInto('input.search', '!');
        await waitElement(b, '.ask-stale', true, 5000);
        await b.clickElement('.ask-answer a.cite');
        checks.citeOpened = await until(async () => /\/r\/[A-Za-z0-9_-]+$/.test(await b.currentUrl()) ? true : null, 10_000, 100).then((v) => v === true);
        await b.clickElement('a.back');
        checks.backHome = await until(async () => ((await b.currentUrl()).startsWith(`${SERVER}/?q=`)) ? true : null, 10_000, 100).then((v) => v === true);
        checks.returnAnswer = await waitElement(b, '.ask-panel', true, 5000);
        checks.returnStale = await waitElement(b, '.ask-stale', true, 5000);
        checks.returnStaleText = (await textOf(b, '.ask-stale')) === `Это ответ на «${original}». Нажмите «Спросить AI», чтобы спросить заново.`;
        checks.returnStaleOpacity = await b.content<string>(`return getComputedStyle(document.querySelector('.ask-answer')).opacity;`);
        checks.returnStaleDimmed = checks.returnStaleOpacity === '0.6';
        await sleep(700);
        checks.returnNoRequest = fake.requests.length === requestsBefore;

        // Очистить поле — панели ответа нет, лента на месте.
        await b.content(
          `const el = document.querySelector('input.search');
           const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
           set.call(el, ''); el.dispatchEvent(new Event('input', { bubbles: true })); return true;`,
        );
        checks.panelGone = await waitElement(b, '.ask-panel', false, 5000);
        checks.feedAfterClear = await waitElement(b, 'li.item', true, 10_000);
      }
    } finally {
      await b.closeTab(askTab);
    }

    // 10. Плейсхолдер в тёмной теме: контраст к фону поля ≥ 4.5.
    await b.chrome(`Services.prefs.setIntPref('layout.css.prefers-color-scheme.content-override', 0); return true;`);
    await sleep(400);
    const searchTab = await b.openTab(`${SERVER}/`, 1200);
    try {
      const colors = await b.content<{ color: string; background: string } | null>(PLACEHOLDER, ['input.search']);
      checks.darkSearchPlaceholder = colors?.color ?? '';
      checks.darkSearchBackground = colors?.background ?? '';
      const ratio = colors ? contrast(colors.color, colors.background) : null;
      checks.darkSearchContrast = ratio === null ? null : Math.round(ratio * 100) / 100;
      checks.darkSearchContrastOk = ratio !== null && ratio >= 4.5;
    } finally {
      await b.closeTab(searchTab);
    }
    const noteDarkTab = await b.openTab(`${SERVER}/n/new`, 1200);
    try {
      const colors = await b.content<{ color: string; background: string } | null>(PLACEHOLDER, ['textarea.note-text']);
      checks.darkNotePlaceholder = colors?.color ?? '';
      checks.darkNoteBackground = colors?.background ?? '';
      const ratio = colors ? contrast(colors.color, colors.background) : null;
      checks.darkNoteContrast = ratio === null ? null : Math.round(ratio * 100) / 100;
      checks.darkNoteContrastOk = ratio !== null && ratio >= 4.5;
      screenshots.push(await b.screenshotPage(path.join(SCREENS, '10f-dark-placeholder.png')));
    } finally {
      await b.closeTab(noteDarkTab);
    }
    await b.chrome(`Services.prefs.setIntPref('layout.css.prefers-color-scheme.content-override', 1); return true;`);
  } finally {
    await b.m.send('WebDriver:SetWindowRect', originalRect);
    await b.chrome(`Services.prefs.clearUserPref('layout.css.prefers-color-scheme.content-override'); return true;`).catch(() => undefined);
  }

  const ok =
    allBooleans(checks) &&
    typeof checks.darkSearchContrast === 'number' &&
    checks.darkSearchContrast >= 4.5 &&
    typeof checks.darkNoteContrast === 'number' &&
    checks.darkNoteContrast >= 4.5;
  log(`этап 10f: ${JSON.stringify(checks)}`);
  return { ok, checks, screenshots };
}
