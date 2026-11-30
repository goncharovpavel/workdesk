import crypto from 'node:crypto';
import path from 'node:path';
import type { FeedResponse, FullRecord, ProcessingResponse, SimilarResponse, StorageResponse } from '@workdesk/shared';
import { countWords, embedStateText, recordsLineText, wordCountLabel } from '../../../web/src/format';
import { sleep } from '../lib/procs';
import { Browser, SCREENS, SERVER, api, captureByButton, log, until, type Checks } from './context';
import { allBooleans } from './types';

/**
 * Этап 10d: карточка, заметка, настройки.
 * Ряд действий, переключатель «Прочитать позже», назад и Esc, заголовок страницы, текст страницы,
 * раскладка и диалог миниатюры, строка о записях и смысловой поиск в настройках, заметка.
 */

const KEY = { ENTER: '\uE007', TAB: '\uE004', ESCAPE: '\uE00C' };
const QUERY = 'кеширование';
const PAPER = 'rgb(243, 245, 247)';

type Rect = { left: number; top: number; right: number; bottom: number; width: number; height: number };
type WindowRect = { x: number; y: number; width: number; height: number };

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

async function waitUrl(b: Browser, url: string, timeoutMs = 10_000): Promise<boolean> {
  return (await until(async () => ((await b.currentUrl()) === url ? true : null), timeoutMs, 100)) === true;
}

async function directCapture(token: string, url: string, title: string, text: string, cardTitle = title): Promise<string | null> {
  const res = await fetch(`${SERVER}/api/capture`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-workdesk-token': token },
    body: JSON.stringify({
      captureId: crypto.randomUUID(),
      capturedAt: new Date().toISOString(),
      url,
      tabTitle: title,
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

async function patch(id: string, body: { why?: string | null; readLater?: boolean }): Promise<void> {
  const res = await fetch(`${SERVER}/api/records/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`PATCH /api/records/${id}: HTTP ${res.status}`);
}

async function putType(id: string, type: string): Promise<void> {
  const res = await fetch(`${SERVER}/api/records/${encodeURIComponent(id)}/type`, {
    method: 'PUT',
    headers: { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' },
    body: JSON.stringify({ type }),
  });
  if (!res.ok) throw new Error(`PUT /api/records/${id}/type: HTTP ${res.status}`);
}

async function waitProcessing(id: string, timeoutMs = 60_000): Promise<boolean> {
  return (
    (await until(async () => {
      const rec = await api<FullRecord>(`/api/records/${id}`).catch(() => null);
      return rec?.processing === 'done' ? true : null;
    }, timeoutMs, 300)) === true
  );
}

async function waitIdleProcessing(timeoutMs = 180_000): Promise<boolean> {
  return (
    (await until(async () => {
      const p = await api<ProcessingResponse>('/api/processing');
      const busy = p.jobs.ai.pending + p.jobs.ai.running + p.jobs.embed.pending + p.jobs.embed.running;
      return busy === 0 ? true : null;
    }, timeoutMs, 300)) === true
  );
}

async function laterIds(): Promise<string[]> {
  return (await api<FeedResponse>('/api/records?filter=readLater&limit=100')).items.map((i) => i.id);
}

async function feedCounts(): Promise<{ total: number; bookmarks: number; notes: number }> {
  let before: string | null = null;
  let total = 0;
  let bookmarks = 0;
  let notes = 0;
  do {
    const params = new URLSearchParams({ limit: '100' });
    if (before) params.set('before', before);
    const page = await api<FeedResponse>(`/api/records?${params.toString()}`);
    for (const item of page.items) {
      total += 1;
      if (item.kind === 'bookmark') bookmarks += 1;
      else notes += 1;
    }
    before = page.nextCursor;
  } while (before !== null);
  return { total, bookmarks, notes };
}

async function readLaterState(b: Browser): Promise<{ text: string; pressed: string | null; disabled: boolean }> {
  return b.content<{ text: string; pressed: string | null; disabled: boolean }>(
    `const el = document.querySelector('.record-actions .read-later');
     return { text: el ? el.textContent.trim() : '', pressed: el ? el.getAttribute('aria-pressed') : null, disabled: el ? el.disabled : true };`,
  );
}

/** Хвост строки записей: только положительные части через запятую, нулевых нет. */
function recordsTailOk(tail: string): boolean {
  return tail.split(', ').every((part) => /^(обработано|в очереди|с ошибками) [1-9]\d*$/.test(part));
}

function recordsLineShape(text: string): boolean {
  const parsed = /^(\d+) (?:запись|записи|записей)(?: \(\d+ (?:закладка|закладки|закладок), \d+ (?:заметка|заметки|заметок)\))?(, все обработаны|: (.+))$/.exec(text);
  if (!parsed) return false;
  return parsed[2] === ', все обработаны' || recordsTailOk(parsed[3] ?? '');
}

async function clickBackdrop(b: Browser, x = 20, y = 20): Promise<void> {
  await b.m.send('WebDriver:PerformActions', {
    actions: [
      {
        type: 'pointer',
        id: 'mouse',
        parameters: { pointerType: 'mouse' },
        actions: [
          { type: 'pointerMove', x, y, origin: 'viewport' },
          { type: 'pointerDown', button: 0 },
          { type: 'pointerUp', button: 0 },
        ],
      },
    ],
  });
  await b.m.send('WebDriver:ReleaseActions');
}

export async function ux10dCheck(b: Browser, token: string): Promise<{ ok: boolean; checks: Checks; screenshots: string[] }> {
  const checks: Checks = {};
  const screenshots: string[] = [];
  const originalRect = await b.m.send<WindowRect>('WebDriver:GetWindowRect');
  await b.chrome(`Services.prefs.setIntPref('layout.css.prefers-color-scheme.content-override', 1); return true;`);
  await setWidth(b, 1280, 900);

  // Данные: две похожие закладки, сервис со свёрнутым текстом, длинный заголовок страницы,
  // статья с миниатюрой и заметка.
  const stamp = Date.now().toString(36);
  const similarText =
    'Кеширование ответов сервера: заголовки Cache-Control, ETag и свежесть данных. ' +
    'Условные запросы экономят трафик, а статика с отпечатком в имени кешируется надолго. '.repeat(8);
  // Тексты немного разные: одинаковый непустой текст сервер считает копиями одной страницы.
  const idA = await directCapture(token, `https://10d-${stamp}-a.example/page`, `Похожая запись A ${stamp}`, similarText);
  const idB = await directCapture(token, `https://10d-${stamp}-b.example/page`, `Похожая запись B ${stamp}`, `${similarText} Отличается последняя строка записи B.`);
  const serviceText = 'Текст сервисной страницы со свёрнутым содержимым. '.repeat(18);
  const idService = await directCapture(token, `https://10d-${stamp}-service.example/page`, `Сервисная запись ${stamp}`, serviceText);
  const longTitle = `${Array.from({ length: 65 }, (_, i) => `k${i.toString(36).padStart(4, '0')}`).join(' ')} | Пример`;
  const idOtherTitle = await directCapture(
    token,
    `https://10d-${stamp}-other.example/page`,
    longTitle,
    'Текст страницы с длинным заголовком. Кофе, чай и немного кеширования для правдоподобия. '.repeat(4),
    longTitle,
  );
  checks.saved = Boolean(idA && idB && idService && idOtherTitle);
  if (!idA || !idB || !idService || !idOtherTitle) return { ok: false, checks, screenshots };
  for (const id of [idA, idB, idService, idOtherTitle]) await waitProcessing(id);
  await putType(idService, 'service');
  checks.serviceReady = await waitProcessing(idService);
  const noteId = await createNote(`Заметка этапа 10d ${stamp}\nКороткий текст заметки для проверки «Назад» и Esc.`);
  await waitProcessing(noteId);

  const article = await captureByButton(b, 'fixture-10d-article', b.fx.url('article.html?variant=10d'));
  checks.articleSaved = article.ok && article.recordId !== null;
  const articleId = article.recordId ?? null;
  if (!articleId) return { ok: false, checks, screenshots };
  checks.articleReady = await waitProcessing(articleId);
  const articleRec = await api<FullRecord>(`/api/records/${articleId}`);
  const serviceRec = await api<FullRecord>(`/api/records/${idService}`);
  const otherRec = await api<FullRecord>(`/api/records/${idOtherTitle}`);

  // 1. Ряд действий: «Открыть оригинал ↗» первый, в мета его нет, пилюль и «Прочитано» нет.
  let cardTab = await b.openTab(`${SERVER}/r/${articleId}`, 1800);
  try {
    await waitElement(b, '.record-actions .record-original');
    const actions = await b.content<{
      first: { tag: string; cls: string; text: string; href: string | null; target: string | null; rel: string | null };
      meta: string;
      metaOriginal: boolean;
      marks: number;
      marksWrap: boolean;
      readDone: boolean;
      button: string;
      pressed: string | null;
    }>(
      `const first = document.querySelector('.record-actions')?.firstElementChild;
       const meta = document.querySelector('.record-meta');
       const button = document.querySelector('.record-actions .read-later');
       return {
         first: first
           ? { tag: first.tagName, cls: first.className, text: (first.textContent || '').trim(), href: first.getAttribute('href'), target: first.getAttribute('target'), rel: first.getAttribute('rel') }
           : { tag: 'нет', cls: '', text: '', href: null, target: null, rel: null },
         meta: meta ? meta.textContent || '' : '',
         metaOriginal: Boolean(meta && (meta.textContent || '').includes('Открыть оригинал')),
         marks: document.querySelectorAll('.record-intro .marks, .record-intro .mark').length,
         marksWrap: Boolean(document.querySelector('.record-intro .marks')),
         readDone: [...document.querySelectorAll('button')].some((el) => (el.textContent || '').trim() === 'Прочитано'),
         button: button ? button.textContent.trim() : '',
         pressed: button ? button.getAttribute('aria-pressed') : null,
       };`,
    );
    checks.actionsFirst = actions.first.tag === 'A' && actions.first.cls === 'record-original';
    checks.actionsText = actions.first.text === 'Открыть оригинал ↗';
    checks.actionsHref =
      typeof articleRec.url === 'string' &&
      actions.first.href !== null &&
      new URL(actions.first.href).href === new URL(articleRec.url).href;
    checks.actionsNewTab = actions.first.target === '_blank' && (actions.first.rel ?? '').includes('noopener') && (actions.first.rel ?? '').includes('noreferrer');
    checks.metaNoOriginal = actions.metaOriginal === false;
    checks.cardNoMarks = actions.marks === 0 && !actions.marksWrap;
    checks.cardNoReadDone = actions.readDone === false;
    checks.readLaterStart = actions.button === 'Прочитать позже' && actions.pressed === 'false';
    screenshots.push(await b.screenshotPage(path.join(SCREENS, '10d-card-article.png')));
    screenshots.push(await b.screenshotFullPage(path.join(SCREENS, '10d-card-article-full.png')));

    // 5. Ширина пересказа не шире текста страницы.
    const widths = await b.content<{ ai: number; text: number }>(
      `const ai = document.querySelector('.record-intro .ai-block');
       const text = document.querySelector('article.text');
       return { ai: ai ? ai.getBoundingClientRect().width : -1, text: text ? text.getBoundingClientRect().width : -1 };`,
    );
    checks.aiWidth = widths.ai;
    checks.textWidth = widths.text;
    checks.aiNotWider = widths.ai > 0 && widths.text > 0 && widths.ai <= widths.text + 2;

    // 7. DOM и Tab: заголовок раньше боковой колонки, колонка справа, первый Tab — «Открыть оригинал ↗».
    const layout = await b.content<{ introBeforeSide: boolean; asideRight: boolean }>(
      `const intro = document.querySelector('.record-intro');
       const aside = document.querySelector('aside.record-side');
       return {
         introBeforeSide: Boolean(intro && aside && (intro.compareDocumentPosition(aside) & Node.DOCUMENT_POSITION_FOLLOWING)),
         asideRight: Boolean(intro && aside && aside.getBoundingClientRect().left >= intro.getBoundingClientRect().right),
       };`,
    );
    checks.introBeforeSide = layout.introBeforeSide;
    checks.asideRight = layout.asideRight;
    await b.content(`document.querySelector('a.back')?.focus(); return true;`);
    await pressKey(b, KEY.TAB);
    checks.firstTabOriginal = await b.content<boolean>(
      `return document.activeElement === document.querySelector('a.record-original');`,
    );

    // 2. Переключатель «Прочитать позже»: отметка в API, после перезагрузки та же, второй клик снимает.
    await b.clickElement('.record-actions .read-later');
    const on = await until(async () => {
      const state = await readLaterState(b);
      return state.pressed === 'true' && state.text === '✓ Прочитать позже' && !state.disabled ? state : null;
    }, 10_000, 100);
    checks.laterOn = on !== null;
    checks.laterApiOn = (await until(async () => ((await laterIds()).includes(articleId) ? true : null), 10_000, 200)) === true;
    // После подтверждённой отметки пилюль нет во всей карточке, а не только в заголовке.
    checks.cardNoMarksAfterLater = (await b.content<number>(`return document.querySelectorAll('main.record .marks, main.record .mark').length;`)) === 0;
    screenshots.push(await b.screenshotPage(path.join(SCREENS, '10d-card-later.png')));
    await b.reload(1500);
    await waitElement(b, '.record-actions .read-later');
    const afterReload = await until(async () => {
      const state = await readLaterState(b);
      return state.pressed === 'true' && state.text === '✓ Прочитать позже' ? state : null;
    }, 10_000, 100);
    checks.laterAfterReload = afterReload !== null;
    await b.clickElement('.record-actions .read-later');
    const off = await until(async () => {
      const state = await readLaterState(b);
      return state.pressed === 'false' && state.text === 'Прочитать позже' ? state : null;
    }, 10_000, 100);
    checks.laterOff = off !== null;
    checks.laterApiOff = (await until(async () => (!(await laterIds()).includes(articleId) ? true : null), 10_000, 200)) === true;
  } finally {
    await b.closeTab(cardTab);
  }

  // 4. Заголовок карточки — как на странице, отдельной строки «Заголовок страницы» нет.
  checks.otherApiTitle = otherRec.title === longTitle;
  cardTab = await b.openTab(`${SERVER}/r/${idOtherTitle}`, 1500);
  try {
    await waitElement(b, 'main.record h1');
    checks.otherH1 = (await b.content<string>(`return document.querySelector('main.record h1')?.textContent ?? '';`)) === longTitle;
    checks.otherNoPageTitle = (await b.content<boolean>(`return !document.querySelector('.page-title');`)) === true;
  } finally {
    await b.closeTab(cardTab);
  }

  // 6. Текст страницы: у статьи подпись и видимый текст без кнопки; у сервиса — «~N слов — показать».
  cardTab = await b.openTab(`${SERVER}/r/${articleId}`, 1500);
  try {
    await waitElement(b, '.text-label');
    const articleText = await b.content<{ label: string; toggle: boolean; text: boolean }>(
      `return {
         label: document.querySelector('.text-label')?.textContent ?? '',
         toggle: Boolean(document.querySelector('.text-toggle')),
         text: Boolean(document.querySelector('article.text')),
       };`,
    );
    checks.articleTextLabel = articleText.label.startsWith('Текст страницы · сохранён ');
    checks.articleTextVisible = articleText.text === true;
    checks.articleNoToggle = articleText.toggle === false;
  } finally {
    await b.closeTab(cardTab);
  }
  cardTab = await b.openTab(`${SERVER}/r/${idService}`, 1500);
  try {
    await waitElement(b, '.text-toggle');
    const closed = await b.content<{ label: string; toggle: string; expanded: string | null; text: boolean }>(
      `return {
         label: document.querySelector('.text-label')?.textContent ?? '',
         toggle: document.querySelector('.text-toggle')?.textContent?.trim() ?? '',
         expanded: document.querySelector('.text-toggle')?.getAttribute('aria-expanded') ?? null,
         text: Boolean(document.querySelector('article.text')),
       };`,
    );
    const expectedToggle = `${wordCountLabel(countWords(serviceRec.text))} — показать`;
    checks.serviceTextLabel = closed.label.startsWith('Текст страницы · сохранён ');
    checks.serviceCollapsed = closed.text === false && closed.expanded === 'false';
    checks.serviceToggleText = closed.toggle === expectedToggle;
    checks.serviceToggleExpected = expectedToggle;
    screenshots.push(await b.screenshotPage(path.join(SCREENS, '10d-card-service.png')));
    await b.clickElement('.text-toggle');
    const opened = await until(async () => {
      const state = await b.content<{ toggle: string; expanded: string | null; text: string }>(
        `return {
           toggle: document.querySelector('.text-toggle')?.textContent?.trim() ?? '',
           expanded: document.querySelector('.text-toggle')?.getAttribute('aria-expanded') ?? null,
           text: document.querySelector('article.text')?.textContent ?? '',
         };`,
      );
      return state.expanded === 'true' && state.toggle === 'Скрыть текст' && state.text.includes('Текст сервисной страницы') ? state : null;
    }, 5000, 100);
    checks.serviceOpened = opened !== null;
    screenshots.push(await b.screenshotPage(path.join(SCREENS, '10d-card-service-open.png')));

    // Свернуть обратно: текст скрыт, кнопка снова «~N слов — показать».
    await b.clickElement('.text-toggle');
    checks.serviceCollapsedAgain = (await until(async () => {
      const state = await b.content<{ toggle: string; expanded: string | null; text: boolean }>(
        `return {
           toggle: document.querySelector('.text-toggle')?.textContent?.trim() ?? '',
           expanded: document.querySelector('.text-toggle')?.getAttribute('aria-expanded') ?? null,
           text: Boolean(document.querySelector('article.text')),
         };`,
      );
      return state.expanded === 'false' && state.toggle === expectedToggle && !state.text ? true : null;
    }, 5000, 100)) === true;

    // Смена типа на «статью» разворачивает текст фикстуры в том же документе, без перезагрузки.
    await b.content(`window.__10dNoReload = 1;
      const el = document.querySelector('select.type-select');
      el.value = 'article';
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;`);
    checks.typeChangeExpands = (await until(async () => {
      const state = await b.content<{ toggle: boolean; text: string; visible: boolean; marker: number }>(
        `const article = document.querySelector('article.text');
         return {
           toggle: Boolean(document.querySelector('.text-toggle')),
           text: article ? article.textContent || '' : '',
           visible: Boolean(article && article.offsetParent !== null && article.getBoundingClientRect().height > 0),
           marker: window.__10dNoReload || 0,
         };`,
      );
      return !state.toggle && state.visible && state.text.includes('Текст сервисной страницы') && state.marker === 1 ? true : null;
    }, 20_000, 200)) === true;
    checks.typeChangeApi = (await until(async () => ((await api<FullRecord>(`/api/records/${idService}`)).type === 'article' ? true : null), 10_000, 200)) === true;
  } finally {
    await b.closeTab(cardTab);
  }

  // 3. Назад и Esc: лента → первая карточка → «Похожие» → вторая → назад → первая → Esc → лента с запросом.
  checks.embedIdle = await waitIdleProcessing();
  const similar = await until(async () => {
    const value = await api<SimilarResponse>(`/api/records/${idA}/similar`).catch(() => null);
    return value && value.state === 'ok' && value.items.some((i) => i.id === idB) ? value : null;
  }, 180_000, 1000);
  checks.similarHasSecond = similar !== null;
  const searchUrl = `${SERVER}/?q=${encodeURIComponent(QUERY)}`;
  if (similar) {
    const navTab = await b.openTab(searchUrl, 1800);
    try {
      await waitElement(b, `a.title[href="/r/${idA}"]`);
      await b.clickElement(`a.title[href="/r/${idA}"]`);
      checks.openFirst = await waitUrl(b, `${SERVER}/r/${idA}`);
      checks.similarLinkShown = await waitElement(b, `.similar-item a.title[href="/r/${idB}"]`, true, 30_000);
      checks.backLabelCard = (await b.content<string>(`return document.querySelector('a.back')?.textContent?.trim() ?? '';`)) === '← Назад';
      if (checks.similarLinkShown === true) {
        await b.clickElement(`.similar-item a.title[href="/r/${idB}"]`);
        checks.openSecond = await waitUrl(b, `${SERVER}/r/${idB}`);

        // Esc при открытом меню «⋯» только закрывает меню.
        await b.clickElement('button.menu-toggle');
        checks.menuOpened = await waitElement(b, '.menu-popup[role="menu"]');
        await pressKey(b, KEY.ESCAPE);
        checks.menuEscCloses = checks.menuOpened === true && (await waitElement(b, '.menu-popup', false, 3000));
        checks.menuEscStays = (await b.currentUrl()) === `${SERVER}/r/${idB}`;

        // Esc в поле «Зачем» не уводит со страницы.
        const whySelector = await b.content<string>(`return document.querySelector('.why-add') ? '.why-add' : '.why-filled';`);
        await b.clickElement(whySelector);
        await waitElement(b, 'input.why-input');
        await pressKey(b, KEY.ESCAPE);
        await sleep(300);
        checks.whyEscStays = (await b.currentUrl()) === `${SERVER}/r/${idB}` && (await b.content<boolean>(`return document.activeElement === document.querySelector('input.why-input');`));

        // «← Назад» возвращает на первую карточку, Esc там — в ту же ленту с запросом.
        await b.clickElement('a.back');
        checks.backToFirst = await waitUrl(b, `${SERVER}/r/${idA}`);
        await waitElement(b, 'a.back');
        await pressKey(b, KEY.ESCAPE);
        checks.escToSearch = await waitUrl(b, searchUrl);
      } else {
        checks.openSecond = false;
        checks.menuOpened = false;
        checks.menuEscCloses = false;
        checks.menuEscStays = false;
        checks.whyEscStays = false;
        checks.backToFirst = false;
        checks.escToSearch = false;
      }
    } finally {
      await b.closeTab(navTab);
    }
  } else {
    checks.openFirst = false;
    checks.similarLinkShown = false;
    checks.backLabelCard = false;
    checks.openSecond = false;
    checks.menuOpened = false;
    checks.menuEscCloses = false;
    checks.menuEscStays = false;
    checks.whyEscStays = false;
    checks.backToFirst = false;
    checks.escToSearch = false;
  }

  // Прямо открытая карточка: «← Назад» ведёт на главную.
  const directTab = await b.openTab(`${SERVER}/r/${idB}`, 1500);
  try {
    await waitElement(b, 'a.back');
    await b.clickElement('a.back');
    checks.directBackHome = await waitUrl(b, `${SERVER}/`);
  } finally {
    await b.closeTab(directTab);
  }

  // 8. Миниатюра: отступ от тегов, ширина на 1000, диалог с плотным фоном, «×», Esc и кликом по фону.
  const thumbTab = await b.openTab(`${SERVER}/r/${articleId}`, 1800);
  try {
    await waitElement(b, '.shot-toggle');
    await waitElement(b, '.tags');
    const spacing = await b.content<number>(
      `const tags = document.querySelector('.tags').getBoundingClientRect();
       const shot = document.querySelector('.shot-toggle').getBoundingClientRect();
       return shot.top - tags.bottom;`,
    );
    checks.tagThumbSpacing = spacing;
    checks.tagThumbGap = spacing >= 14;

    await setWidth(b, 1000);
    const narrow = await b.content<number>(`return document.querySelector('.shot-toggle').getBoundingClientRect().width;`);
    checks.thumbWidth1000 = narrow;
    checks.thumbNarrowFits = narrow > 0 && narrow <= 320;
    screenshots.push(await b.screenshotPage(path.join(SCREENS, '10d-card-1000.png')));
    await setWidth(b, 1280, 900);

    const beforeUrl = await b.currentUrl();
    await b.clickElement('.shot-toggle');
    const dialog = await until(async () => {
      const state = await b.content<{
        open: boolean;
        role: string;
        modal: string;
        label: string;
        background: string;
        focusClose: boolean;
        closeText: string;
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
           closeText: close ? (close.textContent || '').trim() : '',
           closeLabel: close ? close.getAttribute('aria-label') ?? '' : '',
           expanded: document.querySelector('button.shot-toggle')?.getAttribute('aria-expanded') ?? null,
         };`,
      );
      return state.open && state.focusClose ? state : null;
    }, 5000, 100);
    const alpha = (color: string): number => {
      if (color.startsWith('rgba(')) {
        const value = Number(color.slice(color.lastIndexOf(',') + 1).replace(')', '').trim());
        return Number.isFinite(value) ? value : 0;
      }
      return color.startsWith('rgb(') ? 1 : 0;
    };
    checks.thumbDialog = dialog !== null && dialog.role === 'dialog' && dialog.modal === 'true' && dialog.label === 'Миниатюра страницы';
    checks.thumbClose = dialog !== null && dialog.closeText === '×' && dialog.closeLabel === 'Закрыть';
    checks.thumbAlpha = dialog !== null ? alpha(dialog.background) : 0;
    checks.thumbOpaque = dialog !== null && typeof checks.thumbAlpha === 'number' && checks.thumbAlpha >= 0.97;
    checks.thumbExpanded = dialog !== null && dialog.expanded === 'true';
    screenshots.push(await b.screenshotPage(path.join(SCREENS, '10d-thumb-dialog.png')));
    await pressKey(b, KEY.ESCAPE);
    checks.thumbEsc = (await until(async () => {
      const state = await b.content<{ open: boolean; expanded: string | null; focused: boolean }>(
        `const button = document.querySelector('button.shot-toggle');
         return { open: Boolean(document.querySelector('.thumb-dialog')), expanded: button.getAttribute('aria-expanded'), focused: document.activeElement === button };`,
      );
      return !state.open && state.expanded === 'false' && state.focused ? true : null;
    }, 3000, 100)) === true;
    checks.thumbUrlKept = (await b.currentUrl()) === beforeUrl;

    await b.clickElement('.shot-toggle');
    checks.thumbBackdropOpened = await waitElement(b, '.thumb-dialog');
    await clickBackdrop(b);
    checks.thumbBackdropCloses = checks.thumbBackdropOpened === true && (await waitElement(b, '.thumb-dialog', false, 3000));
    checks.thumbBackdropUrlKept = (await b.currentUrl()) === beforeUrl;
  } finally {
    await b.closeTab(thumbTab);
  }

  // Тёмная тема: карточка статьи.
  await b.chrome(`Services.prefs.setIntPref('layout.css.prefers-color-scheme.content-override', 0); return true;`);
  const darkTab = await b.openTab(`${SERVER}/r/${articleId}`, 1500);
  try {
    await waitElement(b, '.record-actions');
    checks.darkPaper = (await b.content<string>(`return getComputedStyle(document.body).backgroundColor;`)) !== PAPER;
    screenshots.push(await b.screenshotPage(path.join(SCREENS, '10d-card-dark.png')));
  } finally {
    await b.closeTab(darkTab);
    await b.chrome(`Services.prefs.setIntPref('layout.css.prefers-color-scheme.content-override', 1); return true;`);
  }

  // 9. Настройки: одна строка о записях, без строки «Записей: …» и «Ошибок нет.», смысловой поиск с моделью.
  const counts = await feedCounts();
  const freshStorage = await until(async () => {
    const value = await api<StorageResponse>('/api/storage').catch(() => null);
    return value && value.records.bookmarks === counts.bookmarks && value.records.notes === counts.notes ? value : null;
  }, 60_000, 1000);
  checks.storageFresh = freshStorage !== null;
  const processing = await api<ProcessingResponse>('/api/processing');
  checks.recordsTotalApi = processing.records.total === counts.total;
  const settingsTab = await b.openTab(`${SERVER}/settings`, 1500);
  try {
    await waitElement(b, '.records-count');
    // «Данные» приходят отдельным запросом: дождаться строки со скобками.
    const recordsText = await until(async () => {
      const text = await b.content<string>(`return document.querySelector('.records-count')?.textContent?.trim() ?? '';`);
      return text.includes('(') ? text : null;
    }, 15_000, 200);
    const settings = await b.content<{ records: string; storageRecords: boolean; noErrorsText: boolean; embed: string }>(
      `const text = document.body.textContent || '';
       return {
         records: document.querySelector('.records-count')?.textContent?.trim() ?? '',
         storageRecords: Boolean(document.querySelector('.storage-records')),
         noErrorsText: text.includes('Ошибок нет.'),
         embed: document.querySelector('.embed-state')?.textContent?.trim() ?? '',
       };`,
    );
    checks.settingsRecordsText = settings.records;
    checks.settingsRecordsExpected = recordsLineText(processing.records, freshStorage?.records ?? null);
    checks.settingsRecordsLine = recordsText !== null && settings.records === checks.settingsRecordsExpected;
    checks.settingsRecordsFormat = recordsLineShape(settings.records);
    checks.storageRecordsGone = settings.storageRecords === false;
    checks.noErrorsTextGone = settings.noErrorsText === false;
    checks.settingsEmbed = settings.embed;
    checks.settingsEmbedText =
      settings.embed === embedStateText(processing.embeddings) &&
      settings.embed.startsWith('модель') &&
      (processing.embeddings.model.trim() === '' || settings.embed.includes(`(${processing.embeddings.model})`));
    screenshots.push(await b.screenshotPage(path.join(SCREENS, '10d-settings.png')));
    screenshots.push(await b.screenshotFullPage(path.join(SCREENS, '10d-settings-full.png')));
  } finally {
    await b.closeTab(settingsTab);
  }

  // 10. Заметка: «← Назад», Esc вне поля, Esc в поле не уводит, в меню нет «Прочитано».
  const noteUrl = `${SERVER}/r/${noteId}`;
  let noteTab = await b.openTab(noteUrl, 1500);
  try {
    await waitElement(b, '.note-page');
    checks.noteBackLabel = (await b.content<string>(`return document.querySelector('a.back')?.textContent?.trim() ?? '';`)) === '← Назад';
    screenshots.push(await b.screenshotPage(path.join(SCREENS, '10d-note.png')));
    await b.clickElement('a.back');
    checks.noteBackHome = await waitUrl(b, `${SERVER}/`);
  } finally {
    await b.closeTab(noteTab);
  }
  noteTab = await b.openTab(noteUrl, 1500);
  try {
    await waitElement(b, 'textarea.note-text');
    await b.clickElement('textarea.note-text');
    await pressKey(b, KEY.ESCAPE);
    await sleep(300);
    checks.noteEscInFieldStays = (await b.currentUrl()) === noteUrl;
    await b.content(`if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); return true;`);
    await pressKey(b, KEY.ESCAPE);
    checks.noteEscBack = await waitUrl(b, `${SERVER}/`);
  } finally {
    await b.closeTab(noteTab);
  }
  noteTab = await b.openTab(noteUrl, 1500);
  try {
    await waitElement(b, '.note-page');
    await b.clickElement('button.menu-toggle');
    checks.noteMenuOpened = await waitElement(b, '.menu-popup[role="menu"]');
    const menu = checks.noteMenuOpened
      ? await b.content<string[]>(`return [...document.querySelectorAll('.menu-popup .menu-item')].map((el) => (el.textContent || '').trim());`)
      : [];
    checks.noteMenu = menu.join(' | ');
    checks.noteMenuNoReadDone = menu.every((item) => item !== 'Прочитано');
    checks.noteMenuReadLater = menu.includes('Прочитать позже');
    // Отметка через пункт меню «Прочитать позже», затем проверка по API.
    checks.noteMenuReadLaterClicked =
      checks.noteMenuOpened === true &&
      (await b.content<boolean>(
        `const item = [...document.querySelectorAll('.menu-popup .menu-item')].find((el) => (el.textContent || '').trim() === 'Прочитать позже');
         if (!item) return false;
         item.click();
         return true;`,
      ));
    checks.noteMenuClosed = await waitElement(b, '.menu-popup', false, 3000);
    checks.noteLaterApi =
      (await until(async () => ((await api<FullRecord>(`/api/records/${noteId}`)).readLater ? true : null), 10_000, 200)) === true;
    // Снова открыть меню: пункт стал «Убрать из «Прочитать позже»», «Прочитано» по-прежнему нет.
    await b.clickElement('button.menu-toggle');
    checks.noteMenuReopened = await waitElement(b, '.menu-popup[role="menu"]');
    const menuAfter = await until(async () => {
      const items = await b.content<string[]>(`return [...document.querySelectorAll('.menu-popup .menu-item')].map((el) => (el.textContent || '').trim());`);
      return items.includes('Убрать из «Прочитать позже»') ? items : null;
    }, 10_000, 100);
    checks.noteMenuReadLaterLabel = menuAfter !== null;
    checks.noteMenuNoReadDoneAfter = menuAfter !== null && menuAfter.every((item) => item !== 'Прочитано');
    checks.noteMenuRemoveOnly = menuAfter !== null && !menuAfter.includes('Прочитать позже');
  } finally {
    await b.closeTab(noteTab);
  }

  await b.m.send('WebDriver:SetWindowRect', originalRect);
  await b.chrome(`Services.prefs.clearUserPref('layout.css.prefers-color-scheme.content-override'); return true;`).catch(() => undefined);

  const ok =
    allBooleans(checks) &&
    typeof checks.aiWidth === 'number' &&
    typeof checks.textWidth === 'number' &&
    checks.aiWidth <= checks.textWidth + 2 &&
    typeof checks.tagThumbSpacing === 'number' &&
    checks.tagThumbSpacing >= 14 &&
    typeof checks.thumbWidth1000 === 'number' &&
    checks.thumbWidth1000 <= 320;
  log(`этап 10d: ${JSON.stringify(checks)}`);
  return { ok, checks, screenshots };
}
