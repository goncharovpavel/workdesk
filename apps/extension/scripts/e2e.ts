import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { acquireHeavyLock } from '@workdesk/shared/heavy-lock';
import { Browser, EXT_ID, EXT_UUID, PAGES, PORT, REPORT_DIR, SCREENS, SERVER, TMP, captureByButton, log, type PageResult } from './e2e/context';
import { gestureChecks, negativeCheck, setupOptions } from './e2e/gestures';
import { fixturePages, realPageList, realPages } from './e2e/pages';
import { decoyCheck, navigationCheck, popupFields, repeatCheck } from './e2e/popup';
import { queueCheck, type ServerControl } from './e2e/queue';
import { oldRedditCheck } from './e2e/reddit';
import { laterCheck } from './e2e/later';
import { notesCheck } from './e2e/notes';
import { baseline, phraseSearch } from './e2e/search';
import { selectionCheck } from './e2e/selection';
import { updateCheck } from './e2e/update';
import { meaningCheck, privacyCheck, processingCheck, retryCheck, waitEmbedIdle } from './e2e/ai';
import { askChecks } from './e2e/ask';
import { filterCheck, typesCheck } from './e2e/types';
import { similarCheck } from './e2e/similar';
import { storageCheck } from './e2e/storage';
import { searchSoftCheck } from './e2e/search-soft';
import { ux9aCheck } from './e2e/ux9a';
import { ux9bCheck } from './e2e/ux9b';
import { ux9cCheck } from './e2e/ux9c';
import { ux10aCheck } from './e2e/ux10a';
import { ux10bCheck } from './e2e/ux10b';
import { ux10cCheck } from './e2e/ux10c';
import { ux10dCheck } from './e2e/ux10d';
import { ux10eCheck } from './e2e/ux10e';
import { ux10fCheck } from './e2e/ux10f';
import { ux12bCheck } from './e2e/ux12b';
import { themeCheck } from './e2e/theme';
import { langEnCheck, setServerLanguage } from './e2e/lang-en';
import { settingsAiCheck } from './e2e/settings-ai';
import { ux12aCheck } from './e2e/ux12a';
import { FAKE_AI_KEY, startFakeAi, type FakeAi } from './lib/fake-ai';
import { startFirefox } from './lib/firefox';
import { FIXTURE_HOST, startFixtures, type Fixtures } from './lib/fixtures';
import { Marionette } from './lib/marionette';
import { EXTENSION_DIR, REPO_ROOT, sleep, startWorkdeskServer, type Managed } from './lib/procs';

/**
 * Сквозной прогон этапов 3a–12b: только порядок сценариев и запись e2e.json. Сценарии — в scripts/e2e/.
 * Параметры: --port 4801 --tmp <папка> [--pages fixtures|no-reddit|all] [--only-3b | --only-4 | --only-5 | --only-6 | --only-7 | --only-8 | --only-9a | --only-9b | --only-9c | --only-10a | --only-10b | --only-10c | --only-10d | --only-10e | --only-10f | --only-12a | --only-12b | --only-theme | --only-nav].
 * Порты: P — сервер, P+1 — фикстуры, P+2 — Marionette, P+3 — поддельный AI.
 * Сервер: AI — поддельный сервер на P+3, эмбеддинги — настоящая модель из WORKDESK_MODELS_DIR.
 * Отчёт — reports/e2e.json (папка в .gitignore) и копия в <tmp>/e2e-<pages>.json.
 */
const ONLY_3B = process.argv.includes('--only-3b');
const ONLY_4 = process.argv.includes('--only-4');
const ONLY_5 = process.argv.includes('--only-5');
const ONLY_6 = process.argv.includes('--only-6');
const ONLY_7 = process.argv.includes('--only-7');
const ONLY_8 = process.argv.includes('--only-8');
const ONLY_9A = process.argv.includes('--only-9a');
const ONLY_9B = process.argv.includes('--only-9b');
const ONLY_9C = process.argv.includes('--only-9c');
const ONLY_10A = process.argv.includes('--only-10a');
const ONLY_10B = process.argv.includes('--only-10b');
const ONLY_10C = process.argv.includes('--only-10c');
const ONLY_10D = process.argv.includes('--only-10d');
const ONLY_10E = process.argv.includes('--only-10e');
const ONLY_10F = process.argv.includes('--only-10f');
const ONLY_12A = process.argv.includes('--only-12a');
const ONLY_12B = process.argv.includes('--only-12b');
const ONLY_THEME = process.argv.includes('--only-theme');
const ONLY_NAV = process.argv.includes('--only-nav');
const ONLY_LANG = process.argv.includes('--only-lang');
const ONLY_AI = process.argv.includes('--only-ai');
const DEBUG_RUN = ONLY_3B || ONLY_4 || ONLY_5 || ONLY_6 || ONLY_7 || ONLY_8 || ONLY_9A || ONLY_9B || ONLY_9C || ONLY_10A || ONLY_10B || ONLY_10C || ONLY_10D || ONLY_10E || ONLY_10F || ONLY_12A || ONLY_12B || ONLY_THEME || ONLY_NAV || ONLY_LANG || ONLY_AI;

/** Пик RSS процесса сервера (worker эмбеддингов — поток внутри него), опрос раз в секунду через ps. */
function rssSampler(pid: () => number | undefined) {
  const samples: { at: number; mb: number }[] = [];
  const timer = setInterval(() => {
    const p = pid();
    if (p === undefined) return;
    try {
      const kb = Number.parseInt(execFileSync('ps', ['-o', 'rss=', '-p', String(p)], { encoding: 'utf8' }).trim(), 10);
      if (Number.isFinite(kb)) samples.push({ at: Date.now(), mb: Math.round(kb / 1024) });
    } catch {
      /* процесс перезапускается */
    }
  }, 1000);
  timer.unref();
  return {
    stop: () => clearInterval(timer),
    summary: () => ({ firstMb: samples[0]?.mb ?? null, peakMb: samples.reduce((m, s) => Math.max(m, s.mb), 0), samples: samples.length }),
  };
}

/** Сценарии этапа 4; landing — английская фикстура для смыслового поиска. */
async function run4(b: Browser, fake: FakeAi, pages: PageResult[]) {
  const processing = await processingCheck(b);
  const landing = pages.find((p) => p.id === 'fixture-landing')?.recordId ?? null;
  const meaning = await meaningCheck(b, landing);
  const privacy = await privacyCheck(b, fake);
  const retry = await retryCheck(b, fake);
  return { processing, meaning, privacy, retry };
}

/** Сценарии этапа 3b; закладка для «прочитать позже» — первая сохранённая фикстура. */
async function run3b(b: Browser, control: ServerControl, pages: PageResult[]) {
  const notes = await notesCheck(b);
  const selection = await selectionCheck(b, control);
  const bookmark = pages.find((p) => p.ok && p.recordId && !p.cardOnly && p.id.startsWith('fixture-'))?.recordId ?? pages.find((p) => p.recordId)?.recordId;
  if (!bookmark) throw new Error('нет закладки для сценария «прочитать позже»');
  const later = await laterCheck(b, bookmark);
  return { notes, selection, later };
}

async function main(): Promise<void> {
  const lock = await acquireHeavyLock({ label: `stage4-e2e:${PORT}` });
  const home = path.join(TMP, 'home');
  const profile = path.join(TMP, 'profile');
  const logs = path.join(TMP, 'logs');
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(profile, { recursive: true, force: true });
  fs.mkdirSync(logs, { recursive: true });
  const token = crypto.randomBytes(32).toString('base64url');

  let server: Managed | null = null;
  let firefox: Managed | null = null;
  let fixtures: Fixtures | null = null;
  let fake: FakeAi | null = null;
  const m = new Marionette();
  const report: Record<string, unknown> = { startedAt: new Date().toISOString(), port: PORT, pages: PAGES, arch: process.arch, node: process.version };
  let rss: ReturnType<typeof rssSampler> | null = null;
  const control: ServerControl = {
    token,
    start: async (env = {}) => {
      server = await startWorkdeskServer({
        home,
        port: PORT,
        token,
        logFile: path.join(logs, 'server.log'),
        ai: { baseUrl: `http://127.0.0.1:${PORT + 3}/v1`, apiKey: FAKE_AI_KEY, model: 'deepseek-flash' },
        // Обработка заметки после паузы в наборе: 60 с в продукте, 1,5 с в прогоне; сценарий может переопределить.
        env: { WORKDESK_NOTE_DELAY_MS: '1500', ...env },
      });
    },
    stop: async () => {
      await server?.stop();
      server = null;
    },
  };
  try {
    if (!fs.existsSync(path.join(REPO_ROOT, 'apps/web/dist/index.html'))) {
      log('интерфейс не собран: pnpm build:web');
      execFileSync('pnpm', ['--filter', '@workdesk/web', 'build'], { cwd: REPO_ROOT, stdio: 'ignore' });
    }
    // 1. Поддельный AI, сервер, обычная сборка плагина, фикстуры, свой Firefox.
    if (!process.env.WORKDESK_MODELS_DIR) log('внимание: WORKDESK_MODELS_DIR не задан — эмбеддинги будут недоступны');
    fake = await startFakeAi(PORT + 3, path.join(logs, 'fake-ai-requests.jsonl'));
    await control.start();
    rss = rssSampler(() => (server as Managed | null)?.child.pid);
    log(`сервер ${SERVER}`);
    execFileSync(process.execPath, ['--import', 'tsx', 'scripts/build.ts'], { cwd: EXTENSION_DIR, stdio: 'ignore' });
    fixtures = await startFixtures(PORT + 1);
    firefox = startFirefox({
      profileDir: profile,
      logFile: path.join(logs, 'firefox.log'),
      marionettePort: PORT + 2,
      prefs: {
        // frame.test — второй хост фикстур: чужой кадр на странице выделения.
        'network.dns.localDomains': `${FIXTURE_HOST},frame.test`,
        'extensions.webextensions.uuids': JSON.stringify({ [EXT_ID]: EXT_UUID }),
        // Переустановка плагина в сценарии очереди: IndexedDB и storage сохраняются.
        'extensions.webextensions.keepStorageOnUninstall': true,
        'extensions.webextensions.keepUuidOnUninstall': true,
      },
    });
    await m.connect(PORT + 2, 90_000);
    const session = await m.newSession();
    await m.send('WebDriver:SetTimeouts', { pageLoad: 45_000, script: 120_000 });
    report.firefox = session.capabilities?.browserVersion ?? null;
    log(`плагин ${await m.installTemporaryAddon(path.join(EXTENSION_DIR, 'dist'))}, Firefox ${String(report.firefox)}`);
    await sleep(1500);
    const b = new Browser(m, fixtures);
    // Язык по умолчанию на новой базе зависит от браузера: прогон начинается с русского.
    await setServerLanguage('ru');
    report.buttonArea = await b.pinButton();
    report.options = await setupOptions(b, token);
    log(`настройки: ${String(report.options)}`);

    if (ONLY_4) {
      // Отладка: только сценарии этапа 4 и английская фикстура для смыслового поиска.
      const pages = [await captureByButton(b, 'fixture-landing', b.fx.url('landing.html'))];
      const r4 = await run4(b, fake, pages);
      Object.assign(report, r4, { only4: true });
      report.summary = Object.fromEntries(Object.entries(r4).map(([k, v]) => [k, v.ok ? 'ok' : 'НЕТ']));
      log(`итог: ${JSON.stringify(report.summary)}`);
      return;
    }

    if (ONLY_LANG) {
      // Отладка: только сценарий языка (переключение, окошко, английский AI).
      const langEn = await langEnCheck(b, fake);
      Object.assign(report, { langEn, onlyLang: true, screenshots: langEn.screenshots });
      report.summary = { 'lang-en': langEn.ok ? 'ok' : 'НЕТ' };
      log(`итог: ${JSON.stringify(report.summary)}`);
      return;
    }

    if (ONLY_AI) {
      // Отладка: только сценарий «Настройки → AI и токен».
      const settingsAi = await settingsAiCheck(b);
      Object.assign(report, { settingsAi, onlyAi: true, screenshots: settingsAi.screenshots });
      report.summary = { 'settings-ai': settingsAi.ok ? 'ok' : 'НЕТ' };
      log(`итог: ${JSON.stringify(report.summary)}`);
      return;
    }

    if (ONLY_NAV) {
      // Отладка гонки значка в сценарии навигации.
      const nav = await navigationCheck(b);
      report.navigation = nav;
      report.summary = { navigation: nav.ok ? 'ok' : 'НЕТ' };
      log(`итог: ${JSON.stringify(report.summary)}`);
      return;
    }

    if (ONLY_5) {
      // Отладка: только сценарии этапа 5 и одна статья для источников.
      const pages = [await captureByButton(b, 'fixture-article-ask', b.fx.url('article.html?variant=ask'))];
      report.embedIndexing = await waitEmbedIdle();
      const ask = await askChecks(b, fake);
      Object.assign(report, { ask, pagesResult: pages, only5: true });
      report.summary = Object.fromEntries(Object.entries(ask).map(([k, v]) => [k, v.ok ? 'ok' : 'НЕТ']));
      log(`итог: ${JSON.stringify(report.summary)}`);
      return;
    }

    if (ONLY_6) {
      // Отладка: только сценарии этапа 6.
      const types = await typesCheck(b, fake);
      const filter = await filterCheck(b, types.manualId ?? '');
      const similar = await similarCheck(b);
      Object.assign(report, { types, filter, similar, only6: true, screenshots: [...types.screenshots, filter.screenshot, similar.screenshot].filter(Boolean) });
      report.summary = { types: types.ok ? 'ok' : 'НЕТ', filter: filter.ok ? 'ok' : 'НЕТ', similar: similar.ok ? 'ok' : 'НЕТ' };
      log(`итог: ${JSON.stringify(report.summary)}`);
      return;
    }

    if (ONLY_7) {
      // Отладка: только сценарий этапа 7, одна закладка и одна заметка для счётчиков.
      const pages = [await captureByButton(b, 'fixture-storage', b.fx.url('short.html?variant=storage'))];
      await fetch(`${SERVER}/api/notes`, {
        method: 'POST',
        headers: { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' },
        body: JSON.stringify({ text: 'Заметка для проверки раздела «Данные». '.repeat(5), private: false }),
      });
      const storage = await storageCheck(b);
      Object.assign(report, { storage, pagesResult: pages, only7: true, screenshots: [storage.screenshot].filter(Boolean) });
      report.summary = { storage: storage.ok ? 'ok' : 'НЕТ' };
      log(`итог: ${JSON.stringify(report.summary)}`);
      return;
    }

    if (ONLY_8) {
      // Отладка: только сценарий этапа 8, одна фикстура для мягкого поиска.
      const pages = [await captureByButton(b, 'fixture-short', b.fx.url('short.html'))];
      const searchSoft = await searchSoftCheck(b, fake, pages);
      Object.assign(report, { searchSoft, pagesResult: pages, only8: true, screenshots: [searchSoft.screenshot].filter(Boolean) });
      report.summary = { searchSoft: searchSoft.ok ? 'ok' : 'НЕТ' };
      log(`итог: ${JSON.stringify(report.summary)}`);
      return;
    }

    if (ONLY_9A) {
      // Отладка: только сценарий этапа 9a; данные (три фикстуры и заметки) создаёт сам.
      const stage9a = await ux9aCheck(b, fake, control, token);
      Object.assign(report, { stage9a, only9a: true, screenshots: stage9a.screenshots });
      report.summary = { stage9a: stage9a.ok ? 'ok' : 'НЕТ' };
      log(`итог: ${JSON.stringify(report.summary)}`);
      return;
    }

    if (ONLY_9B) {
      // Отладка: только сценарий этапа 9b; данные (закладки и заметки) создаёт сам.
      const stage9b = await ux9bCheck(b, token);
      Object.assign(report, { stage9b, only9b: true, screenshots: stage9b.screenshots });
      report.summary = { stage9b: stage9b.ok ? 'ok' : 'НЕТ' };
      log(`итог: ${JSON.stringify(report.summary)}`);
      return;
    }

    if (ONLY_9C) {
      // Отладка: только сценарий этапа 9c; данные создаёт сам.
      const stage9c = await ux9cCheck(b, token);
      Object.assign(report, { stage9c, only9c: true, screenshots: stage9c.screenshots });
      report.summary = { stage9c: stage9c.ok ? 'ok' : 'НЕТ' };
      log(`итог: ${JSON.stringify(report.summary)}`);
      return;
    }

    if (ONLY_10A) {
      // Отладка: только сценарий этапа 10a; данные создаёт сам.
      const stage10a = await ux10aCheck(b, fake, control, token);
      Object.assign(report, { stage10a, only10a: true, screenshots: stage10a.screenshots });
      report.summary = { stage10a: stage10a.ok ? 'ok' : 'НЕТ' };
      log(`итог: ${JSON.stringify(report.summary)}`);
      return;
    }

    if (ONLY_10B) {
      // Отладка: только сценарий этапа 10b; данные создаёт сам.
      const stage10b = await ux10bCheck(b);
      Object.assign(report, { stage10b, only10b: true, screenshots: stage10b.screenshots });
      report.summary = { stage10b: stage10b.ok ? 'ok' : 'НЕТ' };
      log(`итог: ${JSON.stringify(report.summary)}`);
      return;
    }

    if (ONLY_10C) {
      // Отладка: только сценарий этапа 10c; данные создаёт сам.
      const stage10c = await ux10cCheck(b, token);
      Object.assign(report, { stage10c, only10c: true, screenshots: stage10c.screenshots });
      report.summary = { stage10c: stage10c.ok ? 'ok' : 'НЕТ' };
      log(`итог: ${JSON.stringify(report.summary)}`);
      return;
    }

    if (ONLY_10D) {
      // Отладка: только сценарий этапа 10d; данные создаёт сам.
      const stage10d = await ux10dCheck(b, token);
      Object.assign(report, { stage10d, only10d: true, screenshots: stage10d.screenshots });
      report.summary = { stage10d: stage10d.ok ? 'ok' : 'НЕТ' };
      log(`итог: ${JSON.stringify(report.summary)}`);
      return;
    }

    if (ONLY_10E) {
      // Отладка: только сценарий этапа 10e; данные создаёт сам.
      const stage10e = await ux10eCheck(b, control, token);
      Object.assign(report, { stage10e, only10e: true, screenshots: stage10e.screenshots });
      report.summary = { stage10e: stage10e.ok ? 'ok' : 'НЕТ' };
      log(`итог: ${JSON.stringify(report.summary)}`);
      return;
    }

    if (ONLY_10F) {
      // Отладка: только сценарий этапа 10f; данные создаёт сам.
      const stage10f = await ux10fCheck(b, token, fake);
      Object.assign(report, { stage10f, only10f: true, screenshots: stage10f.screenshots });
      report.summary = { stage10f: stage10f.ok ? 'ok' : 'НЕТ' };
      log(`итог: ${JSON.stringify(report.summary)}`);
      return;
    }

    if (ONLY_12A) {
      // Отладка: только сценарий этапа 12a; данные создаёт сам.
      const stage12a = await ux12aCheck(b, token, fake);
      Object.assign(report, { stage12a, only12a: true, screenshots: stage12a.screenshots });
      report.summary = { stage12a: stage12a.ok ? 'ok' : 'НЕТ' };
      log(`итог: ${JSON.stringify(report.summary)}`);
      return;
    }

    if (ONLY_THEME) {
      // Отладка: только переключатель темы в настройках.
      const theme = await themeCheck(b);
      Object.assign(report, { theme, onlyTheme: true, screenshots: theme.screenshots });
      report.summary = { theme: theme.ok ? 'ok' : 'НЕТ' };
      log(`итог: ${JSON.stringify(report.summary)}`);
      return;
    }

    if (ONLY_12B) {
      // Отладка: только сценарий этапа 12b; данные создаёт сам.
      const stage12b = await ux12bCheck(b, token);
      Object.assign(report, { stage12b, only12b: true, screenshots: stage12b.screenshots });
      report.summary = { stage12b: stage12b.ok ? 'ok' : 'НЕТ' };
      log(`итог: ${JSON.stringify(report.summary)}`);
      return;
    }

    if (ONLY_3B) {
      // Отладка: только сценарии 3b и одна закладка для «прочитать позже».
      const pages = [await captureByButton(b, 'fixture-short', b.fx.url('short.html'))];
      const r3b = await run3b(b, control, pages);
      Object.assign(report, r3b, { only3b: true });
      report.summary = { notes: r3b.notes.ok ? 'ok' : 'НЕТ', selection: r3b.selection.ok ? 'ok' : 'НЕТ', later: r3b.later.ok ? 'ok' : 'НЕТ' };
      log(`итог: ${JSON.stringify(report.summary)}`);
      return;
    }

    // 2. Права без жеста и три жеста.
    report.negative = await negativeCheck(b);
    log(`без жеста: ${JSON.stringify(report.negative)}`);
    const gestures = await gestureChecks(b);
    report.gestures = gestures;

    // 3. Окошко: «зачем», галочка, «Уже в памяти».
    const popup = await popupFields(b);
    report.popup = popup;

    // 4. Обновление закладки.
    const update = await updateCheck(b);
    report.update = update;

    // 5. Очередь при остановленном сервере, переустановка плагина.
    const queue = await queueCheck(b, control);
    report.queue = queue;

    // 6. Фикстуры и реальные страницы; старый Reddit.
    const pages: PageResult[] = [...gestures, ...(await fixturePages(b))];
    const real = await realPages(b);
    pages.push(...real.pages);
    if (realPageList().some((p) => p.url.includes('reddit.com'))) report.reddit = await oldRedditCheck(b, real.pages);

    // 7. Переключение вкладки, навигация, повтор — через окошко.
    const decoy = await decoyCheck(b);
    const navigation = await navigationCheck(b);
    const repeat = await repeatCheck(b);
    Object.assign(report, { decoy, navigation, repeat });
    pages.push(decoy);

    // 8. Этап 3b: заметки в интерфейсе, «Запомнить выделенное», «прочитать позже» и «зачем» в карточке.
    const { notes, selection, later } = await run3b(b, control, pages);
    Object.assign(report, { notes, selection, later });

    // 8a. Этап 4: индексация фикстур настоящей моделью, обработка, смысловой поиск, приватность, ошибка и повтор.
    report.embedIndexing = await waitEmbedIdle();
    const r4 = await run4(b, fake, pages);
    Object.assign(report, r4);

    // 8b. Этап 5: «Спросить AI» — поток, ссылки, пустая база, «НЕ НАЙДЕНО», приватность, «Остановить».
    const ask = await askChecks(b, fake);
    report.ask = ask;

    // 8c. Этап 6: ручная смена типа и правила, отказ, редактор правил, фильтр по типу, похожие записи.
    const types = await typesCheck(b, fake);
    report.types = types;
    const filter = await filterCheck(b, types.manualId ?? '');
    report.filter = filter;
    const similar = await similarCheck(b);
    report.similar = similar;

    // 8d. Этап 7: раздел «Данные» и ручные снимки базы.
    const storage = await storageCheck(b);
    report.storage = storage;

    // 8e. Этап 8: мягкий поиск, заголовки заметки из выделения и заметки из приложения.
    const searchSoft = await searchSoftCheck(b, fake, pages);
    report.searchSoft = searchSoft;

    // 8f. Этап 9a: короткий список, группы, «Ищу…», клавиши, ответ AI, карточка, заметка, настройки, окошко.
    const stage9a = await ux9aCheck(b, fake, control, token);
    report.stage9a = stage9a;

    // 8g. Этап 9b: шрифты и цвета, две колонки главной и карточки, один редактор заметки, снимки.
    const stage9b = await ux9bCheck(b, token);
    report.stage9b = stage9b;

    // 8h. Этап 9c: разметка сохранённого текста (README GitHub, списки, код, цитаты), старые и битые записи.
    const stage9c = await ux9cCheck(b, token);
    report.stage9c = stage9c;

    // 8i. Этап 10a: окошко, настройки, прогрев, тихий повтор, «Ищу…», Enter, пустая выдача, приватная заметка.
    const stage10a = await ux10aCheck(b, fake, control, token);
    report.stage10a = stage10a;

    // 8j. Этап 10b: «Зачем» в векторах и честная подсветка.
    const stage10b = await ux10bCheck(b);
    report.stage10b = stage10b;

    // 8k. Этап 10c: спокойная главная, правая колонка в покое, превью и ответ AI в основной колонке.
    const stage10c = await ux10cCheck(b, token);
    report.stage10c = stage10c;

    // 8l. Этап 10d: карточка, заметка, настройки.
    const stage10d = await ux10dCheck(b, token);
    report.stage10d = stage10d;

    // 8m. Этап 10e: «Зачем» под действиями, подсказка о приватности, розовые совпадения.
    const stage10e = await ux10eCheck(b, control, token);
    report.stage10e = stage10e;

    // 8n. Этап 10f: цитата из выделения, строка без повтора заголовка, даты, фильтры, номера источников, ответ при правке.
    const stage10f = await ux10fCheck(b, token, fake);
    report.stage10f = stage10f;

    // 8o. Этап 12b: домен первым в строке сведений — лента, заметки, превью, «позже», «Похожие», тёмная тема.
    const stage12b = await ux12bCheck(b, token);
    report.stage12b = stage12b;

    // 8p. Этап 12a: шапка главной, ссылки видны как ссылки, логотип ведёт на чистую главную.
    const stage12a = await ux12aCheck(b, token, fake);
    report.stage12a = stage12a;

    // 8q. Тема в настройках: системная, светлая, тёмная.
    const theme = await themeCheck(b);
    report.theme = theme;

    // 8r. Язык: английский интерфейс, окошко и промпты, возврат на русский.
    const langEn = await langEnCheck(b, fake);
    report.langEn = langEn;

    // 8s. Настройки: ключ AI и токен плагина в интерфейсе (последним: меняет и возвращает ключ AI).
    const settingsAi = await settingsAiCheck(b);
    report.settingsAi = settingsAi;

    // 9. Поиск и скриншоты: главный экран с фильтрами, страница заметки, карточка закладки.
    report.phraseSearch = await phraseSearch(pages);
    if (real.pages.length > 0) report.baseline = await baseline(real.records);
    const main = await b.openTab(`${SERVER}/`, 1500);
    const mainShot = await b.screenshotPage(path.join(SCREENS, 'main.png'));
    await b.closeTab(main);
    report.screenshots = [
      mainShot,
      notes.screenshot,
      later.screenshot,
      r4.processing.screenshot,
      r4.meaning.screenshot,
      r4.retry.screenshot,
      ask.answer.screenshot,
      ask.empty.screenshot,
      ...types.screenshots,
      filter.screenshot,
      similar.screenshot,
      storage.screenshot,
      searchSoft.screenshot,
      ...stage9a.screenshots,
      ...stage9b.screenshots,
      ...stage9c.screenshots,
      ...stage10a.screenshots,
      ...stage10b.screenshots,
      ...stage10c.screenshots,
      ...stage10d.screenshots,
      ...stage10e.screenshots,
      ...stage10f.screenshots,
      ...stage12b.screenshots,
      ...stage12a.screenshots,
      ...langEn.screenshots,
      ...settingsAi.screenshots,
    ].filter(Boolean);
    report.pagesResult = pages;
    const phrase = report.phraseSearch as { top3: boolean }[];
    report.summary = {
      pages: pages.length,
      ok: pages.filter((p) => p.ok).length,
      gestures: gestures.map((g) => `${g.via}: ${g.ok && g.checks?.thumbnail && g.checks?.card && g.checks?.text ? 'ok' : 'НЕТ'}`),
      negative:
        (report.negative as { canAccessFixture?: boolean }).canAccessFixture === false &&
        String((report.negative as { injectWithoutGesture?: string }).injectWithoutGesture).startsWith('отказ')
          ? 'ok'
          : 'НЕТ',
      popup: popup.ok ? 'ok' : 'НЕТ',
      update: update.ok ? 'ok' : 'НЕТ',
      queue: queue.ok ? 'ok' : 'НЕТ',
      decoy: String(decoy.checks?.verdict ?? 'НЕТ'),
      navigation: navigation.ok ? 'ok' : 'НЕТ',
      repeat: repeat.ok ? 'ok' : 'НЕТ',
      phraseTop3: `${phrase.filter((x) => x.top3).length}/${phrase.length}`,
      notes: notes.ok ? 'ok' : 'НЕТ',
      selection: selection.ok ? 'ok' : 'НЕТ',
      later: later.ok ? 'ok' : 'НЕТ',
      aiProcessing: r4.processing.ok ? 'ok' : 'НЕТ',
      meaningSearch: r4.meaning.ok ? 'ok' : 'НЕТ',
      privacy: r4.privacy.ok ? 'ok' : 'НЕТ',
      errorRetry: r4.retry.ok ? 'ok' : 'НЕТ',
      askAnswer: ask.answer.ok ? 'ok' : 'НЕТ',
      askEmpty: ask.empty.ok ? 'ok' : 'НЕТ',
      askModelNotFound: ask.modelNotFound.ok ? 'ok' : 'НЕТ',
      askPrivacy: ask.privacy.ok ? 'ok' : 'НЕТ',
      askStop: ask.stop.ok ? 'ok' : 'НЕТ',
      types: types.ok ? 'ok' : 'НЕТ',
      filter: filter.ok ? 'ok' : 'НЕТ',
      similar: similar.ok ? 'ok' : 'НЕТ',
      storage: storage.ok ? 'ok' : 'НЕТ',
      searchSoft: searchSoft.ok ? 'ok' : 'НЕТ',
      stage9a: stage9a.ok ? 'ok' : 'НЕТ',
      stage9b: stage9b.ok ? 'ok' : 'НЕТ',
      stage9c: stage9c.ok ? 'ok' : 'НЕТ',
      stage10a: stage10a.ok ? 'ok' : 'НЕТ',
      stage10b: stage10b.ok ? 'ok' : 'НЕТ',
      stage10c: stage10c.ok ? 'ok' : 'НЕТ',
      stage10d: stage10d.ok ? 'ok' : 'НЕТ',
      stage10e: stage10e.ok ? 'ok' : 'НЕТ',
      stage10f: stage10f.ok ? 'ok' : 'НЕТ',
      stage12b: stage12b.ok ? 'ok' : 'НЕТ',
      stage12a: stage12a.ok ? 'ok' : 'НЕТ',
      theme: theme.ok ? 'ok' : 'НЕТ',
      'lang-en': langEn.ok ? 'ok' : 'НЕТ',
      'settings-ai': settingsAi.ok ? 'ok' : 'НЕТ',
      fakeAiRequests: fake.requests.length,
      fakeAiAborted: fake.aborted,
    };
    log(`итог: ${JSON.stringify(report.summary)}`);
  } catch (err) {
    report.fatal = (err as Error).stack ?? String(err);
    log(`ОШИБКА: ${(err as Error).message}`);
    process.exitCode = 1;
  } finally {
    m.close();
    rss?.stop();
    report.serverRss = rss?.summary() ?? null;
    // Остановить свои процессы.
    await firefox?.stop();
    await control.stop();
    await fixtures?.close();
    await fake?.close();
    lock.release();
    report.finishedAt = new Date().toISOString();
    const json = JSON.stringify(report, null, 2) + '\n';
    // Отладочный прогон (--only-3b, --only-4) — только в <tmp>.
    if (!DEBUG_RUN) {
      fs.mkdirSync(REPORT_DIR, { recursive: true });
      fs.writeFileSync(path.join(REPORT_DIR, 'e2e.json'), json);
    }
    const copy = path.join(
      TMP,
      ONLY_3B
        ? 'e2e-only-3b.json'
        : ONLY_4
          ? 'e2e-only-4.json'
          : ONLY_5
            ? 'e2e-only-5.json'
            : ONLY_6
              ? 'e2e-only-6.json'
              : ONLY_7
                ? 'e2e-only-7.json'
                : ONLY_8
                  ? 'e2e-only-8.json'
                  : ONLY_9A
                    ? 'e2e-only-9a.json'
                    : ONLY_9B
                      ? 'e2e-only-9b.json'
                      : ONLY_9C
                        ? 'e2e-only-9c.json'
                        : ONLY_10A
                          ? 'e2e-only-10a.json'
                          : ONLY_10B
                            ? 'e2e-only-10b.json'
                            : ONLY_10C
                              ? 'e2e-only-10c.json'
                              : ONLY_10D
                                ? 'e2e-only-10d.json'
                                : ONLY_10E
                                  ? 'e2e-only-10e.json'
                                  : ONLY_10F
                                    ? 'e2e-only-10f.json'
                                    : ONLY_12A
                                      ? 'e2e-only-12a.json'
                                      : ONLY_12B
                                      ? 'e2e-only-12b.json'
                                      : ONLY_THEME
                                      ? 'e2e-only-theme.json'
                                      : ONLY_LANG
                                      ? 'e2e-only-lang.json'
                                      : ONLY_AI
                                      ? 'e2e-only-ai.json'
                                      : ONLY_NAV
                                      ? 'e2e-only-nav.json'
                                      : `e2e-${PAGES}.json`,
    );
    fs.writeFileSync(copy, json);
    log(`отчёт: ${DEBUG_RUN ? copy : path.join(REPORT_DIR, 'e2e.json')}`);
  }
}

await main();
