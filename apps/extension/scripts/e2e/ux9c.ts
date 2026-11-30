import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { JSDOM } from 'jsdom';
import type { CaptureResponse, FullRecord, SearchResponse, TextBlock } from '@workdesk/shared';
import { sleep } from '../lib/procs';
import { Browser, SCREENS, SERVER, TMP, api, captureByButton, log, until, type Checks } from './context';
import { allBooleans } from './types';

/**
 * Этап 9c: разметка сохранённого текста. Настоящий README GitHub (локальная копия) и ручная страница
 * с заголовками, списками, цитатой, кодом и таблицей. Старая запись без блоков и битые блоки — прямыми запросами.
 * Сценарий последний: данные создаёт сам, чужие сценарии не трогает.
 */

type Rect = { x: number; y: number; width: number; height: number };

async function setWidth(b: Browser, width: number, height = 900): Promise<void> {
  const rect = await b.m.send<Rect>('WebDriver:GetWindowRect');
  await b.m.send('WebDriver:SetWindowRect', { x: rect.x, y: rect.y, width, height });
  await sleep(450);
}

async function waitElement(b: Browser, selector: string, timeoutMs = 10_000): Promise<boolean> {
  return (
    (await until(async () => {
      const found = await b.content<boolean>(`return Boolean(document.querySelector(arguments[0]));`, [selector]);
      return found ? true : null;
    }, timeoutMs, 100)) === true
  );
}

async function waitText(b: Browser, selector: string, text: string, timeoutMs = 10_000): Promise<boolean> {
  return (
    (await until(async () => {
      const value = await b.content<string>(`return document.querySelector(arguments[0])?.textContent ?? '';`, [selector]);
      return value.trim() === text ? true : null;
    }, timeoutMs, 100)) === true
  );
}

/** Все сетевые запросы страницы — только на свой сервер. */
async function checkResources(b: Browser): Promise<{ ok: boolean; count: number; bad: string[] }> {
  const urls = await b.content<string[]>(`return performance.getEntriesByType('resource').map((e) => e.name).filter((n) => /^https?:/.test(n));`);
  const bad = urls.filter((u) => new URL(u).origin !== SERVER);
  return { ok: urls.length > 0 && bad.length === 0, count: urls.length, bad: bad.slice(0, 3) };
}

async function record(id: string): Promise<FullRecord> {
  return api<FullRecord>(`/api/records/${id}`);
}

async function searchFts(q: string, id: string): Promise<boolean> {
  const res = await api<SearchResponse>(`/api/search?q=${encodeURIComponent(q)}&limit=20&mode=fts`);
  return res.mode === 'fts' && res.items.some((item) => item.id === id);
}

/** Слово встречается в тексте только внутри блоков указанного типа. */
function onlyInBlocks(text: string, blocks: TextBlock[] | null, word: string, type: TextBlock['type']): boolean {
  if (!blocks) return false;
  let at = text.indexOf(word);
  let found = false;
  while (at >= 0) {
    found = true;
    const block = blocks.find((b) => b.type === type && at >= b.start && at + word.length <= b.end);
    if (!block) return false;
    at = text.indexOf(word, at + word.length);
  }
  return found;
}

/** Блоки покрывают текст без пропусков, кроме пробельных разделителей. */
function blocksCoverText(text: string, blocks: TextBlock[] | null): boolean {
  if (!blocks || blocks.length === 0) return false;
  let pos = 0;
  for (const block of blocks) {
    if (block.start < pos || block.end <= block.start || block.end > text.length) return false;
    if (text.slice(pos, block.start).trim() !== '') return false;
    pos = block.end;
  }
  return text.slice(pos).trim() === '';
}

async function directCapture(token: string, body: Record<string, unknown>): Promise<{ status: number; recordId: string | null }> {
  const res = await fetch(`${SERVER}/api/capture`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-workdesk-token': token },
    body: JSON.stringify(body),
  });
  const json = res.ok ? ((await res.json()) as CaptureResponse) : null;
  return { status: res.status, recordId: json?.recordId ?? null };
}

function basePayload(url: string, text: string, captureId = crypto.randomUUID()): Record<string, unknown> {
  return {
    captureId,
    capturedAt: new Date().toISOString(),
    url,
    tabTitle: 'Фикстура этапа 9c',
    card: { title: 'Фикстура этапа 9c', description: null, siteName: null, pageType: null, publishedAt: null, imageUrl: null },
    text,
    textSource: 'readability',
    extractor: null,
    textTruncated: false,
    discussion: null,
    thumb: null,
  };
}

export async function ux9cCheck(b: Browser, token: string): Promise<{ ok: boolean; checks: Checks; screenshots: string[] }> {
  const checks: Checks = {};
  const screenshots: string[] = [];
  const originalRect = await b.m.send<Rect>('WebDriver:GetWindowRect');
  await b.chrome(`Services.prefs.setIntPref('layout.css.prefers-color-scheme.content-override', 1); return true;`);
  await setWidth(b, 1280);

  const readme = await captureByButton(b, 'fixture-9c-readme', b.fx.url('readme-github.html'));
  const markup = await captureByButton(b, 'fixture-9c-markup', b.fx.url('markup.html'));
  const markupSource = new JSDOM(fs.readFileSync(new URL('../../test-fixtures/markup.html', import.meta.url), 'utf8')).window.document;
  const expectedPre = markupSource.querySelector('article pre')?.textContent ?? '';
  const article = await captureByButton(b, 'fixture-9c-article', b.fx.url('article.html?variant=9c-text'));
  checks.saved = Boolean(readme.recordId && markup.recordId && article.recordId);
  if (!readme.recordId || !markup.recordId || !article.recordId) return { ok: false, checks, screenshots };

  // Старый текст карточки: абзацы по пустой строке, склеенные без разделителей (textContent).
  const articleRecord = await record(article.recordId);
  const legacyText = articleRecord.text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0)
    .join('');
  const articleTab = await b.openTab(`${SERVER}/r/${article.recordId}`, 1500);
  try {
    checks.articleTextSame = await waitElement(b, 'article.text p');
    const textContent = await b.content<string>(`return document.querySelector('article.text')?.textContent ?? '';`);
    checks.articleTextSame = checks.articleTextSame === true && textContent === legacyText;
  } finally {
    await b.closeTab(articleTab);
  }

  const readmeRecord = await record(readme.recordId);
  const markupRecord = await record(markup.recordId);
  checks.readmeBlocks = (readmeRecord.blocks?.length ?? 0) > 0;
  checks.markupBlocks = (markupRecord.blocks?.length ?? 0) > 0;

  // 1. README: заголовки, команда установки, отсутствие мусора GitHub и кнопка «Копировать».
  const readmeTab = await b.openTab(`${SERVER}/r/${readme.recordId}`, 1500);
  try {
    checks.readmeH2 = await waitElement(b, 'article.text h2');
    const readmeUi = await b.content<{ headings: string[]; code: string; text: string; paragraphs: string[] }>(
      `const article = document.querySelector('article.text');
       const pre = article.querySelector('.code-block pre code');
       return {
         headings: [...article.querySelectorAll('h2')].map((h) => h.textContent),
         code: pre ? pre.textContent : '',
         text: article.textContent || '',
         paragraphs: [...article.querySelectorAll('p')].map((p) => p.textContent || ''),
       };`,
    );
    checks.readmeInstallation = readmeUi.headings.includes('Installation');
    checks.readmeCode = readmeUi.code === 'npm install @mozilla/readability';
    checks.readmeNoJunk = !/\bCopy\b/.test(readmeUi.text) && !readmeUi.text.includes('Permalink') && !readmeUi.text.includes('user-content') && !readmeUi.text.includes('#installation');
    checks.readmeTableRows =
      readmeUi.paragraphs.includes('Requirement Version') &&
      readmeUi.paragraphs.includes('Node.js 20+') &&
      readmeUi.paragraphs.includes('Python 3.10+') &&
      !readmeUi.paragraphs.some((p) => p.includes('Node.js 20+') && p.includes('Python 3.10+'));
    const before = await b.content<string>(`return document.querySelector('article.text .code-copy')?.textContent ?? '';`);
    checks.copyInitial = before.trim() === 'Копировать';
    await b.clickElement('article.text .code-copy');
    checks.copyDone = await waitText(b, 'article.text .code-copy', 'Скопировано', 5000);
    screenshots.push(await b.screenshotPage(path.join(SCREENS, '9c-readme-1280.png')));
    const resources = await checkResources(b);
    checks.readmeLocalResources = resources.ok;
    if (resources.bad.length > 0) checks.readmeBadResource = resources.bad.join(' ');
  } finally {
    await b.closeTab(readmeTab);
  }

  // 2. Ручная разметка: заголовки, вложенные списки, цитата, pre с отступами и пустой строкой, таблица, картинка.
  const markupTab = await b.openTab(`${SERVER}/r/${markup.recordId}`, 1500);
  try {
    checks.markupH2 = await waitElement(b, 'article.text h2');
    const card = await b.content<{
      h3: number;
      nestedUl: number;
      ol: number;
      quotes: string[];
      pre: string;
      inlineCode: number;
      itemCode: number;
      tables: number;
      images: number;
      text: string;
      codeWidth: number;
      codeScroll: number;
    }>(
      `const article = document.querySelector('article.text');
       const pre = article.querySelector('.code-block pre');
       const code = pre ? pre.querySelector('code') : null;
       return {
         h3: article.querySelectorAll('h3').length,
         nestedUl: article.querySelectorAll('ul ul').length,
         ol: article.querySelectorAll('ol').length,
         quotes: [...article.querySelectorAll('blockquote p')].map((p) => p.textContent),
         pre: code ? code.textContent : '',
         inlineCode: article.querySelectorAll('p code').length,
         itemCode: article.querySelectorAll('li code').length,
         tables: article.querySelectorAll('table').length,
         images: article.querySelectorAll('img').length,
         text: article.textContent || '',
         codeWidth: pre ? pre.clientWidth : 0,
         codeScroll: pre ? pre.scrollWidth : 0,
       };`,
    );
    checks.markupH3 = card.h3 >= 2;
    checks.markupNestedUl = card.nestedUl >= 1;
    checks.markupOl = card.ol >= 1;
    checks.markupQuote = card.quotes.length === 2 && card.quotes[0]!.startsWith('Сначала собирайте') && card.quotes[1]!.startsWith('Если сборка падает');
    checks.markupPreExact = card.pre === expectedPre;
    checks.markupPreIndent = card.pre.startsWith('    const config = {');
    checks.markupPreBlankLine = card.pre.includes('};\n\n    if (config.mode');
    checks.markupInlineCode = card.inlineCode >= 1 && card.itemCode >= 1;
    checks.markupTableText = card.tables === 0 && card.text.includes('Команда Что делает') && card.text.includes('pnpm test Запускает тесты');
    checks.markupNoImages = card.images === 0;
    const resources = await checkResources(b);
    checks.markupLocalResources = resources.ok;
    if (resources.bad.length > 0) checks.markupBadResource = resources.bad.join(' ');
    screenshots.push(await b.screenshotPage(path.join(SCREENS, '9c-markup-1280.png')));

    await setWidth(b, 500);
    const narrow = await b.content<{ pageWidth: number; inner: number; codeWidth: number; codeScroll: number }>(
      `const pre = document.querySelector('article.text .code-block pre');
       return {
         pageWidth: document.documentElement.scrollWidth,
         inner: window.innerWidth,
         codeWidth: pre ? pre.clientWidth : 0,
         codeScroll: pre ? pre.scrollWidth : 0,
       };`,
    );
    checks.markupNarrowNoPageScroll = narrow.pageWidth <= narrow.inner;
    checks.markupNarrowCodeScrolls = narrow.codeScroll > narrow.codeWidth;
    checks.markupNarrowWidth = `${narrow.pageWidth}/${narrow.inner}`;
    await b.content(`document.querySelector('article.text .code-block pre')?.scrollIntoView({ block: 'center' }); return true;`);
    await sleep(300);
    screenshots.push(await b.screenshotPage(path.join(SCREENS, '9c-markup-500.png')));
    await setWidth(b, 1280);
  } finally {
    await b.closeTab(markupTab);
  }

  // Тёмная тема: те же блоки на бумаге тёмного цвета.
  await b.chrome(`Services.prefs.setIntPref('layout.css.prefers-color-scheme.content-override', 0); return true;`);
  const darkTab = await b.openTab(`${SERVER}/r/${markup.recordId}`, 1200);
  try {
    await waitElement(b, 'article.text .code-block pre');
    screenshots.push(await b.screenshotPage(path.join(SCREENS, '9c-markup-dark.png')));
  } finally {
    await b.closeTab(darkTab);
    await b.chrome(`Services.prefs.setIntPref('layout.css.prefers-color-scheme.content-override', 1); return true;`);
  }

  // 3. Поиск: слово из блока кода и слово из заголовка находят запись; блоки — куски текста.
  checks.searchCodeWord = await searchFts('zebraconfig', markup.recordId);
  checks.searchHeadingWord = await searchFts('Шпаргалка', markup.recordId);
  checks.searchCodeWordOnlyInCode = onlyInBlocks(markupRecord.text, markupRecord.blocks, 'zebraconfig', 'code');
  checks.searchHeadingOnlyInHeading = onlyInBlocks(markupRecord.text, markupRecord.blocks, 'Шпаргалка', 'heading');
  checks.blocksAreSlices = blocksCoverText(readmeRecord.text, readmeRecord.blocks) && blocksCoverText(markupRecord.text, markupRecord.blocks);
  checks.markupBlockTypes = [...new Set((markupRecord.blocks ?? []).map((b) => b.type))].sort().join(',');

  // 4. Старая запись без blocks: абзацы; «Обновить закладку» плагином добавляет блоки.
  const oldUrl = b.fx.url('markup.html?old=1');
  const oldText = 'Старая запись без разметки: сплошной текст, сохранённый прежним плагином. '.repeat(8);
  const oldSaved = await directCapture(token, basePayload(oldUrl, oldText));
  checks.oldSaved = oldSaved.status === 200 && oldSaved.recordId !== null;
  if (oldSaved.recordId) {
    const oldRecord = await record(oldSaved.recordId);
    checks.oldNoBlocks = oldRecord.blocks === null;
    const oldTab = await b.openTab(`${SERVER}/r/${oldSaved.recordId}`, 1500);
    try {
      const view = await b.content<{ paragraphs: number; headings: number; code: number; text: string }>(
        `const article = document.querySelector('article.text');
         return {
           paragraphs: article.querySelectorAll('p').length,
           headings: article.querySelectorAll('h2, h3, h4').length,
           code: article.querySelectorAll('.code-block').length,
           text: article.textContent || '',
         };`,
      );
      checks.oldParagraphs = view.paragraphs > 0 && view.text.includes('Старая запись без разметки');
      checks.oldNoMarkup = view.headings === 0 && view.code === 0;
      screenshots.push(await b.screenshotPage(path.join(SCREENS, '9c-old-record.png')));
    } finally {
      await b.closeTab(oldTab);
    }

    const oldPage = await b.openTab(b.fx.url('markup.html?old=1'), 1000);
    try {
      await b.clickButton();
      const exists = await b.waitPopup(30_000);
      checks.oldExists = exists.status === 'Уже в памяти';
      await b.popupClick('update');
      const updated = await b.waitPopup(30_000);
      checks.oldUpdated = updated.status === 'Обновлено';
    } finally {
      await b.closePopup().catch(() => undefined);
      await b.closeTab(oldPage);
    }
    const after = await record(oldSaved.recordId);
    checks.oldBlocksAfterUpdate = (after.blocks?.length ?? 0) > 0;
    checks.oldTextUpdated = after.text.includes('Сборка проекта');
  }

  // 5. Битые блоки: 200, запись сохранена, blocks null, в логе — blocks dropped.
  const logFile = path.join(TMP, 'home/data/logs/workdesk.log');
  let logOffset = 0;
  try {
    logOffset = fs.statSync(logFile).size;
  } catch {
    logOffset = 0;
  }
  const brokenUrl = b.fx.url('markup.html?broken=1');
  const brokenText = 'Битые блоки не ломают сохранение записи. '.repeat(10);
  const brokenBody = { ...basePayload(brokenUrl, brokenText), blocks: [{ type: 'paragraph', start: 0, end: brokenText.length + 50 }] };
  const broken = await directCapture(token, brokenBody);
  checks.brokenStatus = broken.status === 200 && broken.recordId !== null;
  if (broken.recordId) {
    const saved = await record(broken.recordId);
    checks.brokenBlocksNull = saved.blocks === null;
    checks.brokenTextKept = saved.text === brokenText;
  }
  checks.brokenLogged = (await until(async () => {
    try {
      return fs.readFileSync(logFile).subarray(logOffset).toString('utf8').includes('blocks dropped:') ? true : null;
    } catch {
      return null;
    }
  }, 5000, 100)) === true;

  await setWidth(b, 1280);
  await restoreWidth(b, originalRect);
  await b.chrome(`Services.prefs.clearUserPref('layout.css.prefers-color-scheme.content-override'); return true;`).catch(() => undefined);

  const ok = allBooleans(checks);
  log(`этап 9c: ${JSON.stringify(checks)}`);
  return { ok, checks, screenshots };
}

async function restoreWidth(b: Browser, rect: Rect): Promise<void> {
  await b.m.send('WebDriver:SetWindowRect', rect);
  await sleep(300);
}
