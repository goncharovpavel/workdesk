import crypto from 'node:crypto';
import path from 'node:path';
import type { FullRecord } from '@workdesk/shared';
import { sleep } from '../lib/procs';
import { Browser, SCREENS, SERVER, api, log, until, type Checks } from './context';
import type { ServerControl } from './queue';
import { allBooleans } from './types';

/**
 * Этап 10e: «Зачем» под действиями карточки, видимое пустое поле, розовые совпадения поиска
 * и подсказка о приватности по переключателю.
 */

const KEY = { ENTER: '\uE007', TAB: '\uE004', ESCAPE: '\uE00C' };
const MARKER = 'rgb(232, 245, 90)';
const MATCH = 'rgb(255, 184, 212)';
const MATCH_DARK = 'rgb(217, 139, 176)';
const PRIVATE_HINT_ON = 'Приватная: текст не уходит AI-провайдеру.';
const PRIVATE_HINT_OFF = 'Текст от 200 знаков уходит AI-провайдеру для пересказа. Если это личное — включите «Приватная».';
const NOTE_PENDING = 'Через минуту после последней правки текст уйдёт AI-провайдеру.';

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

async function textOf(b: Browser, selector: string): Promise<string> {
  return b.content<string>(`const el = document.querySelector(arguments[0]); return el ? (el.textContent || '').trim() : '';`, [selector]);
}

async function waitText(b: Browser, selector: string, expected: string, timeoutMs = 10_000): Promise<boolean> {
  return (await until(async () => ((await textOf(b, selector)) === expected ? true : null), timeoutMs, 100)) === true;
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

async function patch(id: string, body: { why?: string | null }): Promise<void> {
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

/** Контраст двух цветов по WCAG. */
function contrast(first: string, second: string): number | null {
  const a = channels(first);
  const b = channels(second);
  if (!a || !b) return null;
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

export async function ux10eCheck(b: Browser, control: ServerControl, token: string): Promise<{ ok: boolean; checks: Checks; screenshots: string[] }> {
  const checks: Checks = {};
  const screenshots: string[] = [];
  const originalRect = await b.m.send<WindowRect>('WebDriver:GetWindowRect');
  await b.chrome(`Services.prefs.setIntPref('layout.css.prefers-color-scheme.content-override', 1); return true;`);
  await setWidth(b, 1280, 900);

  // Заметка для проверки «через минуту»: задержка сервера длинная, чтобы строка гарантированно была видна.
  await control.stop();
  await control.start({ WORKDESK_NOTE_DELAY_MS: '60000' });

  try {
    const stamp = Date.now().toString(36);
    const marker = `маркер10e${stamp}`;
    const text =
      `Текст закладки этапа 10e. Слово ${marker} встречается в сниппете выдачи. ` +
      'Кеширование и заголовки ответа для правдоподобного пересказа. '.repeat(6);
    const id = await directCapture(token, `https://10e-${stamp}.example/page`, `Закладка с зачем ${stamp}`, text);
    checks.saved = id !== null;
    if (!id) return { ok: false, checks, screenshots };
    checks.processing = await waitProcessing(id);
    const reason = `проверка зачем ${stamp}`;

    // 1. «Зачем» — в основном блоке между действиями и пересказом, не в боковой колонке.
    let cardTab = await b.openTab(`${SERVER}/r/${id}`, 1800);
    try {
      await waitElement(b, '.why-add');
      const place = await b.content<{
        whyInIntro: boolean;
        sideAdd: boolean;
        sideFilled: boolean;
        actionsBeforeWhy: boolean;
        whyBeforeAi: boolean;
        actions: Rect;
        why: Rect;
        ai: Rect;
      }>(
        `const intro = document.querySelector('.record-intro');
         const aside = document.querySelector('aside.record-side');
         const actions = document.querySelector('.record-actions');
         const why = document.querySelector('.why-add') || document.querySelector('.why-filled');
         const ai = document.querySelector('.record-intro .ai-block');
         const rect = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; };
         return {
           whyInIntro: Boolean(intro && why && intro.contains(why)),
           sideAdd: Boolean(aside && aside.querySelector('.why-add')),
           sideFilled: Boolean(aside && aside.querySelector('.why-filled')),
           actionsBeforeWhy: Boolean(actions && why && (actions.compareDocumentPosition(why) & Node.DOCUMENT_POSITION_FOLLOWING)),
           whyBeforeAi: Boolean(why && ai && (why.compareDocumentPosition(ai) & Node.DOCUMENT_POSITION_FOLLOWING)),
           actions: rect(actions),
           why: rect(why),
           ai: rect(ai),
         };`,
      );
      checks.whyInIntro = place.whyInIntro;
      checks.whyNotInSide = !place.sideAdd && !place.sideFilled;
      checks.whyAfterActions = place.actionsBeforeWhy;
      checks.whyBeforeAi = place.whyBeforeAi;
      checks.whyBelowActions = place.why.top >= place.actions.bottom - 1;
      checks.whyAboveAi = place.why.bottom <= place.ai.top + 1;

      // 2. Пустое «Зачем» — видимое поле: текст, пунктир, 15 px, широкое.
      const empty = await b.content<{ text: string; border: string; size: string; width: number }>(
        `const el = document.querySelector('.why-add');
         const cs = getComputedStyle(el);
         return { text: (el.textContent || '').trim(), border: cs.borderTopStyle, size: cs.fontSize, width: el.getBoundingClientRect().width };`,
      );
      checks.emptyText = empty.text === '+ Зачем сохранил';
      checks.emptyDashed = empty.border === 'dashed';
      checks.emptyFont = empty.size === '15px';
      checks.emptyWidth = empty.width;
      checks.emptyWide = empty.width >= 400;
      screenshots.push(await b.screenshotPage(path.join(SCREENS, '10e-card-why-empty.png')));

      // 5. Первый Tab после «← Назад» — по-прежнему «Открыть оригинал ↗».
      await b.content(`document.querySelector('a.back')?.focus(); return true;`);
      await pressKey(b, KEY.TAB);
      checks.firstTabOriginal = await b.content<boolean>(`return document.activeElement === document.querySelector('a.record-original');`);

      // 3. Заполненное «Зачем»: ввод через поле, Enter, маркер, значение в API и после перезагрузки.
      await b.clickElement('.why-add');
      await waitElement(b, 'input.why-input');
      await b.typeInto('input.why-input', reason);
      await pressKey(b, KEY.ENTER);
      checks.whySaved = await waitText(b, '.field-status', 'Сохранено');
      await waitElement(b, '.why-filled');
      const filled = await b.content<{ text: string; size: string; background: string; lineHeight: string; padding: string; width: number; max68: number }>(
        `const el = document.querySelector('.why-filled');
         const cs = getComputedStyle(el);
         const probe = document.createElement('span');
         probe.style.fontSize = cs.fontSize;
         probe.style.fontFamily = cs.fontFamily;
         probe.style.whiteSpace = 'nowrap';
         probe.style.position = 'absolute';
         probe.style.visibility = 'hidden';
         probe.textContent = '0'.repeat(68);
         document.body.append(probe);
         const max68 = probe.getBoundingClientRect().width;
         probe.remove();
         return { text: (el.textContent || '').trim(), size: cs.fontSize, background: cs.backgroundColor, lineHeight: cs.lineHeight, padding: cs.paddingTop + ' ' + cs.paddingRight, width: el.getBoundingClientRect().width, max68 };`,
      );
      checks.filledText = filled.text === `Зачем: ${reason}`;
      checks.filledFont = filled.size === '17px';
      checks.filledMarker = filled.background === MARKER;
      checks.filledLineHeight = filled.lineHeight === '24.65px' || Math.abs(Number.parseFloat(filled.lineHeight) - 17 * 1.45) < 0.5;
      checks.filledPadding = filled.padding === '2px 8px';
      checks.filledMaxWidth = filled.width <= filled.max68 + 2;
      checks.whyApi = (await api<FullRecord>(`/api/records/${id}`)).why === reason;
      screenshots.push(await b.screenshotPage(path.join(SCREENS, '10e-card-why-filled.png')));

      await b.reload(1500);
      await waitElement(b, '.why-filled');
      checks.filledAfterReload = (await textOf(b, '.why-filled')) === `Зачем: ${reason}`;
      checks.whyApiAfterReload = (await api<FullRecord>(`/api/records/${id}`)).why === reason;

      // Редактирование: поле с той же шириной; Esc в нём не уводит со страницы.
      await b.clickElement('.why-filled');
      await waitElement(b, 'input.why-input');
      const edit = await b.content<{ value: string; size: string; maxWidth: number }>(
        `const input = document.querySelector('input.why-input');
         const edit = document.querySelector('.why-edit');
         return { value: input.value, size: getComputedStyle(input).fontSize, maxWidth: edit.getBoundingClientRect().width };`,
      );
      checks.editValue = edit.value === reason;
      checks.editFont = edit.size === '17px';
      checks.editWidth68 = edit.maxWidth <= 68 * 9.5;
      screenshots.push(await b.screenshotPage(path.join(SCREENS, '10e-card-why-edit.png')));
      const editUrl = await b.currentUrl();
      await pressKey(b, KEY.ESCAPE);
      await sleep(300);
      checks.whyEscStays =
        (await b.currentUrl()) === editUrl &&
        (await b.content<boolean>(`return document.activeElement === document.querySelector('input.why-input');`));
      await pressKey(b, KEY.ENTER);
      await waitElement(b, 'input.why-input', false, 5000);

      // 4. Узкие ширины: «Зачем» на первом экране и не шире main.
      for (const [width, shot] of [
        [1000, '10e-card-1000.png'],
        [500, '10e-card-500.png'],
      ] as const) {
        await setWidth(b, width);
        await b.content(`window.scrollTo(0, 0); return true;`);
        await sleep(200);
        const narrow = await b.content<{ top: number; left: number; right: number; mainLeft: number; mainRight: number; innerHeight: number }>(
          `const el = document.querySelector('.why-filled');
           const main = document.querySelector('main');
           const r = el.getBoundingClientRect();
           const m = main.getBoundingClientRect();
           return { top: r.top, left: r.left, right: r.right, mainLeft: m.left, mainRight: m.right, innerHeight: window.innerHeight };`,
        );
        checks[`whyVisible${width}`] = narrow.top >= 0 && narrow.top < narrow.innerHeight;
        checks[`whyFits${width}`] = narrow.left >= narrow.mainLeft - 1 && narrow.right <= narrow.mainRight + 1;
        screenshots.push(await b.screenshotPage(path.join(SCREENS, shot)));
      }
      await setWidth(b, 1280, 900);

      // Тёмная карточка: «Зачем» остаётся на маркере.
      await b.chrome(`Services.prefs.setIntPref('layout.css.prefers-color-scheme.content-override', 0); return true;`);
      await sleep(400);
      checks.darkWhyMarker = (await b.content<string>(`return getComputedStyle(document.querySelector('.why-filled')).backgroundColor;`)) === 'rgb(201, 214, 58)';
      screenshots.push(await b.screenshotPage(path.join(SCREENS, '10e-card-dark.png')));
      await b.chrome(`Services.prefs.setIntPref('layout.css.prefers-color-scheme.content-override', 1); return true;`);
    } finally {
      await b.closeTab(cardTab);
    }

    // 6. Совпадения поиска: все mark — розовые, .item-why — лимонный, цвета различаются; тёмная тема — свой розовый.
    const searchTab = await b.openTab(`${SERVER}/?q=${encodeURIComponent(marker)}`, 1800);
    try {
      await waitElement(b, 'mark');
      await waitElement(b, '.item-why');
      await sleep(500);
      const search = await b.content<{
        marks: number;
        wrongMarks: number;
        match: string;
        itemWhy: string;
        ink: string;
        background: string;
      }>(
        `const marks = [...document.querySelectorAll('mark')];
         const itemWhy = document.querySelector('.item-why');
         const first = marks[0];
         return {
           marks: marks.length,
           wrongMarks: marks.filter((el) => getComputedStyle(el).backgroundColor !== '${MATCH}').length,
           match: first ? getComputedStyle(first).backgroundColor : '',
           itemWhy: itemWhy ? getComputedStyle(itemWhy).backgroundColor : '',
           ink: first ? getComputedStyle(first).color : '',
           background: document.body ? getComputedStyle(document.body).backgroundColor : '',
         };`,
      );
      checks.searchMarks = search.marks > 0;
      checks.searchAllMatch = search.wrongMarks === 0;
      checks.searchMarkColor = search.match === MATCH;
      checks.searchWhyMarker = search.itemWhy === MARKER;
      checks.searchColorsDiffer = search.match !== search.itemWhy;
      checks.matchContrast = contrast(search.ink, search.match);
      checks.matchContrastOk = typeof checks.matchContrast === 'number' && checks.matchContrast >= 4.5;
      screenshots.push(await b.screenshotPage(path.join(SCREENS, '10e-search-match.png')));

      await b.chrome(`Services.prefs.setIntPref('layout.css.prefers-color-scheme.content-override', 0); return true;`);
      await sleep(500);
      checks.matchDark = (await b.content<string>(`return getComputedStyle(document.querySelector('mark')).backgroundColor;`)) === MATCH_DARK;
      screenshots.push(await b.screenshotPage(path.join(SCREENS, '10e-search-match-dark.png')));
      await b.chrome(`Services.prefs.setIntPref('layout.css.prefers-color-scheme.content-override', 1); return true;`);
    } finally {
      await b.closeTab(searchTab);
    }

    // 7. Приватность: подсказка по переключателю, сразу; строка «через минуту» — сразу после неё.
    const noteTab = await b.openTab(`${SERVER}/n/new`, 900);
    try {
      await waitElement(b, '.private-hint');
      const hint = await b.content<{ text: string; live: string | null }>(
        `const el = document.querySelector('.private-hint');
         return { text: (el.textContent || '').trim(), live: el.getAttribute('aria-live') };`,
      );
      checks.hintOffNew = hint.text === PRIVATE_HINT_OFF;
      checks.hintLive = hint.live === 'polite';
      await b.clickElement('label.private input');
      checks.hintOn = await waitText(b, '.private-hint', PRIVATE_HINT_ON, 2000);
      await b.clickElement('label.private input');
      checks.hintOffAgain = await waitText(b, '.private-hint', PRIVATE_HINT_OFF, 2000);

      const noteText = `Заметка 10e ${stamp}\n${'Публичный текст от двухсот знаков уходит AI-провайдеру для пересказа. '.repeat(5)}`;
      await b.typeInto('textarea.note-text', noteText);
      checks.noteSaved = await waitText(b, '.autosave', 'Сохранено', 20_000);
      checks.notePendingShown = await waitText(b, '.note-ai-pending', NOTE_PENDING, 10_000);
      checks.pendingAfterHint = await b.content<boolean>(
        `const hint = document.querySelector('.private-hint');
         const pending = document.querySelector('.note-ai-pending');
         return Boolean(hint && pending && hint.nextElementSibling === pending);`,
      );
      checks.hintOffSaved = (await textOf(b, '.private-hint')) === PRIVATE_HINT_OFF;
      screenshots.push(await b.screenshotPage(path.join(SCREENS, '10e-note-public.png')));

      await b.clickElement('label.private input');
      checks.hintOnSaved = await waitText(b, '.private-hint', PRIVATE_HINT_ON, 5000);
      screenshots.push(await b.screenshotPage(path.join(SCREENS, '10e-note-private.png')));
    } finally {
      await b.closeTab(noteTab);
    }
  } finally {
    // Вернуть обычную задержку заметок для остальных сценариев.
    await control.stop();
    await control.start();
    await b.m.send('WebDriver:SetWindowRect', originalRect);
    await b.chrome(`Services.prefs.clearUserPref('layout.css.prefers-color-scheme.content-override'); return true;`).catch(() => undefined);
  }

  const ok =
    allBooleans(checks) &&
    typeof checks.emptyWidth === 'number' &&
    checks.emptyWidth >= 400 &&
    typeof checks.matchContrast === 'number' &&
    checks.matchContrast >= 4.5;
  log(`этап 10e: ${JSON.stringify(checks)}`);
  return { ok, checks, screenshots };
}
