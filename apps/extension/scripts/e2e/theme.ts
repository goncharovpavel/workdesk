import path from 'node:path';
import { Browser, SCREENS, SERVER, log, until, type Checks } from './context';
import { allBooleans } from './types';

/**
 * Тема в настройках: «Внешний вид» — первый раздел; «Светлая» и «Тёмная» перекрывают системную схему,
 * переживают перезагрузку и действуют на главной; «Системная» снова следует ОС.
 */

const LIGHT_PAPER = 'rgb(243, 245, 247)';
const DARK_PAPER = 'rgb(20, 26, 33)';
const KEY = 'workdesk-theme';

/** Firefox: 0 — тёмная системная схема, 1 — светлая. */
async function systemScheme(b: Browser, scheme: 'light' | 'dark'): Promise<void> {
  await b.chrome(`Services.prefs.setIntPref('layout.css.prefers-color-scheme.content-override', ${scheme === 'dark' ? 0 : 1}); return true;`);
}

type ThemeState = { paper: string; attr: string | null; stored: string | null; pressed: string[]; firstH2: string };

async function state(b: Browser): Promise<ThemeState> {
  return b.content<ThemeState>(`return {
    paper: getComputedStyle(document.body).backgroundColor,
    attr: document.documentElement.getAttribute('data-theme'),
    stored: localStorage.getItem(${JSON.stringify(KEY)}),
    pressed: [...document.querySelectorAll('.theme-option:not(.language-option)[aria-pressed="true"]')].map((el) => el.textContent.trim()),
    firstH2: document.querySelector('main h2')?.textContent?.trim() ?? '',
  };`);
}

async function waitPaper(b: Browser, paper: string): Promise<boolean> {
  return (await until(async () => ((await state(b)).paper === paper ? true : null), 5000, 100)) === true;
}

async function clickOption(b: Browser, label: string): Promise<void> {
  await b.content(`[...document.querySelectorAll('.theme-option:not(.language-option)')].find((el) => el.textContent.trim() === arguments[0])?.click(); return true;`, [label]);
}

export async function themeCheck(b: Browser): Promise<{ ok: boolean; checks: Checks; screenshots: string[] }> {
  const checks: Checks = {};
  const screenshots: string[] = [];
  const tab = await b.openTab(`${SERVER}/settings`, 800);
  try {
    await b.content(`localStorage.removeItem(${JSON.stringify(KEY)}); return true;`);
    await systemScheme(b, 'light');
    await b.reload(800);

    let s = await state(b);
    checks.sectionFirst = s.firstH2 === 'Внешний вид';
    checks.defaultSystem = s.pressed.join() === 'Системная' && s.attr === null && s.stored === null;
    checks.systemLight = s.paper === LIGHT_PAPER;

    await systemScheme(b, 'dark');
    checks.systemFollowsDark = await waitPaper(b, DARK_PAPER);

    // Система тёмная — выбираем светлую.
    await clickOption(b, 'Светлая');
    checks.lightApplied = await waitPaper(b, LIGHT_PAPER);
    s = await state(b);
    checks.lightStored = s.stored === 'light' && s.attr === 'light' && s.pressed.join() === 'Светлая';
    screenshots.push(await b.screenshotPage(path.join(SCREENS, 'theme-settings-light.png')));

    await b.reload(800);
    s = await state(b);
    checks.lightAfterReload = s.paper === LIGHT_PAPER && s.pressed.join() === 'Светлая';

    await b.m.navigate(`${SERVER}/`);
    checks.lightOnHome = await waitPaper(b, LIGHT_PAPER);
    screenshots.push(await b.screenshotPage(path.join(SCREENS, 'theme-home-light.png')));

    // Система светлая — выбираем тёмную.
    await b.m.navigate(`${SERVER}/settings`);
    await systemScheme(b, 'light');
    await clickOption(b, 'Тёмная');
    checks.darkApplied = await waitPaper(b, DARK_PAPER);
    s = await state(b);
    checks.darkStored = s.stored === 'dark' && s.attr === 'dark' && s.pressed.join() === 'Тёмная';
    screenshots.push(await b.screenshotPage(path.join(SCREENS, 'theme-settings-dark.png')));

    // «Системная» снимает выбор и снова следует ОС.
    await clickOption(b, 'Системная');
    checks.systemRestored = await waitPaper(b, LIGHT_PAPER);
    s = await state(b);
    checks.systemCleared = s.stored === null && s.attr === null && s.pressed.join() === 'Системная';

    const ok = allBooleans(checks);
    log(`тема: ${JSON.stringify(checks)}`);
    return { ok, checks, screenshots };
  } finally {
    await b.content(`localStorage.removeItem(${JSON.stringify(KEY)}); return true;`).catch(() => undefined);
    await b.chrome(`Services.prefs.clearUserPref('layout.css.prefers-color-scheme.content-override'); return true;`).catch(() => undefined);
    await b.closeTab(tab);
  }
}
