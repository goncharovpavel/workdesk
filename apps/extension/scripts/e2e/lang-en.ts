import path from 'node:path';
import { ENGLISH_ASK_ANSWER, ENGLISH_SUMMARY, type FakeAi } from '../lib/fake-ai';
import type { FullRecord } from '@workdesk/shared';
import { sleep } from '../lib/procs';
import { Browser, OPTIONS_URL, SERVER, TMP, api, captureByButton, log, until, type Checks } from './context';
import { allBooleans } from './types';

/**
 * Язык интерфейса: переключение на английский в настройках, английские заголовки главной, карточки и настроек,
 * окошко плагина по-английски после сохранения, английский промпт у поддельного AI, возврат на русский.
 */

const SHOTS = path.join(TMP, 'shots');

/** Язык через API так же, как интерфейс: same-origin, без токена плагина. */
export async function setServerLanguage(language: 'ru' | 'en'): Promise<void> {
  const res = await fetch(`${SERVER}/api/settings/language`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', origin: SERVER, 'sec-fetch-site': 'same-origin' },
    body: JSON.stringify({ language }),
  });
  if (!res.ok) throw new Error(`PUT /api/settings/language: HTTP ${res.status}`);
}

/** Проверка соединения на странице настроек плагина: любой ответ сервера несёт язык, плагин его запоминает. */
async function syncPluginLanguage(b: Browser, language: 'ru' | 'en'): Promise<boolean> {
  const tab = await b.openTab(OPTIONS_URL, 600);
  try {
    await b.content(`document.getElementById('check').click(); return true;`);
    const done = await until(async () => ((await b.content<string>(`return document.documentElement.lang;`)) === language ? true : null), 10_000, 150);
    return done === true;
  } finally {
    await b.closeTab(tab);
  }
}

async function chooseLanguage(b: Browser, language: 'ru' | 'en'): Promise<void> {
  await b.content(`document.querySelector('.language-option[data-lang="' + arguments[0] + '"]').click(); return true;`, [language]);
  await until(async () => ((await b.content<string>(`return document.documentElement.lang;`)) === language ? true : null), 10_000, 150);
  await sleep(900);
}

const text = (b: Browser, css: string): Promise<string> => b.content<string>(`return document.querySelector(arguments[0])?.textContent?.trim() ?? '';`, [css]);

async function screenshotPopup(b: Browser, file: string): Promise<string> {
  const html = await b.inExtension<string>(
    `const clone = popup.document.documentElement.cloneNode(true);
     clone.querySelectorAll('script').forEach((el) => el.remove());
     return '<!doctype html>' + clone.outerHTML;`,
  );
  const fs = await import('node:fs');
  const { pathToFileURL } = await import('node:url');
  const { EXTENSION_DIR } = await import('../lib/procs');
  const preview = path.join(TMP, 'screens', 'popup-preview-en.html');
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

export async function langEnCheck(b: Browser, fake: FakeAi): Promise<{ ok: boolean; checks: Checks; screenshots: string[] }> {
  const checks: Checks = {};
  const screenshots: string[] = [];

  // 1. Переключение в настройках.
  let tab = await b.openTab(`${SERVER}/settings`, 900);
  try {
    checks.startsRu = (await text(b, 'main h1')) === 'Настройки';
    await chooseLanguage(b, 'en');
    checks.settingsEn = (await text(b, 'main h1')) === 'Settings';
    checks.htmlLangEn = (await b.content<string>(`return document.documentElement.lang;`)) === 'en';
    checks.pressedEn = (await b.content<string>(`return document.querySelector('.language-option[aria-pressed="true"]')?.dataset.lang ?? '';`)) === 'en';
    checks.serverEn = ((await (await fetch(`${SERVER}/api/settings/language`, { headers: { 'sec-fetch-site': 'same-origin' } })).json()) as { language: string }).language === 'en';
    screenshots.push(await b.screenshotPage(path.join(SHOTS, 'en-settings.png')));
  } finally {
    await b.closeTab(tab);
  }

  // 2. Главная.
  tab = await b.openTab(`${SERVER}/`, 1200);
  try {
    checks.homeNewNote = (await text(b, 'a.new-note')) === 'New note';
    checks.homeAsk = (await text(b, 'button.ask-button')) === 'Ask AI';
    checks.homeLang = (await b.content<string>(`return document.documentElement.lang;`)) === 'en';
    screenshots.push(await b.screenshotPage(path.join(SHOTS, 'en-home.png')));
  } finally {
    await b.closeTab(tab);
  }

  // 3. Сразу после переключения, без проверки соединения в настройках плагина: окошко узнаёт язык из ответа
  // на собственное сохранение и показывает его по-английски.
  const before = fake.requests.length;
  const page = await captureByButton(b, 'fixture-lang-en', b.fx.url('article.html?variant=lang-en'));
  checks.saved = page.ok;
  checks.popupSavedText = page.popup === 'Saved';
  const id = page.recordId ?? null;
  if (id) {
    // Окошко закрывается в captureByButton, поэтому снимок — отдельным сохранением ниже.
    const aiRequest = await until(
      async () => {
        const fresh = (fake.requests.slice(before) as { messages?: { role: string; content: string }[] }[]).find((r) => (r.messages ?? []).some((m) => /You help sort/.test(m.content)));
        return fresh ?? null;
      },
      60_000,
      500,
    );
    checks.englishPrompt = aiRequest !== null;
    const system = aiRequest?.messages?.find((m) => m.role === 'system')?.content ?? '';
    checks.promptNoRussianInstructions = system !== '' && !/Ты помогаешь|Пиши всё по-русски/.test(system);

    // AI-обработка успешна: поддельный AI ответил по-английски, и сервер принял ответ.
    const processed = await until(async () => ((await api<FullRecord>(`/api/records/${encodeURIComponent(id)}`)).ai?.summary === ENGLISH_SUMMARY ? true : null), 60_000, 500);
    checks.aiEnglishResult = processed === true;

    // 4. Карточка.
    tab = await b.openTab(`${SERVER}/r/${id}`, 1500);
    try {
      checks.cardSummaryEn = (await b.content<string>(`return document.body.innerText;`)).includes(ENGLISH_SUMMARY);
      checks.cardBack = (await b.content<string>(`return document.body.innerText;`)).includes('Back');
      screenshots.push(await b.screenshotPage(path.join(SHOTS, 'en-card.png')));
    } finally {
      await b.closeTab(tab);
    }
  }

  // 5. Окошко после сохранения — снимок.
  const popupTab = await b.openTab(b.fx.url('short.html?variant=lang-en-popup'), 500);
  try {
    await b.clickButton();
    await b.waitPanelOpen(3000);
    const state = await b.waitPopup(30_000, (s) => s.open && s.status !== '' && s.status !== 'Saving…');
    checks.popupStatusSeen = state.status;
    checks.popupStatusSaved = state.status === 'Saved';
    screenshots.push(await screenshotPopup(b, path.join(SHOTS, 'en-popup-saved.png')));
  } finally {
    await b.closePopup().catch(() => undefined);
    await b.closeTab(popupTab);
  }

  // 6. «Ask AI» с ответом.
  tab = await b.openTab(`${SERVER}/?q=${encodeURIComponent('server caching and page freshness')}`, 1500);
  try {
    await b.clickElement('.ask-button');
    const done = await until(async () => ((await b.content<string>(`return document.querySelector('.ask-panel')?.getAttribute('data-phase') ?? '';`)) === 'done' ? true : null), 60_000, 200);
    checks.askDone = done === true;
    const ask = fake.requests.at(-1) as { messages?: { role: string; content: string }[] } | undefined;
    const askSystem = ask?.messages?.find((m) => m.role === 'system')?.content ?? '';
    checks.askPromptEnglish = askSystem !== '' && !/Ты отвечаешь|по-русски/.test(askSystem);
    checks.askAnswerEn = (await b.content<string>(`return document.querySelector('.ask-answer')?.innerText ?? '';`)).replace(/\s+/g, ' ').includes(ENGLISH_ASK_ANSWER.replace(/ \[1\]\.$/, ''));
    screenshots.push(await b.screenshotPage(path.join(SHOTS, 'en-ask.png')));
  } finally {
    await b.closeTab(tab);
  }

  // 7. Назад на русский.
  tab = await b.openTab(`${SERVER}/settings`, 900);
  try {
    await chooseLanguage(b, 'ru');
    checks.settingsRu = (await text(b, 'main h1')) === 'Настройки';
    screenshots.push(await b.screenshotPage(path.join(SHOTS, 'ru-settings.png')));
  } finally {
    await b.closeTab(tab);
  }
  checks.pluginBackRu = await syncPluginLanguage(b, 'ru');

  const ok = allBooleans(checks);
  log(`язык: ${JSON.stringify(checks)}`);
  return { ok, checks, screenshots };
}
