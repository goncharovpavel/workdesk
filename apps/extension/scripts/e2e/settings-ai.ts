import fs from 'node:fs';
import path from 'node:path';
import type { FullRecord } from '@workdesk/shared';
import { FAKE_AI_KEY } from '../lib/fake-ai';
import { sleep } from '../lib/procs';
import { Browser, PORT, SERVER, TMP, api, captureByButton, log, until, type Checks } from './context';
import { setServerLanguage } from './lang-en';
import { allBooleans } from './types';

/**
 * «Настройки → Обработка» и «Плагин»: стереть ключ через форму, сохранить страницу (ждёт в очереди AI),
 * ввести адрес поддельного AI, модель и ключ, «Проверить», «Сохранить» — запись обрабатывается без перезапуска сервера;
 * ключа нет ни в API, ни в логах; «Показать» открывает токен из config.json.
 */

const SHOTS = path.join(TMP, 'shots');
const MASK = '••••••••';

const text = (b: Browser, css: string): Promise<string> => b.content<string>(`return document.querySelector(arguments[0])?.textContent?.trim() ?? '';`, [css]);
const waitText = async (b: Browser, css: string, expected: string, ms = 20_000): Promise<boolean> =>
  (await until(async () => ((await text(b, css)) === expected ? true : null), ms, 150)) === true;

/** Поле, управляемое React: нативный setter и событие input. */
async function setField(b: Browser, css: string, value: string): Promise<void> {
  await b.content(
    `const el = document.querySelector(arguments[0]);
     const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
     set.call(el, arguments[1]); el.dispatchEvent(new Event('input', { bubbles: true })); return true;`,
    [css, value],
  );
}

function readText(file: string): string {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

export async function settingsAiCheck(b: Browser): Promise<{ ok: boolean; checks: Checks; screenshots: string[] }> {
  const checks: Checks = {};
  const screenshots: string[] = [];
  const home = path.join(TMP, 'home');
  const configFile = path.join(home, 'config.json');
  const serverLog = path.join(TMP, 'logs', 'server.log');
  const appLog = path.join(home, 'data', 'logs', 'workdesk.log');
  const startedLines = (): number => (readText(serverLog).match(/Workdesk: http:\/\/localhost/g) ?? []).length;
  const startsBefore = startedLines();
  const fakeUrl = `http://127.0.0.1:${PORT + 3}/v1`;
  const same = { 'sec-fetch-site': 'same-origin' };
  const aiApi = async (): Promise<Record<string, unknown>> => (await fetch(`${SERVER}/api/settings/ai`, { headers: same })).json() as Promise<Record<string, unknown>>;

  // 1. Стереть ключ: «Убрать ключ» с подтверждением.
  let tab = await b.openTab(`${SERVER}/settings`, 900);
  try {
    await until(async () => ((await b.content<boolean>(`return !!document.querySelector('.ai-form');`)) ? true : null), 15_000, 150);
    checks.formShown = await b.content<boolean>(`return !!document.querySelector('.ai-url') && !!document.querySelector('.ai-model') && document.querySelector('.ai-key')?.type === 'password';`);
    checks.keyFieldEmpty = (await b.content<string>(`return document.querySelector('.ai-key').value;`)) === '';
    checks.removeVisible = await b.content<boolean>(`return !!document.querySelector('.ai-remove-key');`);
    await b.clickElement('.ai-remove-key');
    checks.confirmAccepted = await b.acceptAlert();
    checks.statusNotConfigured = await waitText(b, '.ai-state', 'Не настроен: добавьте ключ ниже');
    checks.keyErasedApi = (await aiApi()).keySet === false;
    checks.removeGone = !(await b.content<boolean>(`return !!document.querySelector('.ai-remove-key');`));
    checks.keyErasedInConfig = ((JSON.parse(readText(configFile)) as { ai: { processing: { apiKey: string } } }).ai.processing.apiKey) === '';
  } finally {
    await b.closeTab(tab);
  }

  // 2. Страница-фикстура ждёт в очереди AI.
  const page = await captureByButton(b, 'fixture-settings-ai', b.fx.url('short.html?variant=settings-ai'));
  const id = page.recordId ?? '';
  checks.captured = page.ok && id !== '';
  const before = await api<FullRecord>(`/api/records/${id}`);
  checks.waitsInQueue = before.processing === 'off' && before.aiConfigured === false && before.ai === null;

  // 3. Ввести адрес поддельного AI, модель и ключ; «Проверить»; «Сохранить».
  tab = await b.openTab(`${SERVER}/settings`, 900);
  try {
    await until(async () => ((await b.content<boolean>(`return !!document.querySelector('.ai-form');`)) ? true : null), 15_000, 150);
    await setField(b, '.ai-url', fakeUrl);
    await setField(b, '.ai-model', 'deepseek-flash');
    await b.typeInto('.ai-key', 'wrong-key-0000');
    await b.clickElement('.ai-check');
    checks.checkRejected = await waitText(b, '.ai-message', 'Ключ не принят');
    await setField(b, '.ai-key', '');
    await b.typeInto('.ai-key', FAKE_AI_KEY);
    checks.keyFieldPassword = await b.content<boolean>(`const k = document.querySelector('.ai-key'); return k.type === 'password' && k.autocomplete === 'off';`);
    await b.clickElement('.ai-check');
    checks.checkWorks = await waitText(b, '.ai-message', 'Ключ работает');
    checks.checkSavedNothing = (await aiApi()).keySet === false;
    await b.clickElement('.ai-save');
    checks.savedMessage = await waitText(b, '.ai-message', 'Сохранено');
    checks.statusConfigured = await waitText(b, '.ai-state', 'Настроен (deepseek-flash)');
    checks.keyFieldCleared = (await b.content<string>(`return document.querySelector('.ai-key').value;`)) === '';
    checks.placeholderSet = (await b.content<string>(`return document.querySelector('.ai-key').placeholder;`)) === 'Ключ задан — введите новый, чтобы заменить';
    checks.removeBack = await b.content<boolean>(`return !!document.querySelector('.ai-remove-key');`);
    screenshots.push(await b.screenshotFullPage(path.join(SHOTS, 'ru-settings-ai.png')));

    // 4. Запись обработалась без перезапуска сервера; ключа нет в ответах и логах.
    const done = await until(async () => {
      const rec = await api<FullRecord>(`/api/records/${id}`);
      return rec.processing === 'done' ? rec : rec.processing === 'error' ? rec : null;
    }, 60_000, 400);
    checks.processedWithoutRestart = done?.processing === 'done' && done.ai !== null;
    checks.noRestart = startedLines() === startsBefore;
    const cfg = JSON.parse(readText(configFile)) as { token: string; ai: { processing: { apiKey: string; baseUrl: string }; answers: { apiKey: string } } };
    checks.configHasKey = cfg.ai.processing.apiKey === FAKE_AI_KEY && cfg.ai.answers.apiKey === FAKE_AI_KEY && cfg.ai.processing.baseUrl === fakeUrl;
    const bodies = [
      await (await fetch(`${SERVER}/api/settings/ai`, { headers: same })).text(),
      await (await fetch(`${SERVER}/api/processing`, { headers: same })).text(),
      await (await fetch(`${SERVER}/api/records/${id}`, { headers: same })).text(),
      await (await fetch(`${SERVER}/api/records`, { headers: same })).text(),
    ];
    checks.noKeyInApi = bodies.every((body) => !body.includes(FAKE_AI_KEY));
    await sleep(300);
    checks.noKeyInLogs = !readText(serverLog).includes(FAKE_AI_KEY) && !readText(appLog).includes(FAKE_AI_KEY);
    checks.savedLogged = readText(appLog).includes('AI settings saved (model deepseek-flash; answers too)');

    // 5. «Плагин» → «Показать».
    checks.tokenMaskedAtStart = (await text(b, '.plugin-token-value')) === MASK;
    checks.tokenNotInPage = !(await b.content<string>(`return document.body.innerText;`)).includes(cfg.token);
    await b.clickElement('.token-show');
    checks.tokenShown = await waitText(b, '.plugin-token-value', cfg.token, 10_000);
    checks.tokenHint = (await text(b, '.plugin-token-hint')) === 'Вставьте его в настройках плагина Workdesk в Firefox';
    await b.content(`document.querySelector('.plugin-token-value').scrollIntoView({ block: 'center' }); return true;`);
    screenshots.push(await b.screenshotFullPage(path.join(SHOTS, 'ru-settings-token.png')));
  } finally {
    await b.closeTab(tab);
  }

  // 6. Английский вид и возврат на русский.
  await setServerLanguage('en');
  tab = await b.openTab(`${SERVER}/settings`, 1200);
  try {
    await until(async () => ((await b.content<boolean>(`return !!document.querySelector('.ai-form');`)) ? true : null), 15_000, 150);
    checks.formEn = (await b.content<string>(`return [...document.querySelectorAll('.ai-field > span')].map((e) => e.textContent).join('|');`)) === 'API address|Model|API key';
    checks.statusEn = (await text(b, '.ai-state')) === 'Configured (deepseek-flash)';
    screenshots.push(await b.screenshotFullPage(path.join(SHOTS, 'en-settings-ai.png')));
    await b.clickElement('.token-show');
    checks.tokenEn = (await text(b, '.token-show')) === 'Hide' || (await until(async () => ((await text(b, '.token-show')) === 'Hide' ? true : null), 5000, 100)) === true;
    screenshots.push(await b.screenshotFullPage(path.join(SHOTS, 'en-settings-token.png')));
  } finally {
    await b.closeTab(tab);
    await setServerLanguage('ru');
  }

  const ok = allBooleans(checks);
  log(`settings-ai: ${JSON.stringify(checks)}`);
  return { ok, checks, screenshots };
}
