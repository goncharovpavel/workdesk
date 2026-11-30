import path from 'node:path';
import type { FeedResponse, FullRecord, SearchResponse } from '@workdesk/shared';
import type { FakeAi } from '../lib/fake-ai';
import { Browser, SCREENS, SERVER, api, log, until, type Checks, type PageResult } from './context';
import { textOf, waitText } from './notes';
import { point, selectChildren } from './selection';

/**
 * Этап 8: мягкий поиск (часть слов на странице есть, части нет), строгие записи выше добора,
 * «Ничего не нашлось», заголовок заметки из выделения (вкладка → AI) и живой заголовок заметки из приложения.
 * Сценарий последний: данные создаёт сам через API и фикстуры.
 */

const MENU_LABEL = 'Запомнить выделенное';
const TAB_TITLE = 'Страница для выделения';
const EXTRA_QUERY = 'накипь как гиперболоид';
/** Этап 10b: мягкий результат подсвечивается, только если совпало не меньше двух содержательных основ. */
const EXTRA_QUERY_TWO = 'накипь лимонная как гиперболоид';

const snippetWords = (snippet: NonNullable<SearchResponse['items'][number]['snippet']>): string[] =>
  snippet.ranges.map(([start, end]) => snippet.text.slice(start, end));

async function selectionNote(seen: Set<string>): Promise<FullRecord | null> {
  const feed = await api<FeedResponse>('/api/records?filter=notes&limit=100');
  const fresh = feed.items.find((item) => item.noteSource === 'selection' && !seen.has(item.id));
  return fresh ? api<FullRecord>(`/api/records/${fresh.id}`) : null;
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

const search = (q: string): Promise<SearchResponse> => api<SearchResponse>(`/api/search?q=${encodeURIComponent(q)}&limit=20`);

export async function searchSoftCheck(b: Browser, fake: FakeAi, pages: PageResult[]): Promise<{ ok: boolean; checks: Checks; screenshot: string | null }> {
  const checks: Checks = {};
  let screenshot: string | null = null;
  const page = pages.find((p) => p.ok && p.recordId && !p.cardOnly && p.id === 'fixture-short') ?? pages.find((p) => p.ok && p.recordId && !p.cardOnly);
  if (!page?.recordId) throw new Error('нет сохранённой страницы для мягкого поиска');

  // 1. Лишнее слово: нужная страница в первой тройке, подсвечено содержательное слово, служебные — нет.
  const extra = await search(EXTRA_QUERY);
  const extraRank = extra.items.findIndex((item) => item.id === page.recordId) + 1;
  const extraItem = extra.items.find((item) => item.id === page.recordId);
  checks['1.rank'] = extraRank;
  checks['1.top3'] = extraRank >= 1 && extraRank <= 3;
  // Одна содержательная основа из двух — подсветки нет (этап 10b).
  checks['1.oneStemNoMarks'] = extraItem?.snippet != null && extraItem.snippet.ranges.length === 0;
  const extraTwo = await search(EXTRA_QUERY_TWO);
  const twoRank = extraTwo.items.findIndex((item) => item.id === page.recordId) + 1;
  const twoItem = extraTwo.items.find((item) => item.id === page.recordId);
  const words = twoItem?.snippet ? snippetWords(twoItem.snippet) : [];
  checks['1.twoRank'] = twoRank;
  checks['1.twoTop3'] = twoRank >= 1 && twoRank <= 3;
  checks['1.highlighted'] = words.some((word) => word.toLowerCase().startsWith('накип')) && words.some((word) => word.toLowerCase().startsWith('лимон'));
  checks['1.noExtraOrStop'] = words.every((word) => {
    const lower = word.toLowerCase();
    return !lower.includes('гиперболоид') && lower !== 'как';
  });

  // 2. Строгая запись со всеми словами выше записи только с одним словом.
  const strict = await createNote('Строгая запись\nУльтрамарин и фломастер вместе.');
  const partial = await createNote('Слабая запись\nЗдесь только ультрамарин.');
  const both = await search('ультрамарин фломастер');
  const strictRank = both.items.findIndex((item) => item.id === strict) + 1;
  const partialRank = both.items.findIndex((item) => item.id === partial) + 1;
  checks['2.strictFirst'] = strictRank >= 1 && partialRank > strictRank;

  // 3. Запрос из слов, которых нет в фикстурах: пустая выдача и подсказка без фильтра.
  const none = await search('квазар гиперболоид');
  checks['3.apiEmpty'] = none.items.length === 0;
  const emptyTab = await b.openTab(`${SERVER}/?q=${encodeURIComponent('квазар гиперболоид')}`, 1200);
  try {
    const hint = await until(async () => {
      const hints = await b.content<string[]>('return [...document.querySelectorAll("p.hint")].map((p) => p.textContent);');
      return hints.find((text) => text.startsWith('Ничего не нашлось')) ?? null;
    }, 10_000, 200);
    checks['3.uiEmpty'] = hint === 'Ничего не нашлось. Попробуйте короче или другими словами.';
  } finally {
    await b.closeTab(emptyTab);
  }

  // 4. Заметка из выделения: строка со «▸»; сразу — заголовок вкладки, после поддельного AI — AI-заголовок.
  const seen = new Set((await api<FeedResponse>('/api/records?filter=notes&limit=100')).items.filter((item) => item.noteSource === 'selection').map((item) => item.id));
  const tab = await b.openTab(b.fx.url('selection.html'), 1200);
  let note: FullRecord | null = null;
  try {
    await selectChildren(b, '#bullet');
    // Поддельный AI отвечает с задержкой: успеваем увидеть заголовок вкладки до обработки.
    fake.setDelay(2500);
    const [x, y] = await point(b, '#bullet');
    const t0 = Date.now();
    await b.contextMenuItem(MENU_LABEL, x, y);
    const badge = await b.waitBadge(t0, 20_000);
    checks['4.badge'] = `${badge.badge} ${badge.title}`;
    const before = await until(async () => selectionNote(seen), 10_000, 100);
    checks['4.feedTitleBefore'] = before?.title ?? null;
    checks['4.tabTitleBeforeAi'] = before?.title === TAB_TITLE;
    note = await until(async () => {
      const current = before ? await api<FullRecord>(`/api/records/${before.id}`) : null;
      return current && current.processing === 'done' && current.title.startsWith('Выделение:') ? current : null;
    }, 30_000, 250);
    fake.setDelay(0);
    checks['4.aiTitle'] = note?.title ?? null;
    if (note) {
      const feed = await api<FeedResponse>('/api/records?filter=notes&limit=100');
      checks['4.feedTitleAfter'] = feed.items.find((item) => item.id === note!.id)?.title ?? null;
      checks['4.aiTitleInFeed'] = checks['4.feedTitleAfter'] === note.title;
      const noteTab = await b.openTab(`${SERVER}/r/${note.id}`, 1200);
      try {
        checks['4.pageTitle'] = await until(async () => {
          const title = await textOf(b, 'h1');
          return title === note!.title ? title : null;
        }, 5000, 100);
      } finally {
        await b.closeTab(noteTab);
      }
      checks['4.pageTitleMatches'] = checks['4.pageTitle'] === note.title;
    }
  } finally {
    fake.setDelay(0);
    await b.closeTab(tab);
  }

  // 5. Заметка из приложения: заголовок — первая строка и меняется при редактировании.
  const appTab = await b.openTab(`${SERVER}/n/new`, 800);
  try {
    await b.typeInto('textarea.note-text', 'Первая строка заметки\nвторой текст');
    await waitText(b, '.autosave', 'Сохранено');
    checks['5.initialTitle'] = await textOf(b, 'h1');
    const replacement = 'Новая первая строка\nвторой текст';
    await b.content(
      `const ta = document.querySelector('textarea.note-text');
       const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
       set.call(ta, arguments[0]); ta.dispatchEvent(new Event('input', { bubbles: true }));`,
      [replacement],
    );
    await waitText(b, '.autosave', 'Сохранено');
    checks['5.editedTitle'] = await until(async () => ((await textOf(b, 'h1')) === 'Новая первая строка' ? 'Новая первая строка' : null), 5000, 100);
    checks['5.liveTitle'] = checks['5.initialTitle'] === 'Первая строка заметки' && checks['5.editedTitle'] === 'Новая первая строка';
  } finally {
    await b.closeTab(appTab);
  }

  // 6. Скриншот выдачи с лишним словом.
  const shot = await b.openTab(`${SERVER}/?q=${encodeURIComponent(EXTRA_QUERY)}`, 1500);
  try {
    screenshot = await b.screenshotPage(path.join(SCREENS, 'search-soft.png'));
  } finally {
    await b.closeTab(shot);
  }

  const ok =
    checks['1.top3'] === true &&
    checks['1.oneStemNoMarks'] === true &&
    checks['1.twoTop3'] === true &&
    checks['1.highlighted'] === true &&
    checks['1.noExtraOrStop'] === true &&
    checks['2.strictFirst'] === true &&
    checks['3.apiEmpty'] === true &&
    checks['3.uiEmpty'] === true &&
    checks['4.tabTitleBeforeAi'] === true &&
    checks['4.aiTitleInFeed'] === true &&
    checks['4.pageTitleMatches'] === true &&
    checks['5.liveTitle'] === true;
  log(`мягкий поиск и заголовки: ${JSON.stringify(checks)}`);
  return { ok, checks, screenshot };
}
