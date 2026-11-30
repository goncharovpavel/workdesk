import path from 'node:path';
import type { FeedResponse, FullRecord } from '@workdesk/shared';
import { sleep } from '../lib/procs';
import { Browser, SCREENS, SERVER, api, log, searchIds, until, type Checks } from './context';

/** Заметки через интерфейс: создание, перезагрузка, правка, «Приватная», поиск, фильтр, удаление. */

export const NOTE_TEXT = 'Заметка сквозного прогона\nВ тексте есть слово дромадер.';

/** Текст элемента страницы приложения (контекст content). */
export async function textOf(b: Browser, css: string): Promise<string> {
  return b.content<string>(`const el = document.querySelector(arguments[0]); return el ? el.textContent : '';`, [css]);
}

export async function waitText(b: Browser, css: string, expected: string, timeoutMs = 10_000): Promise<boolean> {
  return (await until(async () => ((await textOf(b, css)) === expected ? true : null), timeoutMs, 100)) === true;
}

export async function notesCheck(b: Browser): Promise<{ ok: boolean; checks: Checks; screenshot: string | null }> {
  const checks: Checks = {};
  let screenshot: string | null = null;
  const handle = await b.openTab(`${SERVER}/n/new`, 800);
  try {
    // 1. Создать: первый непустой текст создаёт заметку, адрес → /r/:id.
    await b.typeInto('textarea.note-text', NOTE_TEXT);
    checks['1.saved'] = await waitText(b, '.autosave', 'Сохранено');
    const url = await b.currentUrl();
    const id = /\/r\/([A-Za-z0-9_-]+)$/.exec(url)?.[1] ?? null;
    checks['1.url'] = url.replace(SERVER, '');
    if (!id) throw new Error(`адрес не сменился на /r/:id: ${url}`);
    await b.reload(1200);
    const afterReload = await b.content<string>(`return document.querySelector('textarea.note-text')?.value ?? '';`);
    checks['1.textAfterReload'] = afterReload === NOTE_TEXT;
    checks['1.title'] = await textOf(b, 'h1');

    // 2. Правка.
    await b.typeInto('textarea.note-text', ' И ещё слово альпака.');
    checks['2.saved'] = await waitText(b, '.autosave', 'Сохранено');
    const edited = await until(async () => {
      const r = await api<FullRecord>(`/api/records/${id}`);
      return r.text.includes('альпака') ? r : null;
    }, 5000);
    checks['2.textInApi'] = edited !== null;

    // 3. «Приватная» → private в API.
    await b.clickElement('label.private input');
    const priv = await until(async () => ((await api<FullRecord>(`/api/records/${id}`)).private ? true : null), 5000);
    checks['3.private'] = priv === true;

    // 4. Поиск по слову из заметки.
    checks['4.searchDromader'] = (await searchIds('дромадер')).includes(id);
    checks['4.searchAlpaca'] = (await searchIds('альпака')).includes(id);

    // 5. Фильтр «Заметки»: только заметки — в API и в интерфейсе.
    const notes = await api<FeedResponse>('/api/records?filter=notes&limit=100');
    checks['5.apiOnlyNotes'] = notes.items.length > 0 && notes.items.every((i) => i.kind === 'note');
    checks['5.apiHasNote'] = notes.items.some((i) => i.id === id);
    screenshot = await b.screenshotPage(path.join(SCREENS, 'note.png'));
    const list = await b.openTab(`${SERVER}/?f=notes`, 1200);
    try {
      const kinds = await b.content<string[]>(`return [...document.querySelectorAll('li.item')].map((li) => li.dataset.kind);`);
      checks['5.uiKinds'] = [...new Set(kinds)].join(',');
      checks['5.uiOnlyNotes'] = kinds.length > 0 && kinds.every((k) => k === 'note');
      checks['5.uiActiveFilter'] = await textOf(b, '.filter.active');
    } finally {
      await b.closeTab(list);
    }

    // 6. Удалить (меню «⋯» → «Удалить», с подтверждением).
    await b.m.send('WebDriver:SwitchToWindow', { handle, focus: true });
    await b.clickElement('button.menu-toggle');
    await b.clickElement('.menu-item.danger');
    checks['6.confirmAccepted'] = await b.acceptAlert();
    await sleep(800);
    const gone = await until(async () => {
      try {
        await api(`/api/records/${id}`);
        return null;
      } catch (err) {
        return String(err).includes('404') ? true : null;
      }
    }, 5000);
    checks['6.deleted'] = gone === true;
    checks['6.searchAfterDelete'] = (await searchIds('дромадер')).includes(id);
    checks['6.urlAfterDelete'] = (await b.currentUrl()).replace(SERVER, '');
  } finally {
    await b.closeTab(handle);
  }
  const ok =
    checks['1.saved'] === true &&
    checks['1.textAfterReload'] === true &&
    checks['2.saved'] === true &&
    checks['2.textInApi'] === true &&
    checks['3.private'] === true &&
    checks['4.searchDromader'] === true &&
    checks['5.apiOnlyNotes'] === true &&
    checks['5.uiOnlyNotes'] === true &&
    checks['6.deleted'] === true &&
    checks['6.searchAfterDelete'] === false;
  log(`заметки: ${JSON.stringify(checks)}`);
  return { ok, checks, screenshot };
}
