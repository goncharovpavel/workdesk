import path from 'node:path';
import type { FeedResponse } from '@workdesk/shared';
import { Browser, SCREENS, SERVER, api, log, searchIds, until, type Checks } from './context';
import { textOf, waitText } from './notes';

/** «Прочитать позже» и «зачем» в карточке закладки. */

const WHY_WORD = 'гиппопотам';

async function readLaterState(b: Browser): Promise<{ text: string; pressed: string | null; disabled: boolean }> {
  return b.content<{ text: string; pressed: string | null; disabled: boolean }>(
    `const el = document.querySelector('button.read-later');
     return { text: el ? el.textContent.trim() : '', pressed: el ? el.getAttribute('aria-pressed') : null, disabled: el ? el.disabled : true };`,
  );
}

async function inLaterFeed(id: string): Promise<boolean> {
  return (await api<FeedResponse>('/api/records?filter=readLater&limit=100')).items.some((i) => i.id === id);
}

async function laterListIds(b: Browser): Promise<string[]> {
  const handle = await b.openTab(`${SERVER}/?f=later`, 1200);
  try {
    return await b.content<string[]>(`return [...document.querySelectorAll('li.item a.title')].map((a) => a.getAttribute('href').replace('/r/', ''));`);
  } finally {
    await b.closeTab(handle);
  }
}

export async function laterCheck(b: Browser, recordId: string): Promise<{ ok: boolean; checks: Checks; screenshot: string | null }> {
  const checks: Checks = { recordId };
  let screenshot: string | null = null;
  const handle = await b.openTab(`${SERVER}/r/${recordId}`, 1200);
  try {
    // 1. Отметить «Прочитать позже» → фильтр показывает; переключатель включён.
    checks['1.buttonBefore'] = (await readLaterState(b)).text;
    await b.clickElement('button.read-later');
    const on = await until(async () => {
      const state = await readLaterState(b);
      return state.pressed === 'true' && state.text === '✓ Прочитать позже' && !state.disabled ? state : null;
    }, 5000, 100);
    checks['1.buttonAfter'] = on ? '✓ Прочитать позже' : (await readLaterState(b)).text;
    checks['1.pressed'] = on !== null;
    checks['1.apiFilter'] = (await until(async () => ((await inLaterFeed(recordId)) ? true : null), 5000)) === true;
    checks['1.uiFilter'] = (await laterListIds(b)).includes(recordId);

    // 2. «Зачем» в карточке: пустое — кнопка, по нажатию поле; Enter сохраняет, поиск находит по новому слову.
    await b.m.send('WebDriver:SwitchToWindow', { handle, focus: true });
    const whyButton = await b.content<string>(`return document.querySelector('.why-add') ? '.why-add' : '.why-filled';`);
    await b.clickElement(whyButton);
    await b.m.send('WebDriver:ElementClear', { id: await b.element('input.why-input') });
    await b.typeInto('input.why-input', `для проверки слова ${WHY_WORD}`);
    await b.m.send('WebDriver:ElementSendKeys', { id: await b.element('input.why-input'), text: '\uE007' });
    checks['2.whySaved'] = await waitText(b, '.field-status', 'Сохранено');
    checks['2.search'] = (await until(async () => ((await searchIds(WHY_WORD)).includes(recordId) ? true : null), 5000)) === true;
    checks['2.savedLabel'] = await textOf(b, '.record-meta');
    screenshot = await b.screenshotPage(path.join(SCREENS, 'record.png'));

    // 3. Снять отметку → фильтр больше не показывает.
    await b.clickElement('button.read-later');
    const off = await until(async () => {
      const state = await readLaterState(b);
      return state.pressed === 'false' && state.text === 'Прочитать позже' && !state.disabled ? state : null;
    }, 5000, 100);
    checks['3.buttonAfter'] = off ? 'Прочитать позже' : (await readLaterState(b)).text;
    checks['3.pressed'] = off !== null;
    checks['3.apiFilter'] = (await until(async () => ((await inLaterFeed(recordId)) ? null : true), 5000)) === true ? false : true;
    checks['3.uiFilter'] = (await laterListIds(b)).includes(recordId);
  } finally {
    await b.closeTab(handle);
  }
  const ok =
    checks['1.buttonAfter'] === '✓ Прочитать позже' &&
    checks['1.pressed'] === true &&
    checks['1.apiFilter'] === true &&
    checks['1.uiFilter'] === true &&
    checks['2.whySaved'] === true &&
    checks['2.search'] === true &&
    checks['3.buttonAfter'] === 'Прочитать позже' &&
    checks['3.pressed'] === true &&
    checks['3.apiFilter'] === false &&
    checks['3.uiFilter'] === false;
  log(`прочитать позже и зачем: ${JSON.stringify(checks)}`);
  return { ok, checks, screenshot };
}
