import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { FullRecord, ProcessingResponse, SearchResponse } from '@workdesk/shared';
import type { FakeAi } from '../lib/fake-ai';
import { EXTENSION_DIR, sleep } from '../lib/procs';
import { Browser, OPTIONS_URL, SCREENS, SERVER, TMP, api, captureByButton, log, until, type Checks } from './context';
import { setupOptions } from './gestures';
import { textOf, waitText } from './notes';
import type { ServerControl } from './queue';
import { allBooleans } from './types';

/**
 * Этап 10a: окошко (фокус, строка страницы, статусы), настройки плагина, прогрев смысловой модели,
 * тихий повтор поиска, «Ищу…» без прыжка, Enter, пустая выдача и приватная заметка с точным ai_sent_at.
 * Сценарий последний: данные создаёт сам, чужие не трогает.
 */

const KEY = { ENTER: '\uE007' };
const SAVED_TITLE = 'Короткая заметка про чайник';
const FIXTURE_HOST = 'fixtures.test';
const LOADING_NOTICE = 'Смысловой поиск загружается — пока по словам';

async function pressKey(b: Browser, value: string): Promise<void> {
  await b.m.send('WebDriver:PerformActions', {
    actions: [{ type: 'key', id: 'keyboard', actions: [{ type: 'keyDown', value }, { type: 'keyUp', value }] }],
  });
  await b.m.send('WebDriver:ReleaseActions');
}

async function waitTextPart(b: Browser, selector: string, part: string, timeoutMs = 15_000): Promise<boolean> {
  return (
    (await until(async () => {
      const text = await textOf(b, selector).catch(() => '');
      return text.includes(part) ? true : null;
    }, timeoutMs, 100)) === true
  );
}

async function waitGone(b: Browser, selector: string, timeoutMs = 15_000): Promise<boolean> {
  return (
    (await until(async () => {
      const found = await b.content<boolean>(`return Boolean(document.querySelector(arguments[0]));`, [selector]);
      return found ? null : true;
    }, timeoutMs, 100)) === true
  );
}

async function rect(b: Browser, selector: string): Promise<{ top: number; left: number } | null> {
  return b.content<{ top: number; left: number } | null>(
    `const el = document.querySelector(arguments[0]); if (!el) return null; const r = el.getBoundingClientRect(); return { top: r.top, left: r.left };`,
    [selector],
  );
}

/** Снимок окошка: копируем отрисованную страницу (шрифты — рядом), снимаем как вкладку. */
async function screenshotPopup(b: Browser, file: string): Promise<string> {
  const html = await b.inExtension<string>(
    `const clone = popup.document.documentElement.cloneNode(true);
     clone.querySelectorAll('script').forEach((el) => el.remove());
     return '<!doctype html>' + clone.outerHTML;`,
  );
  const preview = path.join(TMP, 'screens', 'popup-preview.html');
  fs.mkdirSync(path.dirname(preview), { recursive: true });
  fs.writeFileSync(preview, html);
  fs.cpSync(path.join(EXTENSION_DIR, 'dist/fonts'), path.join(TMP, 'screens', 'fonts'), { recursive: true });
  const tab = await b.openTab(pathToFileURL(preview).href, 400);
  try {
    return await b.screenshotPage(file);
  } finally {
    await b.closeTab(tab);
  }
}

async function directCapture(token: string, url: string, text: string): Promise<string | null> {
  const res = await fetch(`${SERVER}/api/capture`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-workdesk-token': token },
    body: JSON.stringify({
      captureId: crypto.randomUUID(),
      capturedAt: new Date().toISOString(),
      url,
      tabTitle: 'Пустая выдача этапа 10a',
      card: { title: 'Пустая выдача этапа 10a', description: null, siteName: null, pageType: null, publishedAt: null, imageUrl: null },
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

async function waitIdleProcessing(timeoutMs = 60_000): Promise<boolean> {
  return (
    (await until(async () => {
      const p = await api<ProcessingResponse>('/api/processing');
      const busy = p.jobs.ai.pending + p.jobs.ai.running + p.jobs.embed.pending + p.jobs.embed.running;
      return busy === 0 ? true : null;
    }, timeoutMs, 300)) === true
  );
}

async function processingState(): Promise<ProcessingResponse> {
  return api<ProcessingResponse>('/api/processing');
}

async function waitRecord(id: string, probe: (r: FullRecord) => boolean, timeoutMs = 30_000): Promise<FullRecord | null> {
  return until(async () => {
    const rec = await api<FullRecord>(`/api/records/${id}`).catch(() => null);
    return rec && probe(rec) ? rec : null;
  }, timeoutMs, 250);
}

async function typeNote(b: Browser, text: string): Promise<void> {
  await b.content(
    `const ta = document.querySelector('textarea.note-text');
     const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
     set.call(ta, arguments[0]); ta.dispatchEvent(new Event('input', { bubbles: true }));`,
    [text],
  );
}

async function noteId(b: Browser): Promise<string> {
  return /\/r\/([A-Za-z0-9_-]+)$/.exec(await b.currentUrl())?.[1] ?? '';
}

async function borderLeft(b: Browser): Promise<string> {
  return b.content<string>(`return getComputedStyle(document.querySelector('textarea.note-text')).borderLeftWidth;`);
}

export async function ux10aCheck(
  b: Browser,
  fake: FakeAi,
  control: ServerControl,
  token: string,
): Promise<{ ok: boolean; checks: Checks; screenshots: string[] }> {
  const checks: Checks = {};
  const screenshots: string[] = [];
  const originalRect = await b.m.send<{ x: number; y: number; width: number; height: number }>('WebDriver:GetWindowRect');
  await b.chrome(`Services.prefs.setIntPref('layout.css.prefers-color-scheme.content-override', 1); return true;`);
  await b.m.send('WebDriver:SetWindowRect', { x: originalRect.x, y: originalRect.y, width: 1280, height: 900 });
  await sleep(400);

  // Данные сценария: статья с «кешированием» — для поиска, Enter и «Спросить AI» из пустой выдачи.
  const article = await captureByButton(b, 'fixture-10a-article', b.fx.url('article.html?variant=10a'));
  checks.articleSaved = article.ok && Boolean(article.recordId);
  // Уникальное слово только в закладке: в «Заметках» по нему пусто, а «Спросить AI» ищет по всей базе.
  const emptyMarker = `uq10aempty${Date.now().toString(36)}`;
  checks.emptySeed = (await directCapture(token, `https://example.com/10a-empty-${Date.now().toString(36)}`, `Уникальное слово ${emptyMarker} для проверки пустой выдачи.`)) !== null;

  // 1. Окошко: фокус, плейсхолдер, строка страницы, «Сохранено», прозрачный фон статуса.
  // Задержка приёма (только для снимка «Сохраняю…») на время раздела.
  await waitIdleProcessing();
  await control.stop();
  await control.start({ WORKDESK_CAPTURE_DELAY_MS: '1500' });
  const savedTab = await b.openTab(b.fx.url('short.html?variant=10a-popup-saved'), 500);
  try {
    await b.clickButton();
    await b.waitPanelOpen(3000);
    // Фокус ставится сразу после первой отрисовки окошка; окно открылось чуть раньше, чем отработал скрипт —
    // ждём до 1 с, но ещё до ответа фона (приём задержан на 1,5 с), то есть без участия пользователя.
    const focusStart = Date.now();
    const focused = await until(async () => ((await b.popupState()).focused === 'why' ? true : null), 1000, 50);
    checks.popupFocusWhy = focused === true;
    checks.popupFocusMs = Date.now() - focusStart;
    checks.popupPlaceholder = (await b.inExtension<string>(`return popup.document.getElementById('why').placeholder;`)) === 'Необязательно. Enter — готово';
    screenshots.push(await screenshotPopup(b, path.join(SCREENS, '10a-popup-saving.png')));
    const saved = await b.waitPopup(30_000);
    checks.popupSaved = saved.status === 'Сохранено';
    checks.popupPageTitle = saved.page.includes(SAVED_TITLE);
    checks.popupPageHost = saved.page.includes(FIXTURE_HOST) && !saved.page.includes(`www.${FIXTURE_HOST}`);
    checks.popupStatusPlain = saved.statusBackground === 'transparent' || saved.statusBackground === 'rgba(0, 0, 0, 0)';
    screenshots.push(await screenshotPopup(b, path.join(SCREENS, '10a-popup-saved.png')));
    // Тёмная тема того же окошка (уже «Уже в памяти» — вид тот же).
    await b.chrome(`Services.prefs.setIntPref('layout.css.prefers-color-scheme.content-override', 0); return true;`);
    await sleep(250);
    screenshots.push(await screenshotPopup(b, path.join(SCREENS, '10a-popup-saved-dark.png')));
    await b.chrome(`Services.prefs.setIntPref('layout.css.prefers-color-scheme.content-override', 1); return true;`);
  } finally {
    await b.closePopup().catch(() => undefined);
    await b.closeTab(savedTab);
  }

  // 2. Неверный токен (401): сохранение ждёт в очереди — «Ждёт в очереди…», подсказка, фокус на настройках, строки страницы нет.
  await setupOptions(b, 'bad-token');
  const errorTab = await b.openTab(b.fx.url('short.html?variant=10a-popup-error'), 500);
  try {
    await b.clickButton();
    const error = await b.waitPopup(30_000);
    checks.popupBadToken = error.status === 'Ждёт в очереди: неверный токен';
    checks.popupBadTokenNote = error.note === 'Исправьте токен в настройках — сохранение уйдёт само.';
    checks.popupBadTokenFocus = error.focused === 'settings';
    checks.popupBadTokenNoPage = error.page === '';
    screenshots.push(await screenshotPopup(b, path.join(SCREENS, '10a-popup-error.png')));
  } finally {
    await b.closePopup().catch(() => undefined);
    await b.closeTab(errorTab);
  }
  await setupOptions(b, token);

  // 3. Сервер недоступен: «Сохранено на этом Mac» и строка про отправку.
  await control.stop();
  const queuedTab = await b.openTab(b.fx.url('short.html?variant=10a-popup-queued'), 500);
  try {
    await b.clickButton();
    const queued = await b.waitPopup(30_000);
    checks.popupQueued = queued.status === 'Сохранено на этом Mac';
    checks.popupQueuedNote = queued.note === 'Отправлю в Workdesk, когда сервер запустится.';
    screenshots.push(await screenshotPopup(b, path.join(SCREENS, '10a-popup-queued.png')));
  } finally {
    await b.closePopup().catch(() => undefined);
    await b.closeTab(queuedTab);
    await control.start();
  }

  // 4. Настройки плагина: заголовок «Очередь» заметно крупнее подписи поля.
  const optionsTab = await b.openTab(OPTIONS_URL, 700);
  try {
    const sizes = await b.content<{ h2: number; label: number; font: string }>(
      `const h2 = document.querySelector('h2');
       const label = document.querySelector('label');
       return { h2: parseFloat(getComputedStyle(h2).fontSize), label: parseFloat(getComputedStyle(label).fontSize), font: getComputedStyle(document.body).fontFamily };`,
    );
    checks.optionsHeading = sizes.h2 - sizes.label >= 3;
    checks.optionsFont = sizes.font.includes('Golos');
    screenshots.push(await b.screenshotPage(path.join(SCREENS, '10a-ext-options.png')));
  } finally {
    await b.closeTab(optionsTab);
  }

  // 5. Прогрев: сервер заново, модель не загружена; главная шлёт warm, модель доходит до loaded.
  await waitIdleProcessing();
  await control.stop();
  await control.start();
  checks.warmStartsIdle = (await processingState()).embeddings.state !== 'loaded';
  const warmTab = await b.openTab(`${SERVER}/`, 300);
  try {
    checks.warmRequest = (await until(async () => {
      const names = await b.content<string[]>(`return performance.getEntriesByType('resource').map((e) => e.name);`);
      return names.some((name) => name.includes('/api/search/warm')) ? true : null;
    }, 2000, 100)) === true;
    checks.warmLoaded = (await until(async () => {
      const p = await processingState();
      return p.embeddings.state === 'loaded' ? true : null;
    }, 60_000, 300)) === true;
    screenshots.push(await b.screenshotPage(path.join(SCREENS, '10a-feed.png')));
  } finally {
    await b.closeTab(warmTab);
  }

  // 6. Тихий повтор: первый эмбеддинг запроса дольше 3 с → плашка, затем без действий hybrid.
  await waitIdleProcessing();
  await control.stop();
  await control.start({ WORKDESK_QUERY_DELAY_MS: '4000' });
  const slowTab = await b.openTab(`${SERVER}/`, 300);
  try {
    await b.content(
      `window.__wdSearch = []; const original = window.fetch;
       window.fetch = (input, init) => {
         const url = typeof input === 'string' ? input : input.url;
         const p = original(input, init);
         if (url.includes('/api/search?')) {
           p.then((r) => r.clone().json().then((b) => window.__wdSearch.push(b)).catch(() => undefined)).catch(() => undefined);
         }
         return p;
       };
       return true;`,
    );
    await b.typeInto('input.search', 'кеширование');
    checks.slowNotice = await waitText(b, '.mode-notice', LOADING_NOTICE, 15_000);
    screenshots.push(await b.screenshotPage(path.join(SCREENS, '10a-search-loading.png')));
    const retried = await until(async () => {
      const state = await b.content<{ notice: string; last: SearchResponse | null }>(
        `return { notice: document.querySelector('.mode-notice')?.textContent ?? '', last: (window.__wdSearch || []).at(-1) || null };`,
      );
      return state.notice === '' && state.last?.mode === 'hybrid' ? state : null;
    }, 35_000, 250);
    checks.silentRetry = retried !== null;
    checks.silentHybrid = retried?.last?.mode === 'hybrid';
    checks.silentRequests = await b.content<number>(`return (window.__wdSearch || []).length;`);
    checks.silentNoticeGone = retried !== null;
  } finally {
    await b.closeTab(slowTab);
  }

  // 7. «Ищу…» внутри поля: строка фильтров не прыгает; scrollbar-gutter стабилен.
  const jumpTab = await b.openTab(`${SERVER}/?q=${encodeURIComponent('кеширование')}`, 1200);
  try {
    await until(async () => ((await b.content<boolean>(`return !document.querySelector('.search-state') && Boolean(document.querySelector('li.item'));`)) ? true : null), 15_000, 100);
    const before = await rect(b, '.filters');
    await b.content(
      `window.__wdFetch = window.fetch;
       window.fetch = (input, init) => {
         const url = typeof input === 'string' ? input : input.url;
         if (url.includes('/api/search')) return new Promise((resolve, reject) => setTimeout(() => window.__wdFetch(input, init).then(resolve, reject), 1200));
         return window.__wdFetch(input, init);
       };
       return true;`,
    );
    await b.typeInto('input.search', ' ');
    const during = await until(async () => {
      const state = await b.content<{ top: number; left: number; pointer: string; parent: boolean } | null>(
        `const el = document.querySelector('.search-state');
         if (!el) return null;
         const r = document.querySelector('.filters').getBoundingClientRect();
         return { top: r.top, left: r.left, pointer: getComputedStyle(el).pointerEvents, parent: el.parentElement?.classList.contains('search-field') === true };`,
      );
      return state ?? null;
    }, 5000, 100);
    const after = await until(async () => {
      const ready = await b.content<boolean>(`return !document.querySelector('.search-state') && Boolean(document.querySelector('li.item'));`);
      return ready ? await rect(b, '.filters') : null;
    }, 15_000, 100);
    checks.filtersBefore = before?.top ?? -1;
    checks.filtersDuring = during?.top ?? -1;
    checks.filtersAfter = after?.top ?? -1;
    checks.noJump = before !== null && during !== null && after !== null && Math.abs(before.top - during.top) <= 1 && Math.abs(before.top - after.top) <= 1;
    checks.searchStateInField = during !== null && during.pointer === 'none' && during.parent;
    checks.scrollbarGutter = await b.content<string>(`return getComputedStyle(document.documentElement).scrollbarGutter;`);
    checks.scrollbarStable = checks.scrollbarGutter === 'stable';
  } finally {
    await b.closeTab(jumpTab);
  }

  // 8. Подпись AI есть в DOM всегда, но при пустом запросе скрыта; Enter открывает первую запись.
  const keyTab = await b.openTab(`${SERVER}/`, 1200);
  try {
    const emptyHint = await b.content<{ visibility: string; aria: string | null } | null>(
      `const el = document.querySelector('.ask-hint');
       return el ? { visibility: getComputedStyle(el).visibility, aria: el.getAttribute('aria-hidden') } : null;`,
    );
    checks.askHintEmpty = emptyHint !== null && emptyHint.visibility === 'hidden' && emptyHint.aria === 'true';
    await b.typeInto('input.search', 'кеширование');
    checks.askHintFilled =
      (await until(async () => {
        const state = await b.content<{ visibility: string; aria: string | null } | null>(
          `const el = document.querySelector('.ask-hint');
           return el ? { visibility: getComputedStyle(el).visibility, aria: el.getAttribute('aria-hidden') } : null;`,
        );
        return state?.visibility === 'visible' && state.aria === null ? true : null;
      }, 5000, 100)) === true;
    const first = (await api<SearchResponse>(`/api/search?q=${encodeURIComponent('кеширование')}&limit=20`)).items[0]?.id ?? '';
    await until(async () => {
      const ready = await b.content<boolean>(`return !document.querySelector('.search-state') && Boolean(document.querySelector('li.item'));`);
      return ready ? true : null;
    }, 20_000, 100);
    await pressKey(b, KEY.ENTER);
    checks.enterOpensFirst = (await until(async () => ((await b.currentUrl()) === `${SERVER}/r/${first}` ? true : null), 10_000, 100)) === true;
    checks.enterFirstId = first;
  } finally {
    await b.closeTab(keyTab);
  }

  // 9. Пустая выдача с фильтром: «Спросить AI» под подсказкой, справа нет подсказки превью, AI получил запрос.
  const emptyTab = await b.openTab(`${SERVER}/?q=${encodeURIComponent(emptyMarker)}&f=notes`, 1500);
  try {
    checks.emptyHint = await waitTextPart(b, 'p.hint', 'Ничего не нашлось в разделе «Заметки».');
    await until(async () => ((await b.content<boolean>(`return Boolean(document.querySelector('.empty-ask'));`)) ? true : null), 10_000, 100);
    checks.emptyAskButton = await b.content<boolean>(`const b = document.querySelector('.empty-ask'); return Boolean(b && b.textContent.trim() === 'Спросить AI');`);
    checks.emptyNoPreviewHint = await b.content<boolean>(`return !document.querySelector('.preview-hint') && !document.querySelector('.read-later-hint');`);
    checks.emptyAllSearch = await b.content<boolean>(`return Boolean(document.querySelector('.all-search'));`);
    screenshots.push(await b.screenshotPage(path.join(SCREENS, '10a-search-empty.png')));
    const beforeAsk = fake.requests.length;
    await b.clickElement('.empty-ask');
    // Именно потоковый вопрос с этим запросом, а не фоновая обработка записей.
    checks.emptyAskSent =
      (await until(
        async () =>
          fake.requests.slice(beforeAsk).some((body) => {
            const json = JSON.stringify(body);
            return json.includes(emptyMarker) && json.includes('"stream":true');
          })
            ? true
            : null,
        20_000,
        200,
      )) === true;
  } finally {
    await b.closeTab(emptyTab);
  }

  // 10. Приватная заметка: до отправки — «Успели», после — дата; строка «через минуту»; линия; превью.
  await waitIdleProcessing();
  await control.stop();
  await control.start({ WORKDESK_NOTE_DELAY_MS: '4000' });
  const markerA = `UX10A-SAFE-${Date.now().toString(36)}`;
  const beforeSafe = fake.requests.length;
  const safeTab = await b.openTab(`${SERVER}/n/new`, 900);
  try {
    await typeNote(b, `${markerA}\n${'Текст заметки до включения приватности. '.repeat(10)}`);
    checks.safeSaved = await waitText(b, '.autosave', 'Сохранено', 15_000);
    await b.clickElement('label.private input');
    checks.safeBorder = (await borderLeft(b)) === '3px';
    checks.safeNotice = await waitText(b, '.private-late', 'Успели: AI этот текст не получал.', 10_000);
    const safeId = await noteId(b);
    screenshots.push(await b.screenshotPage(path.join(SCREENS, '10a-note-private-safe.png')));
    await sleep(5500);
    const safeRec = await waitRecord(safeId, (r) => r.private && r.processing === 'off', 10_000);
    checks.safeNotSent = safeRec !== null && safeRec.aiSentAt === null;
    checks.safeNoAi = !fake.requests.slice(beforeSafe).some((body) => JSON.stringify(body).includes(markerA));
  } finally {
    await b.closeTab(safeTab);
  }

  const markerB = `UX10A-SENT-${Date.now().toString(36)}`;
  const sentTab = await b.openTab(`${SERVER}/n/new`, 900);
  try {
    await typeNote(b, `${markerB}\n${'Текст заметки для отправки в AI. '.repeat(10)}`);
    checks.sentSaved = await waitText(b, '.autosave', 'Сохранено', 15_000);
    checks.sentBorderPublic = (await borderLeft(b)) === '0px';
    checks.pendingLine = await waitText(b, '.note-ai-pending', 'Через минуту после последней правки текст уйдёт AI-провайдеру.', 10_000);
    screenshots.push(await b.screenshotPage(path.join(SCREENS, '10a-note-public.png')));
    const sentId = await noteId(b);
    const done = await waitRecord(sentId, (r) => r.processing === 'done' && r.ai !== null, 30_000);
    checks.sentProcessed = done !== null && done.aiSentAt !== null;
    checks.pendingGone = await waitGone(b, '.note-ai-pending', 12_000);
    checks.sentInAi = fake.requests.some((body) => JSON.stringify(body).includes(markerB));
    await b.clickElement('label.private input');
    checks.sentNotice = (await until(async () => {
      const text = await textOf(b, '.private-late');
      return /^AI получил этот текст \d{1,2} [а-яё]+ в \d{2}:\d{2}\. Отозвать его нельзя\.$/.test(text) ? true : null;
    }, 10_000, 100)) === true;
    checks.sentBorderPrivate = (await borderLeft(b)) === '3px';
    screenshots.push(await b.screenshotPage(path.join(SCREENS, '10a-note-private-sent.png')));
    // Тёмная тема той же страницы.
    await b.chrome(`Services.prefs.setIntPref('layout.css.prefers-color-scheme.content-override', 0); return true;`);
    await sleep(300);
    screenshots.push(await b.screenshotPage(path.join(SCREENS, '10a-note-private-dark.png')));
    await b.chrome(`Services.prefs.setIntPref('layout.css.prefers-color-scheme.content-override', 1); return true;`);
  } finally {
    await b.closeTab(sentTab);
  }

  // Превью приватной заметки на главной: слово «приватная» в строке сведений.
  const previewTab = await b.openTab(`${SERVER}/?q=${encodeURIComponent(markerA)}`, 1500);
  try {
    const noteItem = await until(async () => {
      const id = (await api<SearchResponse>(`/api/search?q=${encodeURIComponent(markerA)}&limit=20`)).items[0]?.id ?? null;
      return id && (await b.content<boolean>(`return Boolean(document.getElementById('feed-item-' + arguments[0]));`, [id])) ? id : null;
    }, 15_000, 200);
    checks.previewFound = noteItem !== null;
    if (noteItem) {
      await b.clickElement(`#feed-item-${noteItem}`);
      checks.previewPrivate = await waitTextPart(b, '.preview-meta', 'приватная', 8000);
      checks.previewPrivateDots = (await textOf(b, '.preview-meta')).split(' · ').includes('приватная');
    }
  } finally {
    await b.closeTab(previewTab);
  }

  // Данные для сценария (приватная заметка из API) не нужны; вернуть ширину и тему.
  await b.m.send('WebDriver:SetWindowRect', originalRect);
  await b.chrome(`Services.prefs.clearUserPref('layout.css.prefers-color-scheme.content-override'); return true;`).catch(() => undefined);

  const ok =
    allBooleans(checks) &&
    typeof checks.silentRequests === 'number' &&
    checks.silentRequests >= 2 &&
    typeof checks.filtersBefore === 'number' &&
    checks.filtersBefore > 0;
  log(`этап 10a: ${JSON.stringify(checks)}`);
  return { ok, checks, screenshots };
}
