import crypto from 'node:crypto';
import path from 'node:path';
import type { FullRecord, ListItem } from '@workdesk/shared';
import { sleep } from '../lib/procs';
import { Browser, SCREENS, SERVER, api, log, until, type Checks } from './context';
import type { FakeAi } from '../lib/fake-ai';
import { allBooleans } from './types';

/**
 * Этап 12a: шапка главной (логотип + «Новая заметка», «Настройки» в углу), ссылки видны как ссылки,
 * логотип ведёт на чистую главную со всех страниц.
 */

const KEY = { ENTER: '\uE007', DOWN: '\uE015', ESCAPE: '\uE00C' };
const QUESTION = 'кеширование ответов сервера???';
const MARKER = '12amarker';

/** Замеры «до» (раздел 0 брифа): top поля поиска и ряда фильтров на трёх ширинах. */
const BEFORE: Record<number, { search: number; filters: number }> = {
  1280: { search: 81.75, filters: 163.25 },
  1000: { search: 81.75, filters: 163.25 },
  500: { search: 71.75, filters: 219.6 },
};
/** Замер «до»: top текста логотипа на главной при 1280. */
const LOGO_TOP = 32.25;

type WindowRect = { x: number; y: number; width: number; height: number };
type Rect = { top: number; left: number; right: number; bottom: number; width: number; height: number };
type Style = Rect & {
  color: string;
  background: string;
  borderColor: string;
  decoration: string;
  text: string;
  fontSize: string;
  fontWeight: string;
  cursor: string;
  title: string | null;
};
type Tokens = { action: string; ink: string; pencil: string; paper: string };
type HeaderInfo = {
  logo: Style;
  newNote: Style;
  settings: Style;
  ask: Style;
  side: Style | null;
  topAlign: string;
  searchTop: number;
  filtersTop: number;
  scrollWidth: number;
  innerWidth: number;
};

async function setWindow(b: Browser, width: number, height = 900): Promise<void> {
  const rect = await b.m.send<WindowRect>('WebDriver:GetWindowRect');
  await b.m.send('WebDriver:SetWindowRect', { x: rect.x, y: rect.y, width, height });
  await sleep(450);
}

async function pressKey(b: Browser, value: string): Promise<void> {
  await b.m.send('WebDriver:PerformActions', {
    actions: [{ type: 'key', id: 'keyboard', actions: [{ type: 'keyDown', value }, { type: 'keyUp', value }] }],
  });
  await b.m.send('WebDriver:ReleaseActions');
}

async function waitElement(b: Browser, selector: string, present = true, timeoutMs = 10_000): Promise<boolean> {
  return (
    (await until(async () => {
      const found = await b.content<boolean>(`return Boolean(document.querySelector(arguments[0]));`, [selector]);
      return found === present ? true : null;
    }, timeoutMs, 100)) === true
  );
}

async function waitUrl(b: Browser, expected: string, timeoutMs = 10_000): Promise<boolean> {
  return (await until(async () => ((await b.currentUrl()) === expected ? true : null), timeoutMs, 100)) === true;
}

async function textOf(b: Browser, selector: string): Promise<string> {
  return b.content<string>(`const el = document.querySelector(arguments[0]); return el ? (el.textContent || '').trim() : '';`, [selector]);
}

/** Стили и прямоугольник элемента: сравнение вычисленных значений, а не картинки. */
const STYLE_FN = `const styleOf = (el) => {
  if (!el) return null;
  const cs = getComputedStyle(el);
  const r = el.getBoundingClientRect();
  return {
    color: cs.color, background: cs.backgroundColor, borderColor: cs.borderColor,
    decoration: cs.textDecorationLine, text: (el.textContent || '').trim(),
    fontSize: cs.fontSize, fontWeight: cs.fontWeight, cursor: cs.cursor,
    title: el.getAttribute('title'),
    top: r.top, left: r.left, right: r.right, bottom: r.bottom, width: r.width, height: r.height,
  };
};
const pick = (sel) => styleOf(document.querySelector(sel));`;

async function styleOf(b: Browser, selector: string): Promise<Style | null> {
  return b.content<Style | null>(`${STYLE_FN} return pick(arguments[0]);`, [selector]);
}

async function tokens(b: Browser): Promise<Tokens> {
  return b.content<Tokens>(`const cs = getComputedStyle(document.documentElement);
    const probe = document.createElement('span');
    probe.style.position = 'absolute'; probe.style.visibility = 'hidden';
    document.body.append(probe);
    const read = (name) => { probe.style.color = cs.getPropertyValue(name).trim(); return getComputedStyle(probe).color; };
    const out = { action: read('--action'), ink: read('--ink'), pencil: read('--pencil'), paper: read('--paper') };
    probe.remove();
    return out;`);
}

/** Все видимые ссылки, окрашенные как «карандаш» (серое не должно кликаться). */
async function pencilLinks(b: Browser): Promise<string[]> {
  return b.content<string[]>(`const pencil = (() => {
      const cs = getComputedStyle(document.documentElement);
      const probe = document.createElement('span');
      probe.style.color = cs.getPropertyValue('--pencil').trim();
      document.body.append(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    })();
    return [...document.querySelectorAll('a')]
      .filter((a) => {
        const r = a.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && getComputedStyle(a).visibility !== 'hidden' && a.offsetParent !== null;
      })
      .filter((a) => getComputedStyle(a).color === pencil)
      .map((a) => (a.textContent || '').trim().slice(0, 60) + ' [' + a.className + ']');`);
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

async function createNote(text: string): Promise<string> {
  const res = await fetch(`${SERVER}/api/notes`, {
    method: 'POST',
    headers: { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' },
    body: JSON.stringify({ text, private: false }),
  });
  if (res.status !== 201) throw new Error(`POST /api/notes: HTTP ${res.status}`);
  return ((await res.json()) as { id: string }).id;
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

async function waitProcessing(id: string, state: 'done' | 'error', timeoutMs = 60_000): Promise<boolean> {
  return (
    (await until(async () => {
      const rec = await api<FullRecord>(`/api/records/${id}`).catch(() => null);
      return rec?.processing === state ? true : null;
    }, timeoutMs, 300)) === true
  );
}

/** Обычные записи до режима «мусор»: ни одна не должна остаться в очереди AI. */
async function waitAllProcessed(ids: string[], timeoutMs = 90_000): Promise<boolean> {
  return (
    (await until(async () => {
      const states = await Promise.all(ids.map((id) => api<FullRecord>(`/api/records/${id}`).then((r) => r.processing).catch(() => null)));
      return states.every((state) => state === 'done' || state === 'off') ? true : null;
    }, timeoutMs, 300)) === true
  );
}

export async function ux12aCheck(b: Browser, token: string, fake: FakeAi): Promise<{ ok: boolean; checks: Checks; screenshots: string[] }> {
  const checks: Checks = {};
  const screenshots: string[] = [];
  const originalRect = await b.m.send<WindowRect>('WebDriver:GetWindowRect');
  const stamp = Date.now().toString(36);
  const pencilViolations: string[] = [];
  let t: Tokens = { action: '', ink: '', pencil: '', paper: '' };
  let mainLogo: Style | null = null;

  await b.chrome(`Services.prefs.setIntPref('layout.css.prefers-color-scheme.content-override', 1); return true;`);
  await setWindow(b, 1280, 900);

  try {
    // ---------- Данные: закладки, «прочитать позже», своя заметка, заметка из выделения, ошибка обработки ----------
    const text = `Текст для этапа 12a ${stamp}. ${'Кеширование ответов сервера, заголовки и freshness. '.repeat(5)}`;
    const similarText = `Похожие записи этапа 12a ${MARKER}. ${'Общий текст про кеширование ответов сервера и заголовки HTTP. '.repeat(8)}`;
    const similarIds: string[] = [];
    for (const i of [1, 2, 3]) {
      const id = await directCapture(token, `https://12a-similar-${stamp}-${i}.example/page`, `Похожая запись ${i} ${stamp}`, `${similarText} Вариант ${i}.`);
      if (id) similarIds.push(id);
    }
    checks.similarSeeds = similarIds.length === 3;
    const sourceId = similarIds[0] ?? null;
    checks.sourceId = sourceId;

    const laterIds: string[] = [];
    for (let i = 0; i < 6; i += 1) {
      const id = await directCapture(token, `https://12a-later-${stamp}-${i}.example/page`, `Прочитать позже ${i} ${stamp}`, `${text} Отметка ${i}.`);
      if (id) {
        laterIds.push(id);
        await patchRecord(id, { readLater: true });
      }
    }
    checks.laterCount = laterIds.length;

    const askIds: string[] = [];
    for (const i of [1, 2, 3]) {
      const id = await directCapture(
        token,
        `https://12a-ask-${stamp}-${i}.example/page`,
        `Кеширование ${i} ${stamp}`,
        `Кеширование ответов сервера, запись ${i}. ${'Заголовки Cache-Control, ETag и свежесть данных. '.repeat(8)}`,
      );
      if (id) askIds.push(id);
    }
    checks.askSeeds = askIds.length === 3;

    const ownText = `Своя заметка ${stamp}\n${text}`;
    const noteId = await createNote(ownText);
    checks.noteId = noteId;

    const selectionText = `Выделение для этапа 12a ${stamp}.\n${'Это достаточно длинный текст для заметки из выделения. '.repeat(6)}`;
    const selectionUrl = `https://12a-selection-${stamp}.example/article`;
    const selectionTitle = `Статья про выделение ${stamp}`;
    const selectionId = await createSelection(token, selectionUrl, selectionTitle, selectionText);
    checks.selectionId = selectionId;

    const normalIds = [...similarIds, ...laterIds, ...askIds, noteId, selectionId].filter((id): id is string => id !== null);
    checks.normalProcessed = await waitAllProcessed(normalIds);

    fake.setMode('garbage');
    const errorId = await directCapture(token, `https://12a-error-${stamp}.example/page`, `Ошибка обработки ${stamp}`, `${text} Ошибка.`);
    checks.errorId = errorId;
    checks.errorProcessing = errorId !== null && (await waitProcessing(errorId, 'error', 60_000));
    fake.setMode('normal');

    // ---------- 1. Шапка главной: 1280 / 1000 / 500 ----------
    const headerTab = await b.openTab(`${SERVER}/`, 1800);
    try {
      await waitElement(b, '.list li.item');
      await waitElement(b, 'button.read-later-all', true, 10_000);
      t = await tokens(b);
      for (const width of [1280, 1000, 500] as const) {
        await setWindow(b, width, 900);
        const header = await b.content<HeaderInfo>(`${STYLE_FN}
          const top = document.querySelector('.top');
          const input = document.querySelector('input.search');
          const filters = document.querySelector('.filters');
          return {
            logo: pick('a.logo-link'), newNote: pick('a.new-note'), settings: pick('a.settings-link'),
            ask: pick('button.ask-button'), side: pick('.feed-side'),
            topAlign: top ? getComputedStyle(top).alignItems : '',
            searchTop: input ? input.getBoundingClientRect().top : -1,
            filtersTop: filters ? filters.getBoundingClientRect().top : -1,
            scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth,
          };`);
        const gap = header.newNote.left - header.logo.right;
        const topDiff = header.logo.top - header.settings.top;
        checks[`headerGap${width}`] = gap >= 20 && gap <= 28;
        checks[`headerCenter${width}`] = header.topAlign === 'center';
        checks[`headerSettingsRight${width}`] = Math.abs(header.settings.right - header.ask.right) <= 1;
        checks[`headerSettingsAbove${width}`] = topDiff >= 4 && topDiff <= 16;
        checks[`headerSettingsBottom${width}`] = header.settings.bottom <= header.logo.bottom - 2;
        checks[`headerNoOverlap${width}`] = header.settings.left >= header.newNote.right;
        checks[`headerSearchTop${width}`] = Math.abs(header.searchTop - BEFORE[width]!.search) <= 1;
        checks[`headerFiltersTop${width}`] = Math.abs(header.filtersTop - BEFORE[width]!.filters) <= 1;
        checks[`headerNoScroll${width}`] = header.scrollWidth <= header.innerWidth + 1;
        if (width === 1280) {
          checks.headerSideRight = header.side !== null && Math.abs(header.settings.right - header.side.right) <= 1;
          mainLogo = header.logo;
        }
        checks[`headerGapPx${width}`] = Math.round(gap * 10) / 10;
        checks[`headerAbovePx${width}`] = Math.round(topDiff * 10) / 10;
        screenshots.push(await b.screenshotPage(path.join(SCREENS, `12a-header-${width}.png`)));
      }
      await setWindow(b, 1280, 900);

      // ---------- 6. Навигация не изменилась (светлая тема) ----------
      checks.tokensLight = t.action === 'rgb(47, 75, 216)' && t.ink === 'rgb(29, 39, 51)' && t.pencil === 'rgb(93, 106, 120)';
      const nav = await b.content<Record<'newNote' | 'ask' | 'filter' | 'active' | 'logo', Style | null>>(`${STYLE_FN}
        return { newNote: pick('a.new-note'), ask: pick('button.ask-button'), filter: pick('.filter[data-filter="article"]'), active: pick('.filter.active'), logo: pick('a.logo-link') };`);
      checks.navNewNote =
        nav.newNote?.color === t.action &&
        nav.newNote.background === 'rgba(0, 0, 0, 0)' &&
        nav.newNote.borderColor === t.action &&
        nav.newNote.decoration === 'none';
      checks.navAsk =
        nav.ask?.color === t.action &&
        nav.ask.background === 'rgba(0, 0, 0, 0)' &&
        nav.ask.borderColor === t.action &&
        nav.ask.decoration === 'none';
      checks.navFilter =
        nav.filter?.color === t.pencil &&
        nav.filter.background === 'rgba(0, 0, 0, 0)' &&
        nav.filter.borderColor === t.pencil &&
        nav.filter.decoration === 'none';
      checks.navFilterActive =
        nav.active?.color === t.ink &&
        nav.active.background === 'rgba(0, 0, 0, 0)' &&
        nav.active.borderColor === t.ink &&
        String(nav.active?.decoration).includes('underline');
      checks.navLogo =
        nav.logo?.color === t.ink &&
        nav.logo.decoration === 'none' &&
        nav.logo.cursor === 'pointer' &&
        nav.logo.title === 'На главную' &&
        nav.logo.fontSize === '21px' &&
        nav.logo.fontWeight === '700';

      // ---------- 2. Текстовые ссылки на главной в покое ----------
      const links = await b.content<{ settings: Style | null; readLaterAll: Style | null }>(`${STYLE_FN}
        const all = (sel) => [...document.querySelectorAll(sel)].map(styleOf);
        return { settings: pick('a.settings-link'), readLaterAll: pick('button.read-later-all') };`);
      checks.settingsLinkColor = links.settings?.color === t.action;
      checks.settingsLinkUnderline = String(links.settings?.decoration).includes('underline');
      checks.readLaterAllColor = links.readLaterAll?.color === t.action;
      checks.readLaterAllUnderline = String(links.readLaterAll?.decoration).includes('underline');
      checks.readLaterAllText = links.readLaterAll?.text ?? '';
      checks.readLaterAllShown = /^Все \(\d+\)$/.test(checks.readLaterAllText as string);
      pencilViolations.push(...(await pencilLinks(b)));
    } finally {
      await b.closeTab(headerTab);
    }

    // ---------- 2. Хоткей n вне поля ----------
    const newNoteTab = await b.openTab(`${SERVER}/`, 1200);
    const typedMarker = `Заметка с логотипа ${stamp}`;
    try {
      await b.content(`if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); return true;`);
      await pressKey(b, 'n');
      checks.hotkeyNewNote = (await until(async () => ((await b.currentUrl()).endsWith('/n/new') ? true : null), 5000, 100)) === true;
      checks.newNoteLogoCount = (await b.content<number>(`return document.querySelectorAll('a.logo-link').length;`)) === 1;
      checks.newNoteLogoOutsideH1 = await b.content<boolean>(`const a = document.querySelector('a.logo-link'); return Boolean(a && !a.closest('h1'));`);
      const newNoteLogo = await styleOf(b, 'a.logo-link');
      checks.newNoteLogoFont =
        newNoteLogo !== null && mainLogo !== null && newNoteLogo.fontSize === mainLogo.fontSize && newNoteLogo.fontWeight === mainLogo.fontWeight;
      const initialText = `${typedMarker}\nЧерновик до правки. ${stamp}`;
      const finalText = `${typedMarker}\nФинальная правка перед кликом по логотипу. ${stamp}`;
      await b.typeInto('textarea.note-text', initialText);
      screenshots.push(await b.screenshotPage(path.join(SCREENS, '12a-note-new.png')));
      // Правка и клик — в одном скрипте, без паузы автосохранения: на сервере должна оказаться именно последняя правка.
      const click = await b.content<{ urlBefore: string; valueBefore: string }>(
        `const ta = document.querySelector('textarea.note-text');
         if (!ta) return { urlBefore: location.pathname, valueBefore: '' };
         const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
         set.call(ta, arguments[0]);
         ta.dispatchEvent(new Event('input', { bubbles: true }));
         const urlBefore = location.pathname;
         const valueBefore = ta.value;
         document.querySelector('a.logo-link')?.click();
         return { urlBefore, valueBefore };`,
        [finalText],
      );
      checks.newNoteClickAtNew = click.urlBefore === '/n/new';
      checks.newNoteClickFinalValue = click.valueBefore === finalText;
      checks.newNoteLogoHome = await waitUrl(b, `${SERVER}/`);
      checks.newNoteLogoClean = (await b.content<string>(`return document.querySelector('input.search')?.value ?? '';`)) === '' && (await textOf(b, '.filter.active')) === 'Все';
      const saved = await until(async () => {
        const feed = await api<{ items: ListItem[] }>('/api/records?limit=100');
        const item = feed.items.find((i) => i.kind === 'note' && String(i.title).includes(typedMarker));
        if (!item) return null;
        const rec = await api<FullRecord>(`/api/records/${item.id}`);
        return rec.text === finalText ? rec : null;
      }, 15_000, 250);
      checks.newNoteSaved = saved !== null;
      checks.newNoteSavedText = saved?.text === finalText;
      checks.newNoteSavedNotDraft = saved !== null && saved.text !== initialText;
      checks.newNoteLogoFocus = await b.content<boolean>(`return document.activeElement === document.querySelector('input.search');`);
    } finally {
      await b.closeTab(newNoteTab);
    }

    // ---------- 7. Логотип на главной сбрасывает запрос, фильтр, выбор, ответ AI и прокрутку ----------
    const resetTab = await b.openTab(`${SERVER}/?q=${encodeURIComponent(stamp)}&f=notes`, 1800);
    try {
      await waitElement(b, '.list li.item');
      await b.content(`document.querySelector('.list li.item')?.click(); return true;`);
      checks.resetPreviewShown = await waitElement(b, '.record-preview .preview-title');
      await setWindow(b, 1280, 360);
      await b.content(`window.scrollTo(0, document.body.scrollHeight); return true;`);
      await sleep(300);
      const scrolled = await b.content<number>(`return window.scrollY;`);
      checks.resetWasScrolled = scrolled > 0;
      await b.clickElement('a.logo-link');
      checks.resetUrl = await waitUrl(b, `${SERVER}/`);
      checks.resetQuery = (await b.content<string>(`return document.querySelector('input.search')?.value ?? '';`)) === '';
      checks.resetFilter = (await textOf(b, '.filter.active')) === 'Все';
      checks.resetPreviewGone = await waitElement(b, '.record-preview', false, 5000);
      checks.resetScroll = (await b.content<number>(`return window.scrollY;`)) === 0;
      checks.resetFocus = await b.content<boolean>(`return document.activeElement === document.querySelector('input.search');`);
      await setWindow(b, 1280, 900);
      pencilViolations.push(...(await pencilLinks(b)));
    } finally {
      await b.closeTab(resetTab);
    }

    // ---------- 2/7. Ответ AI: ссылки источников, сноски, логотип закрывает панель ----------
    const askTab = await b.openTab(`${SERVER}/?q=${encodeURIComponent(QUESTION)}`, 1500);
    try {
      await b.clickElement('.ask-button');
      checks.askDone = (await until(async () => ((await b.content<string>(`return document.querySelector('.ask-panel')?.getAttribute('data-phase') ?? '';`)) === 'done' ? true : null), 45_000, 100)) === true;
      if (checks.askDone) {
        if (await b.content<boolean>(`return Boolean(document.querySelector('.ask-more-sources'));`)) await b.clickElement('.ask-more-sources');
        const ask = await b.content<{
          sources: { cited: boolean; link: Style | null; number: Style | null; host: Style | null }[];
          cites: (Style | null)[];
          readLaterAll: Style | null;
        }>(`${STYLE_FN}
          const sources = [...document.querySelectorAll('li.ask-source')].map((li) => ({
            cited: li.classList.contains('cited'),
            link: styleOf(li.querySelector('a')),
            number: styleOf(li.querySelector('.ask-source-n')),
            host: styleOf(li.querySelector('.ask-source-host')),
          }));
          const cites = [...document.querySelectorAll('.ask-answer a.cite')].map(styleOf);
          return { sources, cites, readLaterAll: pick('button.read-later-all') };`);
        checks.askSourceCount = ask.sources.length >= 2;
        checks.askSourceBoth = ask.sources.some((s: { cited: boolean }) => s.cited) && ask.sources.some((s: { cited: boolean }) => !s.cited);
        checks.askSourceAction = ask.sources.every((s: { link: Style | null }) => s.link?.color === t.action && String(s.link?.decoration).includes('underline'));
        checks.askUncitedGrey = ask.sources.filter((s: { cited: boolean }) => !s.cited).every((s: { number: Style | null; host: Style | null }) => s.number?.color === t.pencil && (s.host === null || s.host.color === t.pencil));
        checks.askCitesAction = ask.cites.length > 0 && ask.cites.every((c: Style | null) => c?.color === t.action && String(c?.decoration).includes('underline'));
        checks.askReadLaterAll = ask.readLaterAll?.color === t.action && String(ask.readLaterAll?.decoration).includes('underline');
        screenshots.push(await b.screenshotPage(path.join(SCREENS, '12a-ask-answer.png')));
        pencilViolations.push(...(await pencilLinks(b)));

        // Превью: заголовок — ссылка на карточку (как в ленте), «Оригинал ↗» — текстовая ссылка со стрелкой, «Открыть» нет.
        if (await b.content<boolean>(`return Boolean(document.querySelector('.feed-toggle'));`)) await b.clickElement('.feed-toggle');
        await waitElement(b, '.list li.item');
        await b.content(`document.querySelector('.list li.item[data-kind="bookmark"]')?.click(); return true;`);
        checks.previewShown = await waitElement(b, '.record-preview .preview-title');
        const preview = await b.content<{ open: Style | null; original: Style | null; noOpen: boolean; href: string | null }>(`${STYLE_FN}
          return { open: pick('.preview-title a'), original: pick('a.preview-original'), noOpen: !document.querySelector('.preview-open'), href: document.querySelector('.preview-title a')?.getAttribute('href') ?? null };`);
        checks.previewTitleLink = preview.open?.color === t.ink && preview.open.decoration === 'none' && /^\/r\//.test(preview.href ?? '');
        checks.previewNoOpenButton = preview.noOpen;
        checks.previewOriginalLink = preview.original?.color === t.action && String(preview.original?.decoration).includes('underline');
        checks.previewOriginalArrow = /↗\s*$/.test(preview.original?.text ?? '');
        screenshots.push(await b.screenshotPage(path.join(SCREENS, '12a-feed-preview.png')));
        pencilViolations.push(...(await pencilLinks(b)));

        // Клик по логотипу после готового ответа: панели ответа нет, главная чистая.
        await b.clickElement('a.logo-link');
        checks.resetAfterAskUrl = await waitUrl(b, `${SERVER}/`);
        checks.resetAfterAskPanel = await waitElement(b, '.ask-panel', false, 5000);
        checks.resetAfterAskClean = (await b.content<string>(`return document.querySelector('input.search')?.value ?? '';`)) === '' && (await textOf(b, '.filter.active')) === 'Все';
      }
    } finally {
      await b.closeTab(askTab);
    }

    // ---------- 2/3/8. Запись: «← Назад», «Оригинал», тихие заголовки, логотип, «Похожие» ----------
    const recordTab = await b.openTab(`${SERVER}/?q=${encodeURIComponent(stamp)}`, 1800);
    try {
      await waitElement(b, '.list li.item');
      await b.clickElement(`a.title[href="/r/${sourceId}"]`);
      checks.recordOpened = await waitUrl(b, `${SERVER}/r/${sourceId}`);
      await waitElement(b, 'a.record-original');
      const rec = await b.content<{
        back: Style | null;
        original: Style | null;
        logo: Style | null;
        logoCount: number;
        logoInH1: boolean;
        title: Style | null;
      }>(`${STYLE_FN}
        return { back: pick('a.back'), original: pick('a.record-original'), logo: pick('a.logo-link'), logoCount: document.querySelectorAll('a.logo-link').length, logoInH1: Boolean(document.querySelector('a.logo-link')?.closest('h1')), title: pick('.record-intro h1') };`);
      checks.recordBack = rec.back?.color === t.action && String(rec.back?.decoration).includes('underline');
      const original = rec.original;
      checks.recordOriginal =
        original !== null &&
        original.color === t.action &&
        original.background === 'rgba(0, 0, 0, 0)' &&
        original.borderColor === t.action &&
        original.decoration === 'none';
      checks.recordLogoOne = rec.logoCount === 1;
      checks.recordLogoOutsideH1 = !rec.logoInH1;
      const recordLogo = rec.logo;
      checks.recordLogoTop = recordLogo !== null && Math.abs(recordLogo.top - LOGO_TOP) <= 1;
      checks.recordLogoFont = recordLogo !== null && mainLogo !== null && recordLogo.fontSize === mainLogo.fontSize && recordLogo.fontWeight === mainLogo.fontWeight;
      checks.recordLogoStyle =
        recordLogo !== null && recordLogo.color === t.ink && recordLogo.decoration === 'none' && recordLogo.cursor === 'pointer' && recordLogo.title === 'На главную';
      checks.similarShown = await waitElement(b, '.similar-item a.title', true, 90_000);
      if (checks.similarShown) {
        const similarTitle = await styleOf(b, '.similar-item .title');
        checks.similarTitleQuiet = similarTitle !== null && similarTitle.color === t.ink && similarTitle.decoration === 'none' && Number(similarTitle.fontWeight) >= 600;
      } else {
        checks.similarTitleQuiet = false;
      }
      screenshots.push(await b.screenshotPage(path.join(SCREENS, '12a-record.png')));
      pencilViolations.push(...(await pencilLinks(b)));
      await b.clickElement('a.logo-link');
      checks.recordLogoHome = await waitUrl(b, `${SERVER}/`);
    } finally {
      await b.closeTab(recordTab);
    }

    // «← Назад» с записи, открытой с главной с запросом, возвращает тот же запрос.
    const backTab = await b.openTab(`${SERVER}/?q=${encodeURIComponent(stamp)}`, 1800);
    try {
      await waitElement(b, '.list li.item');
      await b.clickElement(`a.title[href="/r/${sourceId}"]`);
      await waitUrl(b, `${SERVER}/r/${sourceId}`);
      await b.clickElement('a.back');
      checks.backKeepsQuery = await waitUrl(b, `${SERVER}/?q=${encodeURIComponent(stamp)}`);
      checks.backKeepsField = (await b.content<string>(`return document.querySelector('input.search')?.value ?? '';`)) === stamp;
    } finally {
      await b.closeTab(backTab);
    }

    // ---------- 2. Заметка из выделения: «Источник ↗» и тихий заголовок ленты ----------
    const noteTab = await b.openTab(`${SERVER}/r/${selectionId}`, 1800);
    try {
      await waitElement(b, 'figure.selection-quote');
      const note = await b.content<{
        back: Style | null;
        source: Style | null;
        caption: string;
        sourceText: string;
        logoCount: number;
        logoInH1: boolean;
        logo: Style | null;
      }>(`${STYLE_FN}
        const cap = document.querySelector('figcaption.source');
        const link = cap?.querySelector('a');
        return { back: pick('a.back'), source: styleOf(link), caption: cap ? (cap.textContent || '').trim() : '', sourceText: link ? (link.textContent || '').trim() : '', logoCount: document.querySelectorAll('a.logo-link').length, logoInH1: Boolean(document.querySelector('a.logo-link')?.closest('h1')), logo: pick('a.logo-link') };`);
      checks.noteBack = note.back?.color === t.action && String(note.back?.decoration).includes('underline');
      checks.noteSourceLink = note.source?.color === t.action && String(note.source?.decoration).includes('underline');
      checks.noteSourceArrow = note.sourceText.endsWith('↗') && note.caption.startsWith('Источник: ');
      checks.noteSourceText = note.caption === `Источник: ${selectionTitle} ↗`;
      checks.noteLogoOne = note.logoCount === 1 && !note.logoInH1;
      checks.noteLogoTop = note.logo !== null && Math.abs(note.logo.top - LOGO_TOP) <= 1;
      checks.noteLogoFont = note.logo !== null && mainLogo !== null && note.logo.fontSize === mainLogo.fontSize && note.logo.fontWeight === mainLogo.fontWeight;
      screenshots.push(await b.screenshotPage(path.join(SCREENS, '12a-note-selection.png')));
      pencilViolations.push(...(await pencilLinks(b)));
    } finally {
      await b.closeTab(noteTab);
    }

    // Сохранённая заметка: логотип ведёт на чистую главную.
    const savedTab = await b.openTab(`${SERVER}/r/${noteId}`, 1800);
    try {
      await waitElement(b, 'textarea.note-text');
      checks.savedNoteLogo = (await b.content<number>(`return document.querySelectorAll('a.logo-link').length;`)) === 1;
      const savedLogo = await styleOf(b, 'a.logo-link');
      checks.savedNoteLogoFont = savedLogo !== null && mainLogo !== null && savedLogo.fontSize === mainLogo.fontSize && savedLogo.fontWeight === mainLogo.fontWeight;
      await b.clickElement('a.logo-link');
      checks.savedNoteLogoHome = await waitUrl(b, `${SERVER}/`);
      checks.savedNoteLogoClean = (await b.content<string>(`return document.querySelector('input.search')?.value ?? '';`)) === '' && (await textOf(b, '.filter.active')) === 'Все';
    } finally {
      await b.closeTab(savedTab);
    }

    // ---------- 2/4. Настройки: «← Назад», титул ошибки, логотип, ширина 500 ----------
    const settingsTab = await b.openTab(`${SERVER}/settings`, 1800);
    try {
      await waitElement(b, 'main.settings h1');
      checks.settingsBack = (await styleOf(b, 'a.back'))?.color === t.action;
      checks.settingsBackUnderline = String((await styleOf(b, 'a.back'))?.decoration).includes('underline');
      checks.settingsLogoOne = (await b.content<number>(`return document.querySelectorAll('a.logo-link').length;`)) === 1;
      checks.settingsLogoOutsideH1 = await b.content<boolean>(`const a = document.querySelector('a.logo-link'); return Boolean(a && !a.closest('h1'));`);
      const settingsLogo = await styleOf(b, 'a.logo-link');
      checks.settingsLogoFont = settingsLogo !== null && mainLogo !== null && settingsLogo.fontSize === mainLogo.fontSize && settingsLogo.fontWeight === mainLogo.fontWeight;
      if (errorId) {
        checks.errorItemShown = await waitElement(b, `li.error-item[data-record="${errorId}"]`, true, 15_000);
        if (checks.errorItemShown) {
          const errorTitle = await styleOf(b, `li.error-item[data-record="${errorId}"] .title`);
          checks.errorTitleQuiet = errorTitle !== null && errorTitle.color === t.ink && errorTitle.decoration === 'none' && Number(errorTitle.fontWeight) >= 600;
        } else {
          checks.errorTitleQuiet = false;
        }
      } else {
        checks.errorTitleQuiet = 'skipped: нет ошибки обработки';
      }
      screenshots.push(await b.screenshotPage(path.join(SCREENS, '12a-settings.png')));
      pencilViolations.push(...(await pencilLinks(b)));

      await setWindow(b, 500, 900);
      screenshots.push(await b.screenshotPage(path.join(SCREENS, '12a-settings-500.png')));
      checks.settingsNoScroll = (await b.content<boolean>(`return document.documentElement.scrollWidth <= window.innerWidth + 1;`));
      await setWindow(b, 1280, 900);
      await b.clickElement('a.logo-link');
      checks.settingsLogoHome = await waitUrl(b, `${SERVER}/`);
      checks.settingsLogoClean = (await b.content<string>(`return document.querySelector('input.search')?.value ?? '';`)) === '' && (await textOf(b, '.filter.active')) === 'Все';
    } finally {
      await b.closeTab(settingsTab);
    }

    // Ошибку обработки убираем: «Повторить» в настройках.
    if (errorId && checks.errorProcessing) {
      const errTab = await b.openTab(`${SERVER}/settings`, 1500);
      try {
        await waitElement(b, `li.error-item[data-record="${errorId}"] button.retry`, true, 15_000);
        await b.clickElement(`li.error-item[data-record="${errorId}"] button.retry`);
        checks.errorRetried = await waitProcessing(errorId, 'done', 60_000);
      } finally {
        await b.closeTab(errTab);
      }
    } else {
      checks.errorRetried = false;
    }

    // ---------- 4. Тихие заголовки ленты и «Прочитать позже» ----------
    const titlesTab = await b.openTab(`${SERVER}/`, 1800);
    try {
      await waitElement(b, '.list li.item');
      const titles = await b.content<{ item: Style | null; later: Style | null }>(`${STYLE_FN}
        return { item: pick('.item .title'), later: pick('.read-later-item .title') };`);
      const itemTitle = titles.item;
      const laterTitle = titles.later;
      checks.itemTitleQuiet = itemTitle !== null && itemTitle.color === t.ink && itemTitle.decoration === 'none' && Number(itemTitle.fontWeight) >= 600;
      checks.laterTitleQuiet = laterTitle !== null && laterTitle.color === t.ink && laterTitle.decoration === 'none' && Number(laterTitle.fontWeight) >= 600;
      pencilViolations.push(...(await pencilLinks(b)));
    } finally {
      await b.closeTab(titlesTab);
    }

    // ---------- 9. Тёмная тема: те же ссылки и тихие заголовки ----------
    await b.chrome(`Services.prefs.setIntPref('layout.css.prefers-color-scheme.content-override', 0); return true;`);
    await sleep(400);
    const darkAskTab = await b.openTab(`${SERVER}/?q=${encodeURIComponent(QUESTION)}`, 1500);
    try {
      const dark = await tokens(b);
      checks.tokensDark = dark.action === 'rgb(124, 151, 255)' && dark.ink === 'rgb(220, 227, 234)' && dark.pencil === 'rgb(147, 160, 174)';
      await b.clickElement('.ask-button');
      checks.darkAskDone = (await until(async () => ((await b.content<string>(`return document.querySelector('.ask-panel')?.getAttribute('data-phase') ?? '';`)) === 'done' ? true : null), 45_000, 100)) === true;
      if (checks.darkAskDone) {
        if (await b.content<boolean>(`return Boolean(document.querySelector('.ask-more-sources'));`)) await b.clickElement('.ask-more-sources');
        const links = await b.content<{
          settings: Style | null;
          source: Style | null;
          cite: Style | null;
          readLaterAll: Style | null;
          laterTitle: Style | null;
        }>(`${STYLE_FN}
          return { settings: pick('a.settings-link'), source: pick('.ask-source a'), cite: pick('.ask-answer a.cite'), readLaterAll: pick('button.read-later-all'), laterTitle: pick('.read-later-item .title') };`);
        checks.darkSettingsLink = links.settings?.color === dark.action && String(links.settings?.decoration).includes('underline');
        checks.darkSourceLink = links.source?.color === dark.action && String(links.source?.decoration).includes('underline');
        checks.darkCite = links.cite?.color === dark.action && String(links.cite?.decoration).includes('underline');
        checks.darkReadLaterAll = links.readLaterAll?.color === dark.action && String(links.readLaterAll?.decoration).includes('underline');
        checks.darkLaterTitle = links.laterTitle?.color === dark.ink && links.laterTitle.decoration === 'none' && Number(links.laterTitle.fontWeight) >= 600;
        screenshots.push(await b.screenshotPage(path.join(SCREENS, '12a-ask-answer-dark.png')));
        await b.clickElement('.feed-toggle');
        await waitElement(b, '.list li.item');
        await b.content(`document.querySelector('.list li.item[data-kind="bookmark"]')?.click(); return true;`);
        checks.darkPreviewShown = await waitElement(b, '.record-preview .preview-title');
        const darkPreview = await b.content<{
          open: Style | null;
          original: Style | null;
          title: Style | null;
          laterTitle: Style | null;
        }>(`${STYLE_FN}
          return { open: pick('.preview-title a'), original: pick('a.preview-original'), title: pick('.item .title'), laterTitle: pick('.read-later-item .title') };`);
        checks.darkPreviewLink = darkPreview.open?.color === dark.ink && darkPreview.open.decoration === 'none';
        checks.darkOriginalLink = darkPreview.original?.color === dark.action && String(darkPreview.original?.decoration).includes('underline');
        checks.darkItemTitle = darkPreview.title?.color === dark.ink && darkPreview.title.decoration === 'none' && Number(darkPreview.title.fontWeight) >= 600;
        screenshots.push(await b.screenshotPage(path.join(SCREENS, '12a-feed-dark.png')));
        pencilViolations.push(...(await pencilLinks(b)));
      } else {
        checks.darkSettingsLink = checks.darkSourceLink = checks.darkCite = false;
        checks.darkReadLaterAll = checks.darkLaterTitle = false;
        checks.darkPreviewShown = checks.darkPreviewLink = checks.darkOriginalLink = checks.darkItemTitle = false;
      }
    } finally {
      await b.closeTab(darkAskTab);
    }

    // Тёмная карточка записи: «← Назад» и логотип те же, вид не сломан.
    const darkRecordTab = await b.openTab(`${SERVER}/r/${sourceId}`, 1600);
    try {
      await waitElement(b, 'a.record-original');
      const darkRec = await b.content<{ back: Style | null; logo: Style | null; original: Style | null; similar: Style | null }>(`${STYLE_FN} return { back: pick('a.back'), logo: pick('a.logo-link'), original: pick('a.record-original'), similar: pick('.similar-item .title') };`);
      checks.darkRecordBack = darkRec.back?.color === 'rgb(124, 151, 255)' && String(darkRec.back?.decoration).includes('underline');
      checks.darkRecordLogo = darkRec.logo?.color === 'rgb(220, 227, 234)' && darkRec.logo.decoration === 'none';
      checks.darkRecordOriginal = darkRec.original?.color === 'rgb(124, 151, 255)' && darkRec.original.decoration === 'none';
      if (await waitElement(b, '.similar-item .title', true, 30_000)) {
        const similarDark = await styleOf(b, '.similar-item .title');
        checks.darkSimilarTitle = similarDark?.color === 'rgb(220, 227, 234)' && similarDark.decoration === 'none' && Number(similarDark.fontWeight) >= 600;
      } else {
        checks.darkSimilarTitle = false;
      }
      screenshots.push(await b.screenshotPage(path.join(SCREENS, '12a-record-dark.png')));
    } finally {
      await b.closeTab(darkRecordTab);
    }

    // Тёмная заметка из выделения: «← Назад» и «Источник ↗».
    const darkNoteTab = await b.openTab(`${SERVER}/r/${selectionId}`, 1600);
    try {
      await waitElement(b, 'figure.selection-quote');
      const darkNote = await b.content<{ back: Style | null; source: Style | null; caption: string; sourceText: string }>(`${STYLE_FN}
        const cap = document.querySelector('figcaption.source');
        const link = cap?.querySelector('a');
        return { back: pick('a.back'), source: styleOf(link), caption: cap ? (cap.textContent || '').trim() : '', sourceText: link ? (link.textContent || '').trim() : '' };`);
      checks.darkNoteBack = darkNote.back?.color === 'rgb(124, 151, 255)' && String(darkNote.back?.decoration).includes('underline');
      checks.darkNoteSource =
        darkNote.source?.color === 'rgb(124, 151, 255)' && String(darkNote.source?.decoration).includes('underline') && darkNote.sourceText.endsWith('↗') && darkNote.caption.startsWith('Источник: ');
    } finally {
      await b.closeTab(darkNoteTab);
    }

    // Тёмные настройки: «← Назад» и тихий заголовок ошибки — заводим вторую ошибку обработки и убираем её.
    fake.setMode('garbage');
    const darkErrorId = await directCapture(token, `https://12a-dark-error-${stamp}.example/page`, `Тёмная ошибка ${stamp}`, `${text} Тёмная ошибка.`);
    const darkErrorReady = darkErrorId !== null && (await waitProcessing(darkErrorId, 'error', 60_000));
    fake.setMode('normal');
    if (darkErrorId && darkErrorReady) {
      const darkSettingsTab = await b.openTab(`${SERVER}/settings`, 1600);
      try {
        await waitElement(b, `li.error-item[data-record="${darkErrorId}"] .title`, true, 15_000);
        const darkSettings = await b.content<{ back: Style | null; logo: Style | null; error: Style | null }>(`${STYLE_FN}
          return { back: pick('a.back'), logo: pick('a.logo-link'), error: pick('.error-item .title') };`);
        checks.darkSettingsBack = darkSettings.back?.color === 'rgb(124, 151, 255)' && String(darkSettings.back?.decoration).includes('underline');
        checks.darkSettingsLogo = darkSettings.logo?.color === 'rgb(220, 227, 234)' && darkSettings.logo.decoration === 'none';
        checks.darkErrorTitle = darkSettings.error?.color === 'rgb(220, 227, 234)' && darkSettings.error.decoration === 'none' && Number(darkSettings.error.fontWeight) >= 600;
        await b.clickElement(`li.error-item[data-record="${darkErrorId}"] button.retry`);
        checks.darkErrorRetried = await waitProcessing(darkErrorId, 'done', 60_000);
      } finally {
        await b.closeTab(darkSettingsTab);
      }
    } else {
      checks.darkSettingsBack = checks.darkSettingsLogo = checks.darkErrorTitle = checks.darkErrorRetried = false;
    }
    await b.chrome(`Services.prefs.setIntPref('layout.css.prefers-color-scheme.content-override', 1); return true;`);

    // ---------- 5. Серое не кликается: список нарушителей одним полем ----------
    checks.pencilViolations = pencilViolations.join(' | ');
    checks.pencilClean = pencilViolations.length === 0;
  } finally {
    await b.m.send('WebDriver:SetWindowRect', originalRect);
    await b.chrome(`Services.prefs.clearUserPref('layout.css.prefers-color-scheme.content-override'); return true;`).catch(() => undefined);
  }

  const ok = allBooleans(checks);
  log(`этап 12a: ${JSON.stringify(checks)}`);
  return { ok, checks, screenshots };
}
