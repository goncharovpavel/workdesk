import crypto from 'node:crypto';
import path from 'node:path';
import type { FeedResponse, FullRecord, ProcessingResponse, SearchResponse } from '@workdesk/shared';
import { sleep } from '../lib/procs';
import { Browser, SCREENS, SERVER, api, log, until, type Checks } from './context';
import { allBooleans } from './types';

/**
 * Этап 10c: спокойная главная и ответ AI в основной колонке.
 * Плотность строки, мета, маркер, фильтры, «Прочитать позже» справа, действия превью, ответ AI и клавиатура.
 */

const KEY = { ENTER: '\uE007', DOWN: '\uE015', ESCAPE: '\uE00C', SHIFT: '\uE008' };
const MARKER = 'rgb(232, 245, 90)';
const MATCH = 'rgb(255, 184, 212)';
const PAPER = 'rgb(243, 245, 247)';
const HINT = '↑↓ — выбрать, Enter — открыть, Shift+Enter — оригинал, ⌘Enter — спросить AI';
const QUESTION = 'кеширование ответов сервера';

type Rect = { left: number; top: number; right: number; bottom: number; width: number; height: number };
type WindowRect = { x: number; y: number; width: number; height: number };

async function pressKey(b: Browser, value: string): Promise<void> {
  await b.m.send('WebDriver:PerformActions', {
    actions: [{ type: 'key', id: 'keyboard', actions: [{ type: 'keyDown', value }, { type: 'keyUp', value }] }],
  });
  await b.m.send('WebDriver:ReleaseActions');
}

async function pressShiftEnter(b: Browser): Promise<void> {
  await b.m.send('WebDriver:PerformActions', {
    actions: [
      {
        type: 'key',
        id: 'keyboard',
        actions: [
          { type: 'keyDown', value: KEY.SHIFT },
          { type: 'keyDown', value: KEY.ENTER },
          { type: 'keyUp', value: KEY.ENTER },
          { type: 'keyUp', value: KEY.SHIFT },
        ],
      },
    ],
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

async function waitTextPart(b: Browser, selector: string, part: string, timeoutMs = 10_000): Promise<boolean> {
  return (
    (await until(async () => {
      const text = await b.content<string>(`return document.querySelector(arguments[0])?.textContent ?? '';`, [selector]).catch(() => '');
      return text.includes(part) ? true : null;
    }, timeoutMs, 100)) === true
  );
}

async function directCapture(token: string, url: string, title: string, text: string): Promise<string | null> {
  const res = await fetch(`${SERVER}/api/capture`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-workdesk-token': token },
    body: JSON.stringify({
      captureId: crypto.randomUUID(),
      capturedAt: new Date().toISOString(),
      url,
      tabTitle: title,
      card: { title, description: null, siteName: null, pageType: null, publishedAt: null, imageUrl: null },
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

async function createNote(text: string): Promise<string> {
  const res = await fetch(`${SERVER}/api/notes`, {
    method: 'POST',
    headers: { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' },
    body: JSON.stringify({ text, private: false }),
  });
  if (res.status !== 201) throw new Error(`POST /api/notes: HTTP ${res.status}`);
  return ((await res.json()) as { id: string }).id;
}

async function patch(id: string, body: { why?: string | null; readLater?: boolean }): Promise<void> {
  const res = await fetch(`${SERVER}/api/records/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`PATCH /api/records/${id}: HTTP ${res.status}`);
}

async function waitProcessing(id: string, timeoutMs = 60_000): Promise<boolean> {
  return (
    (await until(async () => {
      const rec = await api<FullRecord>(`/api/records/${id}`).catch(() => null);
      return rec?.processing === 'done' ? true : null;
    }, timeoutMs, 300)) === true
  );
}

async function waitIdleProcessing(timeoutMs = 120_000): Promise<boolean> {
  return (
    (await until(async () => {
      const p = await api<ProcessingResponse>('/api/processing');
      const busy = p.jobs.ai.pending + p.jobs.ai.running + p.jobs.embed.pending + p.jobs.embed.running;
      return busy === 0 ? true : null;
    }, timeoutMs, 300)) === true
  );
}

async function laterItems(): Promise<FeedResponse['items']> {
  return (await api<FeedResponse>('/api/records?filter=readLater&limit=100')).items;
}

async function feedItems(): Promise<FeedResponse['items']> {
  return (await api<FeedResponse>('/api/records?limit=30')).items;
}

/** Открыть новую вкладку клавишей и вернуть её адрес; чужую вкладку не трогаем. */
async function expectNewTab(b: Browser, action: () => Promise<void>): Promise<{ opened: boolean; url: string; handles: number }> {
  const before = await b.m.send<string[]>('WebDriver:GetWindowHandles');
  await action();
  const changed = await until(async () => {
    const handles = await b.m.send<string[]>('WebDriver:GetWindowHandles');
    return handles.length > before.length ? handles : null;
  }, 5000, 100);
  if (!changed) return { opened: false, url: '', handles: before.length };
  const fresh = changed.find((h) => !before.includes(h));
  if (!fresh) return { opened: false, url: '', handles: changed.length };
  await b.m.send('WebDriver:SwitchToWindow', { handle: fresh, focus: true });
  await sleep(400);
  const url = await b.currentUrl();
  await b.closeTab(fresh);
  return { opened: true, url, handles: changed.length };
}

export async function ux10cCheck(b: Browser, token: string): Promise<{ ok: boolean; checks: Checks; screenshots: string[] }> {
  const checks: Checks = {};
  const screenshots: string[] = [];
  const originalRect = await b.m.send<WindowRect>('WebDriver:GetWindowRect');
  await b.chrome(`Services.prefs.setIntPref('layout.css.prefers-color-scheme.content-override', 1); return true;`);
  await setWidth(b, 1280, 900);

  // Данные: восемь закладок (у трёх «Зачем», у трёх отметка) и заметка — на первом экране видно не меньше шести строк.
  const stamp = Date.now().toString(36);
  const ids: string[] = [];
  for (let i = 1; i <= 8; i += 1) {
    const id = await directCapture(
      token,
      `https://10c-${stamp}-${i}.example/page`,
      `Плотность ленты ${i} — этап 10c`,
      `Проверка спокойной главной и кеширования ответов сервера, строка ${i}. ` + 'Текст страницы для проверки строки ленты. '.repeat(4),
    );
    if (id) ids.push(id);
  }
  checks.saved = ids.length === 8;
  if (ids.length !== 8) return { ok: false, checks, screenshots };
  for (const id of ids) await waitProcessing(id);
  for (const id of ids.slice(5)) await patch(id, { why: 'нужно для проверки плотности' });
  for (const id of ids.slice(5)) await patch(id, { readLater: true });
  const noteId = await createNote(`Заметка 10c ${stamp}\nКороткая заметка для строки мета и превью.`);
  await waitProcessing(noteId);
  checks.idle = await waitIdleProcessing();

  // 1. Плотность на 1280×900: не меньше шести строк целиком, строка с «Зачем» ≤ 120 px, фрагмент в одну строку.
  let feedTab = await b.openTab(`${SERVER}/`, 1800);
  try {
    await waitElement(b, '.list:not(.loading) li.item');
    await sleep(300);
    const density = await b.content<{
      visible: number;
      maxWhy: number;
      withWhy: number;
      snippet: number;
      line: number;
      tags: number;
      pills: number;
    }>(
      `const items = [...document.querySelectorAll('.list li.item')];
       const visible = items.filter((li) => { const r = li.getBoundingClientRect(); return r.top >= 0 && r.bottom <= window.innerHeight; });
       const whyRows = items.filter((li) => li.querySelector('.item-why'));
       const maxWhy = whyRows.reduce((m, li) => Math.max(m, li.getBoundingClientRect().height), 0);
       const snippet = document.querySelector('li.item .snippet');
       const line = snippet ? parseFloat(getComputedStyle(snippet).lineHeight) : -1;
       const pills = [...document.querySelectorAll('li.item *')].filter((el) => {
         const cs = getComputedStyle(el);
         return parseFloat(cs.borderTopWidth) > 0 && parseFloat(cs.borderTopLeftRadius) >= 8;
       });
       return {
         visible: visible.length,
         maxWhy,
         withWhy: whyRows.length,
         snippet: snippet ? snippet.getBoundingClientRect().height : -1,
         line,
         tags: document.querySelectorAll('li.item .tag').length,
         pills: pills.length,
       };`,
    );
    checks.visibleRows = density.visible;
    checks.rowsEnough = density.visible >= 6;
    checks.whyRowsTop = density.withWhy >= 1;
    checks.rowMaxHeight = Math.round(density.maxWhy);
    checks.rowHeightFits = density.withWhy >= 1 && density.maxWhy > 0 && density.maxWhy <= 120;
    checks.snippetOneLine = density.snippet > 0 && density.line > 0 && density.snippet <= density.line * 1.6;
    checks.noTagsInRow = density.tags === 0;
    checks.noPillsInRow = density.pills === 0;
    screenshots.push(await b.screenshotPage(path.join(SCREENS, '10c-feed.png')));
    screenshots.push(await b.screenshotFullPage(path.join(SCREENS, '10c-feed-full.png')));
  } finally {
    await b.closeTab(feedTab);
  }

  // 2. Мета: сайт · тип · время; заметка строчными; тот же порядок в превью и «Похожих».
  const feed = await feedItems();
  const bookmark = feed.find((i) => i.kind === 'bookmark' && i.type !== null && i.host !== null && i.url !== null);
  const note = feed.find((i) => i.kind === 'note');
  checks.metaData = Boolean(bookmark && note);
  if (bookmark) {
    feedTab = await b.openTab(`${SERVER}/`, 1500);
    try {
      await waitElement(b, `#feed-item-${bookmark.id}`);
      const meta = await b.content<string>(`return document.getElementById('feed-item-' + arguments[0])?.querySelector('.meta')?.textContent?.trim() ?? '';`, [bookmark.id]);
      checks.bookmarkMeta = meta.startsWith(`${bookmark.host} · статья · `);
      checks.bookmarkMetaText = meta;
      if (note) {
        const noteMeta = await b.content<string>(`return document.getElementById('feed-item-' + arguments[0])?.querySelector('.meta')?.textContent?.trim() ?? '';`, [note.id]);
        checks.noteMeta = noteMeta.startsWith('заметка · ');
        checks.noteMetaText = noteMeta;
      }
      await b.content(`document.getElementById(arguments[0]).click(); return true;`, [`feed-item-${bookmark.id}`]);
      const previewMeta = await until(async () => {
        const text = await b.content<string>(`return document.querySelector('.record-preview .preview-meta')?.textContent?.trim() ?? '';`);
        return text.startsWith(`${bookmark.host} · статья · `) ? text : null;
      }, 10_000, 100);
      checks.previewMeta = previewMeta !== null;
      checks.previewMetaText = previewMeta ?? '';
    } finally {
      await b.closeTab(feedTab);
    }

    const cardTab = await b.openTab(`${SERVER}/r/${bookmark.id}`, 1800);
    try {
      const similarMeta = await until(async () => {
        const texts = await b.content<string[]>(`return [...document.querySelectorAll('.similar-item .meta')].map((el) => el.textContent?.trim() ?? '');`);
        return texts.length > 0 && texts.every((t) => t !== '') ? texts : null;
      }, 60_000, 500);
      checks.similarMeta = similarMeta !== null && similarMeta.every((t) => /^(?:[a-z0-9-]+(?:\.[a-z0-9-]+)+ · (?:статья|обсуждение|сервис|инструмент|другое)|заметка) · /.test(t));
      checks.similarMetaText = (similarMeta ?? []).slice(0, 3).join(' | ');
      checks.cardNoPillTags = await b.content<boolean>(
        `const tags = [...document.querySelectorAll('.record-side .tag')];
         return tags.length > 0 && tags.every((el) => { const cs = getComputedStyle(el); return parseFloat(cs.borderTopWidth) === 0; });`,
      );
      screenshots.push(await b.screenshotPage(path.join(SCREENS, '10c-card.png')));
    } finally {
      await b.closeTab(cardTab);
    }
  }

  // 3. Маркер: активный фильтр без фона, жирный и подчёркнутый; лимонный — только у «Зачем», совпадения — розовые.
  const markerTab = await b.openTab(`${SERVER}/?q=${encodeURIComponent(QUESTION)}`, 1800);
  try {
    await waitElement(b, 'mark');
    await sleep(450);
    const marker = await b.content<{ active: string; weight: string; decoration: string; bad: string[]; marks: number; wrongMarks: number }>(
      `const active = document.querySelector('.filter.active');
       const cs = active ? getComputedStyle(active) : null;
       const yellow = [...document.querySelectorAll('*')].filter((el) => getComputedStyle(el).backgroundColor === '${MARKER}');
       const bad = yellow.filter((el) => !el.matches('.item-why, .preview-why, .why-filled')).map((el) => el.className || el.tagName);
       const marks = [...document.querySelectorAll('mark')];
       const wrongMarks = marks.filter((el) => getComputedStyle(el).backgroundColor !== '${MATCH}').length;
       return { active: cs ? cs.backgroundColor : '', weight: cs ? cs.fontWeight : '', decoration: cs ? cs.textDecorationLine : '', bad, marks: marks.length, wrongMarks };`,
    );
    checks.activeFilterPlain = marker.active === 'rgba(0, 0, 0, 0)' || marker.active === 'transparent';
    checks.activeFilterWeight = Number.parseInt(marker.weight, 10) >= 600;
    checks.activeFilterUnderline = marker.decoration.includes('underline');
    checks.markerOnlyWhyAndMatches = marker.bad.length === 0;
    checks.markerBad = marker.bad.join(' ');
    checks.matchAllRose = marker.marks > 0 && marker.wrongMarks === 0;
  } finally {
    await b.closeTab(markerTab);
  }

  // 4. Фильтры: зона нажатия ≥ 28 px, счётчик совпадает с API, в фильтре нет слова «прочитать позже».
  const laterBefore = await laterItems();
  checks.laterSeed = laterBefore.length >= 3;
  feedTab = await b.openTab(`${SERVER}/`, 1500);
  try {
    await waitElement(b, '.filter[data-filter="readLater"]');
    const filters = await b.content<{ min: number; heights: number[]; text: string }>(
      `const buttons = [...document.querySelectorAll('.filter')];
       const heights = buttons.map((el) => el.getBoundingClientRect().height);
       return { min: Math.min(...heights), heights, text: document.querySelector('.filter[data-filter="readLater"]')?.textContent?.trim() ?? '' };`,
    );
    checks.filterMinHeight = Math.round(filters.min);
    checks.filterHeightOk = filters.min >= 28;
    checks.readLaterCounter = filters.text;
    checks.readLaterCounterOk = filters.text === `Прочитать позже · ${laterBefore.length > 99 ? '99+' : laterBefore.length}`;
  } finally {
    await b.closeTab(feedTab);
  }
  const laterTab = await b.openTab(`${SERVER}/?f=later`, 1500);
  try {
    await waitElement(b, '.list li.item');
    const later = await b.content<{ metas: string[]; side: boolean }>(
      `return {
         metas: [...document.querySelectorAll('.list li.item .meta')].map((el) => el.textContent?.trim() ?? ''),
         side: Boolean(document.querySelector('.read-later-side')),
       };`,
    );
    checks.laterFilterNoWord = later.metas.length > 0 && later.metas.every((m) => !m.includes('прочитать позже'));
    checks.laterFilterNoSide = later.side === false;
    screenshots.push(await b.screenshotPage(path.join(SCREENS, '10c-later-filter.png')));
  } finally {
    await b.closeTab(laterTab);
  }

  // 5. Правая колонка в покое: до пяти записей, подсказка, клик показывает превью.
  const sideTab = await b.openTab(`${SERVER}/`, 1800);
  try {
    await waitElement(b, '.read-later-side');
    const side = await b.content<{ title: string; count: number; hint: string }>(
      `return {
         title: document.querySelector('.read-later-title')?.textContent?.trim() ?? '',
         count: document.querySelectorAll('.read-later-item').length,
         hint: document.querySelector('.read-later-hint')?.textContent?.trim() ?? '',
       };`,
    );
    checks.sideTitle = side.title === 'Прочитать позже';
    checks.sideCount = side.count;
    checks.sideCountOk = side.count >= 1 && side.count <= 5;
    checks.sideHint = side.hint === HINT;
    await b.content(`document.querySelector('.read-later-item')?.click(); return true;`);
    const expected = (await laterItems())[0]?.title ?? '';
    checks.sideClickPreview = await until(async () => {
      const title = await b.content<string>(`return document.querySelector('.record-preview .preview-title')?.textContent?.trim() ?? '';`);
      return title === expected ? true : null;
    }, 10_000, 100) === true;
    screenshots.push(await b.screenshotPage(path.join(SCREENS, '10c-preview.png')));
  } finally {
    await b.closeTab(sideTab);
  }

  // 6. Превью: ряд действий выше мета; переключатель меняет отметку, слово в мета и счётчик фильтра без перезагрузки.
  const previewTab = await b.openTab(`${SERVER}/`, 1800);
  try {
    await waitElement(b, '.list:not(.loading) li.item');
    const target = (await feedItems()).find((i) => i.kind === 'bookmark' && i.url !== null && !i.readLater);
    checks.previewTarget = Boolean(target);
    if (target) {
      const before = (await laterItems()).length;
      await b.content(`document.getElementById(arguments[0])?.click(); return true;`, [`feed-item-${target.id}`]);
      await until(async () => {
        const title = await b.content<string>(`return document.querySelector('.record-preview .preview-title')?.textContent?.trim() ?? '';`);
        return title === target.title ? true : null;
      }, 10_000, 100);
      const actions = await b.content<{ texts: string[]; order: boolean; pressed: string | null; original: boolean }>(
        `const row = document.querySelector('.preview-actions');
         const title = document.querySelector('.preview-title');
         const meta = document.querySelector('.preview-meta');
         return {
           texts: row ? [...row.querySelectorAll('a, button')].map((el) => (el.textContent || '').trim()) : [],
           order: Boolean(row && title && meta && row.getBoundingClientRect().top >= title.getBoundingClientRect().bottom - 1 && row.getBoundingClientRect().bottom <= meta.getBoundingClientRect().top + 1),
           pressed: row?.querySelector('.preview-read-later')?.getAttribute('aria-pressed') ?? null,
           original: Boolean(row?.querySelector('a.preview-original[target="_blank"][rel="noopener noreferrer"]')),
         };`,
      );
      checks.previewActions = actions.texts[0] === 'Оригинал ↗' && !actions.texts.includes('Открыть') && actions.texts.some((t) => t.includes('Прочитать позже'));
      checks.previewActionsAboveMeta = actions.order;
      checks.previewOriginal = actions.original;
      checks.previewPressedOff = actions.pressed === 'false';
      await b.clickElement('.preview-read-later');
      checks.previewToggleOn = await until(async () => {
        const state = await b.content<{ pressed: string | null; text: string }>(
          `return { pressed: document.querySelector('.preview-read-later')?.getAttribute('aria-pressed') ?? null, text: document.querySelector('.preview-read-later')?.textContent?.trim() ?? '' };`,
        );
        return state.pressed === 'true' && state.text.includes('✓') ? true : null;
      }, 10_000, 100) === true;
      checks.previewToggleApi = (await until(async () => {
        const rec = await api<FullRecord>(`/api/records/${target.id}`).catch(() => null);
        return rec?.readLater === true ? true : null;
      }, 10_000, 200)) === true;
      checks.previewToggleMeta = (await until(async () => {
        const text = await b.content<string>(`return document.getElementById('feed-item-' + arguments[0])?.querySelector('.meta')?.textContent ?? '';`, [target.id]);
        return text.includes('прочитать позже') ? true : null;
      }, 10_000, 100)) === true;
      // Счётчик обновляется отдельным GET после PATCH — ждём его, а не берём один снимок.
      const expectedCounter = `Прочитать позже · ${before + 1 > 99 ? '99+' : before + 1}`;
      let counterText = '';
      await until(async () => {
        counterText = await b.content<string>(`return document.querySelector('.filter[data-filter="readLater"]')?.textContent?.trim() ?? '';`);
        return counterText === expectedCounter ? true : null;
      }, 10_000, 100);
      checks.previewCounter = counterText;
      checks.previewCounterOk = counterText === expectedCounter;

      // Оригинал: `o` вне поля и Shift+Enter в поиске открывают вкладку с адресом записи.
      // Логотип больше не сбрасывает только фокус, поэтому фокус снимаем явно: выбор и превью остаются.
      await b.content(`if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); return true;`);
      const byO = await expectNewTab(b, () => pressKey(b, 'o'));
      checks.originalOOpens = byO.opened && byO.url === target.url;
      checks.originalOUrl = byO.url;
      await b.clickElement('input.search');
      const byShift = await expectNewTab(b, () => pressShiftEnter(b));
      checks.originalShiftOpens = byShift.opened && byShift.url === target.url;
      checks.originalShiftUrl = byShift.url;

      // Снять выбор: правая колонка снова показывает «Прочитать позже» — отметка появилась и там.
      await b.clickElement('input.search');
      await pressKey(b, KEY.ESCAPE);
      checks.previewSideUpdated = (await until(async () => {
        const count = await b.content<number>(`return document.querySelectorAll('.read-later-item').length;`);
        return count === Math.min(5, before + 1) ? true : null;
      }, 10_000, 200)) === true;
    }
  } finally {
    await b.closeTab(previewTab);
  }

  // 7. Ответ AI: «Смотрю N записей» без источников, ответ над свёрнутой выдачей, раскрытие и превью справа.
  const askTab = await b.openTab(`${SERVER}/?q=${encodeURIComponent(QUESTION)}`, 1500);
  try {
    await b.clickElement('.ask-button');
    const during = await until(async () => {
      const state = await b.content<{ phase: string; looking: string; sources: number; inMain: boolean }>(
        `const panel = document.querySelector('.ask-panel');
         return {
           phase: panel?.getAttribute('data-phase') ?? '',
           looking: document.querySelector('.ask-looking')?.textContent?.trim() ?? '',
           sources: document.querySelectorAll('.ask-source').length,
           inMain: Boolean(panel && panel.closest('.feed-main')),
         };`,
      );
      return state.looking !== '' ? state : null;
    }, 15_000, 40);
    checks.askDuringLooking = during !== null && /^Смотрю \d+ (запись|записи|записей)$/.test(during.looking);
    checks.askDuringNoSources = during !== null && during.sources === 0;
    checks.askInMain = during !== null && during.inMain;
    screenshots.push(await b.screenshotPage(path.join(SCREENS, '10c-ask-streaming.png')));
    await until(async () => ((await b.content<string>(`return document.querySelector('.ask-panel')?.getAttribute('data-phase') ?? '';`)) === 'done' ? true : null), 30_000, 100);
    const done = await b.content<{ toggle: string; list: boolean; sources: number; answerChars: number; answer: Rect; toggleTop: number; more: string }>(
      `const panel = document.querySelector('.ask-answer');
       const cs = getComputedStyle(panel);
       const c = document.createElement('canvas').getContext('2d');
       c.font = cs.fontSize + ' ' + cs.fontFamily;
       const zero = c.measureText('0').width;
       const r = panel.getBoundingClientRect();
       const t = document.querySelector('.feed-toggle')?.getBoundingClientRect();
       return {
         toggle: document.querySelector('.feed-toggle')?.textContent?.trim() ?? '',
         list: Boolean(document.querySelector('.list')),
         sources: document.querySelectorAll('.ask-source').length,
         answerChars: zero > 0 ? r.width / zero : 0,
         answer: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height },
         toggleTop: t ? t.top : -1,
         more: document.querySelector('.ask-more-sources')?.textContent?.trim() ?? '',
       };`,
    );
    const search = await api<SearchResponse>(`/api/search?q=${encodeURIComponent(QUESTION)}&limit=20`);
    checks.answerLineChars = Math.round(done.answerChars * 10) / 10;
    checks.answerLineFits = done.answerChars > 0 && done.answerChars <= 75;
    checks.answerAboveFeed = done.answer.bottom <= done.toggleTop;
    checks.askCollapsed = /^Совпадения \(\d+\) — показать$/.test(done.toggle) && !done.list;
    checks.askMatchesCount = done.toggle === `Совпадения (${search.items.length}) — показать`;
    checks.askSourcesAfter = done.sources > 0;
    // «Смотрю N записей» во время ответа даёт полное число источников: скрытых должно быть ровно N − показанных.
    const total = Number(/^Смотрю (\d+) /.exec(during?.looking ?? '')?.[1] ?? NaN);
    const hidden = total - done.sources;
    const hiddenForm = hidden % 10 === 1 && hidden % 100 !== 11 ? 'просмотренная запись' : [2, 3, 4].includes(hidden % 10) && ![12, 13, 14].includes(hidden % 100) ? 'просмотренные записи' : 'просмотренных записей';
    checks.askHiddenExpected = Number.isFinite(hidden) ? hidden : -1;
    checks.askMoreLabel = Number.isFinite(hidden) && hidden > 0 && done.more === `Ещё ${hidden} ${hiddenForm}`;
    checks.askMoreText = done.more;
    screenshots.push(await b.screenshotPage(path.join(SCREENS, '10c-ask-done.png')));
    if (done.more !== '') {
      await b.clickElement('.ask-more-sources');
      checks.askSourcesExpanded = (await until(async () => {
        const count = await b.content<number>(`return document.querySelectorAll('.ask-source').length;`);
        return count === total ? true : null;
      }, 5000, 100)) === true;
    } else {
      checks.askSourcesExpanded = false;
    }
    await b.clickElement('.feed-toggle');
    checks.askExpanded = await until(async () => {
      const state = await b.content<{ text: string; list: boolean }>(
        `return { text: document.querySelector('.feed-toggle')?.textContent?.trim() ?? '', list: Boolean(document.querySelector('.list')) };`,
      );
      return / — скрыть$/.test(state.text) && state.list ? true : null;
    }, 5000, 100) === true;
    const firstTitle = search.items[0]?.title ?? '';
    if (firstTitle) {
      await b.content(`document.querySelector('.list li.item')?.click(); return true;`);
      checks.askRowPreview = await until(async () => {
        const title = await b.content<string>(`return document.querySelector('.record-preview .preview-title')?.textContent?.trim() ?? '';`);
        return title === firstTitle ? true : null;
      }, 10_000, 100) === true;
    }
    screenshots.push(await b.screenshotPage(path.join(SCREENS, '10c-ask-expanded.png')));
  } finally {
    await b.closeTab(askTab);
  }

  // 8. Тёмная тема: выключенная «Спросить AI» с непрозрачностью ≥ 0,55; снимок с превью.
  await b.chrome(`Services.prefs.setIntPref('layout.css.prefers-color-scheme.content-override', 0); return true;`);
  const darkTab = await b.openTab(`${SERVER}/`, 1800);
  try {
    await waitElement(b, '.list:not(.loading) li.item');
    checks.darkDisabledOpacity = await b.content<number>(`return parseFloat(getComputedStyle(document.querySelector('.ask-button')).opacity);`);
    checks.darkAskReadable = checks.darkDisabledOpacity >= 0.55;
    checks.darkPaper = (await b.content<string>(`return getComputedStyle(document.body).backgroundColor;`)) !== PAPER;
    await b.content(`document.querySelector('.list li.item')?.click(); return true;`);
    await waitElement(b, '.record-preview .preview-title');
    screenshots.push(await b.screenshotPage(path.join(SCREENS, '10c-feed-dark.png')));
  } finally {
    await b.closeTab(darkTab);
    await b.chrome(`Services.prefs.setIntPref('layout.css.prefers-color-scheme.content-override', 1); return true;`);
  }

  // 9. Ширина 1000: превью и блок «Прочитать позже» не показываются, лента в одну колонку.
  await setWidth(b, 1000);
  const narrowTab = await b.openTab(`${SERVER}/`, 1500);
  try {
    await waitElement(b, '.list:not(.loading) li.item');
    checks.noPreview1000 = await b.content<boolean>(`const el = document.querySelector('.record-preview'); return !el || el.offsetParent === null || getComputedStyle(el).display === 'none';`);
    checks.noSide1000 = await b.content<boolean>(`return !document.querySelector('.read-later-side');`);
    screenshots.push(await b.screenshotPage(path.join(SCREENS, '10c-feed-1000.png')));
  } finally {
    await b.closeTab(narrowTab);
    await setWidth(b, 1280, 900);
  }

  // 10. Клавиатура: `/`, ↓, Esc снимает выбор, Enter открывает первую.
  const keyTab = await b.openTab(`${SERVER}/`, 1500);
  try {
    await waitElement(b, '.list:not(.loading) li.item');
    await b.content(`if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); return true;`);
    await pressKey(b, '/');
    checks.slashFocus = await b.content<boolean>(`return document.activeElement === document.querySelector('input.search');`);
    await pressKey(b, KEY.DOWN);
    checks.arrowSelects = await b.content<boolean>(`return Boolean(document.querySelector('li.item.selected[aria-selected="true"]'));`);
    await pressKey(b, KEY.ESCAPE);
    checks.escDeselects = await b.content<boolean>(`return !document.querySelector('li.item.selected');`);
    const firstId = (await feedItems())[0]?.id ?? '';
    await pressKey(b, KEY.ENTER);
    checks.enterFirst = (await until(async () => ((await b.currentUrl()) === `${SERVER}/r/${firstId}` ? true : null), 10_000, 100)) === true;
  } finally {
    await b.closeTab(keyTab);
  }

  await b.m.send('WebDriver:SetWindowRect', originalRect);
  await b.chrome(`Services.prefs.clearUserPref('layout.css.prefers-color-scheme.content-override'); return true;`).catch(() => undefined);

  const ok =
    allBooleans(checks) &&
    typeof checks.visibleRows === 'number' &&
    checks.visibleRows >= 6 &&
    typeof checks.rowMaxHeight === 'number' &&
    checks.rowMaxHeight <= 120 &&
    typeof checks.filterMinHeight === 'number' &&
    checks.filterMinHeight >= 28 &&
    typeof checks.answerLineChars === 'number' &&
    checks.answerLineChars <= 75;
  log(`этап 10c: ${JSON.stringify(checks)}`);
  return { ok, checks, screenshots };
}
