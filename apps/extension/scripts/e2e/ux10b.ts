import { execFileSync } from 'node:child_process';
import path from 'node:path';
import type { SearchResponse } from '@workdesk/shared';
import { Browser, SCREENS, SERVER, TMP, api, captureByButton, log, until, type Checks, type PageResult } from './context';
import { sleep } from '../lib/procs';
import { waitEmbedIdle } from './ai';

/**
 * Этап 10b: «Зачем» в векторах поиска и честная подсветка.
 * 1. «Зачем» находит английскую страницу, в тексте которой нет слов запроса; фрагмент — не «Зачем».
 * 2. Смена «Зачем» через PATCH: старый запрос запись не находит, новый — находит.
 * 3. Подсветка: строгая запись — только содержательные слова, мягкая с одной основой — без `<mark>`, «перед» не подсвечен.
 * 4. Заметка с текстом «Зачем» не получает часть why.
 * Сценарий последний: свои данные создаёт сам, чужие не трогает.
 */

const WHY = 'статика для сайтов';
const WHY_QUERY = 'где бесплатно захостить статичный сайт';
const NEW_WHY = 'kubernetes кластер';
const NEW_QUERY = 'как настроить kubernetes кластер';
const SOFT_QUERY = 'как набрать вишлисты в Steam перед релизом';
const CONTENT_PREFIXES = ['набра', 'вишлист', 'steam', 'релиз'];
const STOP_WORDS = new Set(['как', 'в', 'перед']);

const search = (q: string): Promise<SearchResponse> => api<SearchResponse>(`/api/search?q=${encodeURIComponent(q)}&limit=20`);

const snippetWords = (item: SearchResponse['items'][number] | undefined): string[] =>
  item?.snippet?.ranges.map(([start, end]) => item.snippet!.text.slice(start, end)) ?? [];

async function patchWhy(id: string, why: string): Promise<boolean> {
  const res = await fetch(`${SERVER}/api/records/${id}`, {
    method: 'PATCH',
    headers: { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' },
    body: JSON.stringify({ why }),
  });
  return res.ok;
}

async function createNote(text: string): Promise<string> {
  const res = await fetch(`${SERVER}/api/notes`, {
    method: 'POST',
    headers: { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' },
    body: JSON.stringify({ text }),
  });
  if (res.status !== 201) throw new Error(`заметка: HTTP ${res.status}`);
  return ((await res.json()) as { id: string }).id;
}

async function saveWithWhy(b: Browser, id: string, fixture: string, why: string): Promise<{ page: PageResult; recordId: string | null }> {
  const page = await captureByButton(b, id, b.fx.url(fixture));
  if (page.recordId) await patchWhy(page.recordId, why);
  return { page, recordId: page.recordId ?? null };
}

/** Ждёт, пока запись пропадёт из выдачи: пересчёт «Зачем» закончился. */
async function waitAbsent(q: string, id: string, timeoutMs = 30_000): Promise<boolean> {
  return (
    (await until(
      async () => {
        const result = await search(q);
        // Отсутствие засчитывается только в гибридной выдаче: в одной полнотекстовой векторов нет вовсе.
        return result.mode === 'hybrid' && !result.items.some((item) => item.id === id) ? true : null;
      },
      timeoutMs,
      300,
    )) === true
  );
}

async function waitFound(q: string, id: string, timeoutMs = 30_000): Promise<SearchResponse | null> {
  return until(async () => {
    const result = await search(q).catch(() => null);
    // Только гибридная выдача, где запись нашлась векторами: иначе проверка прошла бы и по одним словам.
    const item = result?.mode === 'hybrid' ? result.items.find((i) => i.id === id) : undefined;
    return item && (item.match === 'both' || item.match === 'meaning') ? result : null;
  }, timeoutMs, 300);
}

export async function ux10bCheck(b: Browser): Promise<{ ok: boolean; checks: Checks; screenshots: string[] }> {
  const checks: Checks = {};
  const screenshots: string[] = [];
  const originalRect = await b.m.send<{ x: number; y: number; width: number; height: number }>('WebDriver:GetWindowRect');
  await b.m.send('WebDriver:SetWindowRect', { x: originalRect.x, y: originalRect.y, width: 1280, height: 900 });
  await b.chrome(`Services.prefs.setIntPref('layout.css.prefers-color-scheme.content-override', 1); return true;`);
  await waitEmbedIdle();

  // 1. Английская страница, в тексте нет слов запроса; «Зачем» по-русски — в первой тройке.
  const { recordId: whyId } = await saveWithWhy(b, 'fixture-10b-why', 'sourdough.html?variant=10b', WHY);
  checks.whySaved = whyId !== null;
  if (!whyId) return { ok: false, checks, screenshots };
  await waitEmbedIdle();
  const whyResult = await waitFound(WHY_QUERY, whyId);
  checks.whyFound = whyResult !== null;
  const whyItem = whyResult?.items.find((item) => item.id === whyId);
  const whyRank = whyResult ? whyResult.items.findIndex((item) => item.id === whyId) + 1 : 0;
  checks.whyRank = whyRank;
  checks.whyTop3 = whyRank >= 1 && whyRank <= 3;
  checks.whyShown = whyItem?.why === WHY;
  checks.whySnippet = whyItem?.snippet?.text ?? null;
  checks.whySnippetNotWhy = whyItem?.snippet != null && !whyItem.snippet.text.includes(WHY);
  checks.whyMatch = whyItem?.match ?? null;

  const whyTab = await b.openTab(`${SERVER}/?q=${encodeURIComponent(WHY_QUERY)}`, 1200);
  try {
    checks.whyRowShown = (await until(async () => {
      const row = await b.content<{ why: string; snippet: string } | null>(
        `const row = document.getElementById('feed-item-' + arguments[0]);
         if (!row) return null;
         return { why: row.querySelector('.item-why')?.textContent ?? '', snippet: row.querySelector('.snippet')?.textContent ?? '' };`,
        [whyId],
      );
      return row && row.why === `Зачем: ${WHY}` && row.snippet.trim() !== '' && !row.snippet.includes(WHY) ? row : null;
    }, 15_000, 200)) !== null;
    screenshots.push(await b.screenshotPage(path.join(SCREENS, '10b-search-why.png')));
  } finally {
    await b.closeTab(whyTab);
  }

  // 2. Смена «Зачем» через PATCH: старый запрос больше не находит, новый — в первой тройке.
  checks.whyPatched = await patchWhy(whyId, NEW_WHY);
  checks.oldGone = await waitAbsent(WHY_QUERY, whyId);
  const newResult = await waitFound(NEW_QUERY, whyId);
  checks.newFound = newResult !== null;
  const newItem = newResult?.items.find((item) => item.id === whyId);
  const newRank = newResult ? newResult.items.findIndex((item) => item.id === whyId) + 1 : 0;
  checks.newRank = newRank;
  checks.newTop3 = newRank >= 1 && newRank <= 3;
  checks.newWhyShown = newItem?.why === NEW_WHY;
  checks.newSnippetNotWhy = newItem?.snippet != null && !newItem.snippet.text.includes(NEW_WHY);

  // 3. Подсветка: строгая запись, запись с одной содержательной основой, «перед».
  const strictPage = await captureByButton(b, 'fixture-10b-wishlists', b.fx.url('wishlists.html?variant=10b'));
  const softPage = await captureByButton(b, 'fixture-10b-steam', b.fx.url('steam-review.html?variant=10b'));
  checks.softPagesSaved = Boolean(strictPage.recordId && softPage.recordId);
  const strictId = strictPage.recordId ?? '';
  const softId = softPage.recordId ?? '';
  const workspaces = await until(async () => {
    const result = await search(SOFT_QUERY).catch(() => null);
    if (!result) return null;
    return result.items.some((item) => item.id === strictId) && result.items.some((item) => item.id === softId) ? result : null;
  }, 30_000, 300);
  checks.softSearchHasBoth = workspaces !== null;
  const strictItem = workspaces?.items.find((item) => item.id === strictId);
  const softItem = workspaces?.items.find((item) => item.id === softId);
  const strictWords = snippetWords(strictItem);
  const softWords = snippetWords(softItem);
  checks.strictMarks = strictWords.join(' ');
  checks.softMarks = softWords.join(' ');
  checks.strictHighlightOnlyContent =
    strictWords.length > 0 &&
    strictWords.every((word) => {
      const lower = word.toLowerCase();
      return !STOP_WORDS.has(lower) && CONTENT_PREFIXES.some((prefix) => lower.startsWith(prefix));
    });
  checks.softNoMarks = softWords.length === 0;
  const softPrefix = softItem?.snippet?.text.replace(/…$/, '') ?? '';
  checks.softSnippetFromDescription = softPrefix.length > 0 && (softItem?.description ?? '').startsWith(softPrefix);

  const softTab = await b.openTab(`${SERVER}/?q=${encodeURIComponent(SOFT_QUERY)}`, 1500);
  try {
    checks.domRowsShown =
      (await until(
        async () =>
          (await b.content<boolean>(
            `return [arguments[0], arguments[1]].every((id) => Boolean(document.querySelector('#feed-item-' + id + ' .snippet')));`,
            [strictId, softId],
          ))
            ? true
            : null,
        15_000,
        200,
      )) === true;
    const dom = await b.content<{ strict: string[]; soft: string[]; all: string[] }>(
      `const words = (id) => [...document.querySelectorAll('#feed-item-' + id + ' .snippet mark')].map((m) => m.textContent || '');
       return { strict: words(arguments[0]), soft: words(arguments[1]),
         all: [...document.querySelectorAll('.snippet mark')].map((m) => m.textContent || '') };`,
      [strictId, softId],
    );
    checks.domStrictMarks = dom.strict.join(' ');
    checks.domStrictContent = dom.strict.length > 0 && dom.strict.every((word) => CONTENT_PREFIXES.some((prefix) => word.toLowerCase().startsWith(prefix)));
    checks.domSoftNoMarks = dom.soft.length === 0;
    checks.domNoPered = dom.all.every((word) => word.toLowerCase() !== 'перед');
    screenshots.push(await b.screenshotFullPage(path.join(SCREENS, '10b-search-soft.png')));
    await b.chrome(`Services.prefs.setIntPref('layout.css.prefers-color-scheme.content-override', 0); return true;`);
    await sleep(300);
    screenshots.push(await b.screenshotPage(path.join(SCREENS, '10b-search-soft-dark.png')));
    await b.chrome(`Services.prefs.setIntPref('layout.css.prefers-color-scheme.content-override', 1); return true;`);
  } finally {
    await b.closeTab(softTab);
  }

  // 4. Заметка с тем же текстом, что «Зачем», не получает часть why.
  const noteId = await createNote(WHY);
  await waitEmbedIdle();
  const dbFile = path.join(TMP, 'home', 'data', 'workdesk.db');
  const whyChunks = Number(execFileSync('sqlite3', [dbFile, `SELECT count(*) FROM chunks WHERE record_id = '${noteId}' AND part = 'why';`], { encoding: 'utf8' }).trim());
  const noteWhy = execFileSync('sqlite3', [dbFile, `SELECT coalesce(why, '') FROM records WHERE id = '${noteId}';`], { encoding: 'utf8' }).trim();
  const textChunks = Number(execFileSync('sqlite3', [dbFile, `SELECT count(*) FROM chunks WHERE record_id = '${noteId}' AND part = 'text';`], { encoding: 'utf8' }).trim());
  // Эмбеддинг заметки действительно прошёл: часть text есть, а why — нет.
  checks.noteEmbedded = textChunks > 0;
  checks.noteNoWhyPart = whyChunks === 0;
  checks.noteWhyEmpty = noteWhy === '';

  await b.m.send('WebDriver:SetWindowRect', originalRect);
  await b.chrome(`Services.prefs.clearUserPref('layout.css.prefers-color-scheme.content-override'); return true;`).catch(() => undefined);

  const ok =
    checks.whySaved === true &&
    checks.whyTop3 === true &&
    checks.whyShown === true &&
    checks.whySnippetNotWhy === true &&
    checks.whyRowShown === true &&
    checks.oldGone === true &&
    checks.newTop3 === true &&
    checks.newWhyShown === true &&
    checks.newSnippetNotWhy === true &&
    checks.softSearchHasBoth === true &&
    checks.strictHighlightOnlyContent === true &&
    checks.softNoMarks === true &&
    checks.softSnippetFromDescription === true &&
    checks.domRowsShown === true &&
    checks.domStrictContent === true &&
    checks.domSoftNoMarks === true &&
    checks.domNoPered === true &&
    checks.noteEmbedded === true &&
    checks.noteNoWhyPart === true &&
    checks.noteWhyEmpty === true;
  log(`этап 10b: ${JSON.stringify(checks)}`);
  return { ok, checks, screenshots };
}
