/**
 * Съёмка английских кадров лендинга на демо-стенде ~/WorkdeskDemoEn (README «Английский стенд»).
 *
 *   pnpm --filter @workdesk/extension exec tsx ../landing/demo/shoot.ts <seed|shots|all> [--only 2-preview,3-search]
 *
 * seed  — стирает закладки стенда и заново сохраняет 17 страниц через настоящий плагин (кнопка → окошко →
 *         «Зачем»/«Прочитать позже»), плюс заметка из выделения на странице Using Fetch. Так AI-обработка идёт
 *         на английском, а заметки (созданные заранее) оказываются старше закладок, как в русской ленте.
 * shots — 16 PNG в apps/landing/src/assets/shots/en/: четыре сцены × светлая/тёмная × широкий/узкий.
 *
 * Нужны: запущенный сервер стенда (stand.sh start), ключ AI на время seed и сцены 4-ask (stand.sh key-in),
 * английский язык стенда. Firefox запускается здесь же, с профилем стенда, в обычном (не headless) окне:
 * окошко плагина снимается с экрана (screencapture), страницы приложения — снимком вкладки через Marionette.
 * Останавливается только свой Firefox, по PID. Личный Firefox не трогается (-no-remote, свой профиль).
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HOME = process.env.WORKDESK_DEMO_HOME ?? path.join(os.homedir(), 'WorkdeskDemoEn');
const PROFILE = path.join(HOME, 'firefox-profile');
const PORT = 4795;
const MARIONETTE_PORT = Number(process.env.WORKDESK_DEMO_MARIONETTE ?? 2839);
const SERVER = `http://127.0.0.1:${PORT}`;
const OUT = path.join(HERE, '../src/assets/shots/en');
const TMP = process.env.WORKDESK_DEMO_TMP ?? '/tmp/wd-en-shots';
const FIREFOX_BIN = '/Applications/Firefox.app/Contents/MacOS/firefox';

// Плагин в профиле — подписанный .xpi со своим UUID; страница настроек плагина нужна для чтения окошка.
const prefsJs = fs.readFileSync(path.join(PROFILE, 'prefs.js'), 'utf8');
const uuids = /user_pref\("extensions\.webextensions\.uuids", "(.*)"\);/.exec(prefsJs)?.[1];
const uuid = uuids ? (JSON.parse(uuids.replace(/\\"/g, '"')) as Record<string, string>)['workdesk@local.workdesk'] : undefined;
if (!uuid) throw new Error('В профиле стенда нет плагина Workdesk: запустите stand.sh init и откройте Firefox стенда один раз');
process.env.WORKDESK_EXT_UUID = uuid;
process.argv.push('--port', String(PORT));

const { Marionette } = await import('../../extension/scripts/lib/marionette');
const { Browser, api, log, until } = await import('../../extension/scripts/e2e/context');
const { sleep, descendants, pidsUsingPath } = await import('../../extension/scripts/lib/procs');
const sharp = createRequire(path.join(HERE, '../../extension/package.json'))('sharp') as typeof import('sharp');

// ---------- данные сидирования ----------

type Page = { url: string; why?: string; later?: boolean };
const PAGES: Page[] = [
  { url: 'https://github.com/BurntSushi/ripgrep' },
  { url: 'https://github.com/junegunn/fzf' },
  { url: 'https://github.com/huggingface/transformers.js' },
  { url: 'https://github.com/asg017/sqlite-vec', why: 'see how to do search by meaning right inside SQLite' },
  { url: 'https://news.ycombinator.com/item?id=21332957' },
  { url: 'https://news.ycombinator.com/item?id=21581444', later: true },
  { url: 'https://excalidraw.com/' },
  { url: 'https://en.wikipedia.org/wiki/SQLite' },
  { url: 'https://en.wikipedia.org/wiki/Okapi_BM25' },
  { url: 'https://en.wikipedia.org/wiki/Zettelkasten', later: true },
  { url: 'https://en.wikipedia.org/wiki/Memex', why: 'where the idea of a personal memory comes from' },
  { url: 'https://developer.mozilla.org/en-US/docs/Web/CSS/Guides/Grid_layout/Subgrid' },
  { url: 'https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Caching' },
  { url: 'https://developer.mozilla.org/en-US/docs/Web/API/Intersection_Observer_API' },
  { url: 'https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API/Using_web_workers', later: true },
];
const FETCH_URL = 'https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API/Using_Fetch';
const ABORT: Page = { url: 'https://developer.mozilla.org/en-US/docs/Web/API/AbortController', why: 'to figure out request cancellation' };
const BUSH: Page = { url: 'https://en.wikipedia.org/wiki/Vannevar_Bush', why: 'author of ‘As We May Think’, for a talk' };
const ACTION_BUTTON_SCRIPT = `const { CustomizableUI } = ChromeUtils.importESModule('moz-src:///browser/components/customizableui/CustomizableUI.sys.mjs');
  const node = CustomizableUI.getWidget('workdesk_local_workdesk-browser-action').forWindow(window).node;
  const btn = node && (node.querySelector('.unified-extensions-item-action-button') || node.querySelector('toolbarbutton'));`;
const OPTIONS_URL_FOR_PREVIEW = `moz-extension://${uuid}/options.html`;
const QUERY_SEARCH = 'how to cancel a request';
const QUERY_ASK = 'How do I cancel fetch and what happens to the promise?';

// ---------- сервер ----------

const same = { 'sec-fetch-site': 'same-origin', origin: SERVER, 'content-type': 'application/json' };
type Item = { id: string; kind: 'bookmark' | 'note'; noteSource: string | null; url: string | null; title: string; processing: string };
const feed = async (): Promise<Item[]> => ((await (await fetch(`${SERVER}/api/records?limit=100`, { headers: same })).json()) as { items: Item[] }).items;
const del = async (id: string): Promise<void> => {
  const res = await fetch(`${SERVER}/api/records/${id}`, { method: 'DELETE', headers: same });
  if (!res.ok) throw new Error(`DELETE ${id}: HTTP ${res.status}`);
};
async function aiConfigured(): Promise<boolean> {
  const res = (await (await fetch(`${SERVER}/api/processing`, { headers: same })).json()) as { ai: { configured: boolean } };
  return res.ai.configured;
}
async function requireStand(needKey: boolean): Promise<void> {
  const lang = (await (await fetch(`${SERVER}/api/settings/language`, { headers: same })).json()) as { language: string };
  if (lang.language !== 'en') throw new Error('Язык стенда не en');
  if (needKey && !(await aiConfigured())) throw new Error('Ключ AI не задан: stand.sh key-in и restart');
}

// ---------- Firefox ----------

let firefox: ChildProcess | null = null;

function startFirefox(): void {
  const base = fs.readFileSync(path.join(HERE, 'user.js'), 'utf8');
  const extra = {
    'marionette.port': MARIONETTE_PORT,
    'browser.startup.page': 0,
    // Остановленный по PID Firefox иначе при следующем запуске спрашивает про безопасный режим.
    'toolkit.startup.max_resumed_crashes': -1,
    // Экран стенда — 1x; кадр сохранения 1280×800 снимается в натуральную величину (значение по умолчанию, на случай старого prefs.js).
    'layout.css.devPixelsPerPx': '-1.0',
    'browser.sessionstore.resume_from_crash': false,
    'browser.tabs.warnOnClose': false,
    'browser.shell.checkDefaultBrowser': false,
    'app.update.auto': false,
    'extensions.update.enabled': false,
    'dom.security.https_first': false,
    'browser.theme.content-theme': 1,
    'browser.theme.toolbar-theme': 1,
  };
  fs.writeFileSync(path.join(PROFILE, 'user.js'), base + Object.entries(extra).map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join('\n') + '\n');
  // Через `open`: так Firefox запускается как обычное приложение с видимыми окнами (запущенный напрямую из
  // терминала процесс окон на экран не выводит, и окно не снять). -n — отдельный экземпляр, -no-remote — свой профиль.
  firefox = spawn(
    'open',
    ['-n', '-a', '/Applications/Firefox.app', '--env', 'MOZ_NO_REMOTE=1', '--env', 'MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1', '--args', '-no-remote', '-profile', PROFILE, '--marionette', 'about:blank'],
    { stdio: 'ignore' },
  );
  log('Firefox стенда запущен через open');
}

async function stopFirefox(m: InstanceType<typeof Marionette> | null): Promise<void> {
  m?.close();
  if (!firefox) return;
  // Запускающий процесс может передать работу главному процессу Firefox (ppid 1): его находим по каталогу профиля.
  const pids = [...new Set(pidsUsingPath(PROFILE).flatMap((p) => descendants(p)))];
  for (const p of pids.reverse()) {
    try {
      process.kill(p, 'SIGTERM');
    } catch {
      /* уже завершён */
    }
  }
  await sleep(3000);
  for (const p of pids) {
    try {
      process.kill(p, 0);
      process.kill(p, 'SIGKILL');
    } catch {
      /* завершён */
    }
  }
  firefox = null;
}

type B = InstanceType<typeof Browser>;

/**
 * Страницы приложения снимаются в headless-Firefox с чистым временным профилем (плагин не нужен): окно любого
 * размера, не зависит от экрана; devPixelsPerPx 2 даёт кадры вдвое плотнее, как у русских (1200×750 → 2400×1500).
 */
async function openHeadless(): Promise<{ m: InstanceType<typeof Marionette>; b: B; stop(): Promise<void> }> {
  const { startFirefox: startHeadless } = await import('../../extension/scripts/lib/firefox');
  const profileDir = path.join(TMP, 'headless-profile');
  fs.rmSync(profileDir, { recursive: true, force: true });
  const proc = startHeadless({
    profileDir,
    logFile: path.join(TMP, 'headless.log'),
    marionettePort: MARIONETTE_PORT + 1,
    prefs: { 'layout.css.devPixelsPerPx': '2.0', 'dom.security.https_first': false },
    width: 1300,
    height: 1000,
  });
  const m = new Marionette();
  try {
    await m.connect(MARIONETTE_PORT + 1, 90_000);
    await m.newSession();
  } catch (err) {
    await proc.stop();
    throw err;
  }
  return {
    m,
    b: new Browser(m, null as never),
    stop: async () => {
      m.close();
      await proc.stop();
    },
  };
}

async function open(): Promise<{ m: InstanceType<typeof Marionette>; b: B }> {
  startFirefox();
  const m = new Marionette();
  await m.connect(MARIONETTE_PORT, 90_000);
  await m.newSession();
  const b = new Browser(m, null as never);
  await b.pinButton();
  return { m, b };
}

/** Внутренний размер окна (то, что видит страница), точно; снаружи — с учётом рамки и панелей. */
async function setViewport(b: B, w: number, h: number, x = 40, y = 40): Promise<void> {
  for (let i = 0; i < 3; i++) {
    const cur = await b.content<number[]>('return [innerWidth, innerHeight];');
    const rect = await b.m.send<{ width: number; height: number }>('WebDriver:GetWindowRect');
    await b.m.send('WebDriver:SetWindowRect', { x, y, width: rect.width + (w - cur[0]!), height: rect.height + (h - cur[1]!) });
    await sleep(500);
  }
  const fin = await b.content<number[]>('return [innerWidth, innerHeight, devicePixelRatio];');
  if ((fin[0] !== w && w >= 500) || fin[1] !== h) log(`внимание: окно ${fin[0]}×${fin[1]} вместо ${w}×${h}`);
}

async function setScheme(b: B, scheme: 'light' | 'dark'): Promise<void> {
  const v = scheme === 'dark' ? 0 : 1;
  await b.chrome(
    `Services.prefs.setIntPref('browser.theme.toolbar-theme', ${v});
     Services.prefs.setIntPref('browser.theme.content-theme', ${v});
     Services.prefs.setIntPref('layout.css.prefers-color-scheme.content-override', ${v});`,
  );
  // Оформление окна Firefox не следует префам при тёмной macOS: включаем встроенную светлую/тёмную тему.
  await b.m.setContext('chrome');
  try {
    await b.m.execute(
      `const id = arguments[0];
       const { AddonManager } = ChromeUtils.importESModule('resource://gre/modules/AddonManager.sys.mjs');
       return (async () => { const addon = await AddonManager.getAddonByID(id); await addon.enable(); return true; })();`,
      [scheme === 'dark' ? 'firefox-compact-dark@mozilla.org' : 'firefox-compact-light@mozilla.org'],
    );
  } finally {
    await b.m.setContext('content');
  }
  await sleep(1200);
}

async function raise(b: B): Promise<void> {
  await b.m.send('WebDriver:SwitchToWindow', { handle: await b.handle(), focus: true });
  await sleep(300);
}

// ---------- сидирование ----------

const SAVED = /^(Saved|Already saved|Updated)/;

async function saveByButton(b: B, page: Page): Promise<string> {
  const handle = await b.openTab(page.url, 3500);
  try {
    const t0 = Date.now();
    await b.clickButton();
    const badge = await b.waitBadge(t0, 90_000);
    if (badge.badge === '!') throw new Error(`${page.url}: ${badge.title}`);
    // Окошко без «Зачем»/«Прочитать позже» может закрыться само; тогда читать из него нечего.
    let status = badge.badge;
    if (page.why || page.later) {
      const state = await b.waitPopup(30_000, (s) => !s.open || (s.status !== '' && !/…$/.test(s.status)));
      if (!state.open) throw new Error(`${page.url}: окошко закрылось до ввода`);
      status = state.status;
      if (page.why) await b.popupTypeWhy(page.why);
      if (page.later) await b.popupSetReadLater(true);
      await sleep(1200);
    }
    log(`${page.url.slice(0, 70)}: ${status}`);
    return status;
  } finally {
    await b.closePopup().catch(() => undefined);
    await b.closeTab(handle);
  }
}

async function saveWithRetry(b: B, page: Page): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await saveByButton(b, page);
      return;
    } catch (err) {
      if (attempt >= 3) throw err;
      log(`повтор ${page.url}: ${(err as Error).message.slice(0, 120)}`);
    }
  }
}

async function seed(b: B): Promise<void> {
  await requireStand(true);
  // Миниатюры снимаются со страниц как есть: светлая тема, иначе MDN и GitHub уйдут в тёмную по настройке macOS.
  await setScheme(b, 'light');
  // --resume: не стирать, а досохранить недостающие страницы по порядку (после сбоя посреди seed).
  if (!process.argv.includes('--resume')) {
    const old = (await feed()).filter((i) => i.kind === 'bookmark' || i.noteSource === 'selection');
    for (const i of old) await del(i.id);
    log(`удалено закладок и заметок из выделения: ${old.length}`);
  }
  const have = async (url: string): Promise<boolean> => (await feed()).some((i) => i.url?.startsWith(url));
  for (const page of PAGES) if (!(await have(page.url))) await saveWithRetry(b, page);

  // Заметка из выделения: абзац из раздела «Canceling a request» на странице Using Fetch.
  const haveSelection = (await feed()).some((i) => i.noteSource === 'selection');
  const tab = await b.openTab(haveSelection ? 'about:blank' : FETCH_URL, 4000);
  try {
    if (!haveSelection) {
    const picked = await b.content<string>(
      `const h = document.getElementById('canceling_a_request');
       if (!h) throw new Error('нет раздела Canceling a request');
       let p = h.nextElementSibling; while (p && p.tagName !== 'P') p = p.nextElementSibling;
       if (!p) throw new Error('нет абзаца');
       // Раздел целиком до следующего заголовка (абзацы и примеры), не больше ~900 знаков.
       let end = p;
       for (let n = p.nextElementSibling; n && !/^H[1-6]$/.test(n.tagName) && (n.textContent || '').length + range_len(p, n) < 900; n = n.nextElementSibling) end = n;
       function range_len(a, b) { const r = document.createRange(); r.setStartBefore(a); r.setEndAfter(b); return r.toString().length; }
       p.scrollIntoView({ block: 'center', behavior: 'instant' });
       const rg = document.createRange(); rg.setStartBefore(p); rg.setEndAfter(end);
       const s = window.getSelection(); s.removeAllRanges(); s.addRange(rg);
       p.id = 'wd-pick';
       return s.toString().slice(0, 120);`,
    );
    await sleep(1000);
    const rect = await b.content<number[]>(`const r = document.getElementById('wd-pick').getBoundingClientRect(); return [r.left + 30, r.top + 12];`);
    const [x, y] = rect as [number, number];
    log(`выделено: ${picked}`);
    await b.contextMenuItem('Remember selection', x, y);
    await b.waitBadge(Date.now(), 30_000);
    }
  } finally {
    await b.closeTab(tab);
  }
  if (!(await have(ABORT.url))) await saveWithRetry(b, ABORT);
  // Страховка: «Зачем» и «Прочитать позже», не дошедшие из окошка, дописываем тем же API, что и карточка записи.
  for (const page of [...PAGES, ABORT]) {
    if (!page.why && !page.later) continue;
    const id = await itemId(page.url);
    const rec = (await (await fetch(`${SERVER}/api/records/${id}`, { headers: same })).json()) as { why: string | null; readLater: boolean };
    const patch: Record<string, unknown> = {};
    if (page.why && rec.why !== page.why) patch.why = page.why;
    if (page.later && !rec.readLater) patch.readLater = true;
    if (Object.keys(patch).length > 0) {
      await fetch(`${SERVER}/api/records/${id}`, { method: 'PATCH', headers: same, body: JSON.stringify(patch) });
      log(`дописано через API: ${page.url} ${Object.keys(patch).join(', ')}`);
    }
  }
  log('seed готов; AI-обработка идёт на сервере (stand.sh check)');
}

// ---------- кадры ----------

type Scheme = 'light' | 'dark';
const SCHEMES: Scheme[] = process.env.WORKDESK_DEMO_SCHEME ? [process.env.WORKDESK_DEMO_SCHEME as Scheme] : ['light', 'dark'];

/**
 * Снимок вкладки. Окно Firefox уже 500 пт не бывает, поэтому узкий кадр (480 пт) верстается в html шириной 480 пт
 * (media-запросы смотрят на окно, но порог узкой раскладки далеко от 480–500) и обрезается слева.
 */
async function png(b: B, file: string, narrow = false): Promise<void> {
  fs.mkdirSync(OUT, { recursive: true });
  // Поле поиска фокусируется само; на русских кадрах рамки фокуса нет.
  await b.content('document.activeElement && document.activeElement.blur(); return true;');
  if (narrow) await b.content(`document.documentElement.style.width = '480px'; document.documentElement.style.overflow = 'hidden'; return true;`);
  await sleep(300);
  await b.screenshotPage(file);
  if (narrow) {
    const buf = await sharp(file).extract({ left: 0, top: 0, width: 960, height: 1200 }).png().toBuffer();
    fs.writeFileSync(file, buf);
  }
  const meta = await sharp(file).metadata();
  log(`${path.basename(file)}: ${meta.width}×${meta.height}`);
}

const waitFeed = async (b: B): Promise<void> => {
  await until(async () => ((await b.content<number>(`return document.querySelectorAll('li.item, .item').length;`)) > 3 ? true : null), 20_000, 200);
  await sleep(1500);
};

/** Окно приложения: вкладка с адресом. Возвращает handle. */
async function appTab(b: B, urlPath: string): Promise<string> {
  const tab = await b.openTab(`${SERVER}${urlPath}`, 1500);
  await waitFeed(b).catch(() => undefined);
  log(`${urlPath.slice(0, 30)}: окно ${await b.content<string>('return innerWidth + "x" + innerHeight + " dpr " + devicePixelRatio + " items " + document.querySelectorAll(".item").length;')}`);
  return tab;
}

async function itemId(url: string): Promise<string> {
  const hit = (await feed()).find((i) => i.url === url || (i.url ?? '').startsWith(url));
  if (!hit) throw new Error(`нет записи ${url}`);
  return hit.id;
}

async function shotPreview(b: B, scheme: Scheme, narrow: boolean): Promise<void> {
  const name = `2-preview${narrow ? '-narrow' : ''}-${scheme}.png`;
  const id = await itemId(ABORT.url);
  if (narrow) {
    const tab = await b.openTab(`${SERVER}/r/${id}`, 2500);
    try {
      await png(b, path.join(OUT, name), narrow);
    } finally {
      await b.closeTab(tab);
    }
    return;
  }
  const tab = await appTab(b, '/');
  try {
    await b.content(`document.getElementById('feed-item-' + arguments[0]).click(); return true;`, [id]);
    await sleep(2500);
    await png(b, path.join(OUT, name), narrow);
  } finally {
    await b.closeTab(tab);
  }
}

async function shotSearch(b: B, scheme: Scheme, narrow: boolean): Promise<void> {
  const tab = await appTab(b, `/?q=${encodeURIComponent(QUERY_SEARCH)}`);
  try {
    await sleep(2500);
    await png(b, path.join(OUT, `3-search${narrow ? '-narrow' : ''}-${scheme}.png`), narrow);
  } finally {
    await b.closeTab(tab);
  }
}

async function shotAsk(b: B, scheme: Scheme, narrow: boolean): Promise<void> {
  const tab = await appTab(b, `/?q=${encodeURIComponent(QUERY_ASK)}`);
  try {
    await sleep(1500);
    await b.clickElement('.ask-button');
    const done = await until(async () => ((await b.content<string>(`return document.querySelector('.ask-panel')?.getAttribute('data-phase') ?? '';`)) === 'done' ? true : null), 90_000, 300);
    if (!done) throw new Error('Ask AI не завершился');
    // Курсор после клика остаётся на кнопке (она бы горела залитой), а длинный вопрос в поле — прокручен к концу.
    await b.m.send('WebDriver:PerformActions', {
      actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [{ type: 'pointerMove', x: 250, y: 590, origin: 'viewport' }] }],
    });
    await b.m.send('WebDriver:ReleaseActions');
    await b.content(`document.querySelectorAll('input').forEach((i) => { i.scrollLeft = 0; }); return true;`);
    await sleep(2500);
    await png(b, path.join(OUT, `4-ask${narrow ? '-narrow' : ''}-${scheme}.png`), narrow);
  } finally {
    await b.closeTab(tab);
  }
}


/** Рамка окошка плагина как у нативной панели Firefox: скругление и тень (в документе окна панели нет). */
async function framePopup(file: string, radius = 14): Promise<Buffer> {
  const { width = 0, height = 0 } = await sharp(file).metadata();
  const pad = 30;
  const mask = Buffer.from(`<svg width="${width}" height="${height}"><rect width="${width}" height="${height}" rx="${radius}" ry="${radius}"/></svg>`);
  const body = await sharp(file).ensureAlpha().composite([{ input: mask, blend: 'dest-in' }]).png().toBuffer();
  const shadow = Buffer.from(
    `<svg width="${width + pad * 2}" height="${height + pad * 2}"><defs><filter id="b" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="9"/></filter></defs>` +
      `<rect x="${pad}" y="${pad + 4}" width="${width}" height="${height}" rx="${radius}" fill="#000" fill-opacity="0.28" filter="url(#b)"/></svg>`,
  );
  return sharp(shadow).composite([{ input: body, left: pad, top: pad }]).png().toBuffer();
}

const TRAFFIC = ['#ff5f57', '#febc2e', '#28c840'];

/**
 * Кадр сохранения. Настоящее окно на экран не снять (Stage Manager прячет окна фонового Firefox), поэтому собираем
 * из двух снимков через Marionette: окно Firefox целиком (контекст chrome: вкладки, адресная строка, кнопка плагина)
 * и окошко плагина (его DOM со страницы-наблюдателя, отрисованный на странице расширения); светофор рисуем сами.
 */
async function shotSave(b: B, scheme: Scheme): Promise<void> {
  for (const i of (await feed()).filter((x) => x.url?.startsWith(BUSH.url))) await del(i.id);
  const W = 1280;
  const H = 800;
  await b.m.send('WebDriver:SetWindowRect', { x: 100, y: 40, width: W, height: H });
  await sleep(800);
  const tab = await b.openTab(BUSH.url, 5000);
  let preview: string | null = null;
  try {
    await b.ensureObserver();
    await b.clickButton();
    await b.waitBadge(Date.now(), 60_000);
    const st = await b.waitPopup(30_000, (s) => s.open && s.status !== '' && !/…$/.test(s.status));
    log(`окошко: ${JSON.stringify({ open: st.open, status: st.status })}`);
    await b.popupTypeWhy(BUSH.why!);
    await sleep(800);
    // Размер окошка — по его странице, место — под кнопкой плагина, по правому краю кнопки (как у нативной панели).
    const size = await b.inExtension<{ w: number; h: number }>(`return { w: popup.document.documentElement.scrollWidth, h: popup.document.documentElement.scrollHeight };`);
    const btn = await b.chrome<{ right: number; bottom: number }>(
      `${ACTION_BUTTON_SCRIPT}
       const r = btn.getBoundingClientRect();
       return { right: r.right, bottom: r.bottom };`,
    );
    const panel = { x: btn.right - size.w + 1, y: btn.bottom + 1, w: size.w, h: size.h };
    log(`панель: ${JSON.stringify(panel)}`);
    const html = await b.inExtension<string>(
      `const d = popup.document;
       const why = d.getElementById('why'); why.textContent = why.value;
       const clone = d.documentElement.cloneNode(true);
       clone.querySelectorAll('script').forEach((el) => el.remove());
       return '<!doctype html>' + clone.outerHTML;`,
    );
    await b.closePopup();
    // Окно целиком — без окошка (панели в снимок документа не попадают). Следы автоматизации убираем:
    // полосатая адресная строка удалённого управления и значок итога на кнопке; кнопка — в состоянии «окошко открыто».
    await b.chrome(
      `document.documentElement.removeAttribute('remotecontrol');
       document.querySelectorAll('[remotecontrol]').forEach((el) => el.removeAttribute('remotecontrol'));
       const rc = document.getElementById('remote-control-box'); if (rc) rc.hidden = true;
       ${ACTION_BUTTON_SCRIPT}
       if (btn) { btn.removeAttribute('badge'); btn.setAttribute('open', 'true'); }
       return true;`,
    );
    await b.m.setContext('chrome');
    const winB64 = (await b.m.send<{ value: string }>('WebDriver:TakeScreenshot', { full: false, hash: false })).value;
    await b.m.setContext('content');
    const winFile = path.join(TMP, `save-${scheme}-window.png`);
    fs.mkdirSync(TMP, { recursive: true });
    fs.writeFileSync(winFile, Buffer.from(winB64, 'base64'));

    // Окошко: DOM на странице расширения (те же стили и шрифты), в фокусе поле «Зачем?» — рамка фокуса как в жизни.
    preview = await b.openTab(OPTIONS_URL_FOR_PREVIEW, 800);
    await b.content(`document.open(); document.write(arguments[0]); document.close(); return true;`, [html]);
    await sleep(1200);
    await b.content(`document.getElementById('why').focus(); return true;`);
    await sleep(400);
    const popupFile = path.join(TMP, `save-${scheme}-popup.png`);
    fs.writeFileSync(popupFile, Buffer.from(await b.m.screenshot(), 'base64'));
    const cropped = path.join(TMP, `save-${scheme}-popup-crop.png`);
    await sharp(popupFile).extract({ left: 0, top: 0, width: Math.round(panel.w), height: Math.round(panel.h) }).toFile(cropped);
    const framed = await framePopup(cropped);

    const meta = await sharp(winFile).metadata();
    log(`окно ${meta.width}×${meta.height}, окошко ${Math.round(panel.w)}×${Math.round(panel.h)} @${Math.round(panel.x)},${Math.round(panel.y)}`);
    const lights = Buffer.from(
      `<svg width="${meta.width}" height="${meta.height}">${TRAFFIC.map((c, i) => `<circle cx="${19 + i * 20}" cy="22" r="6.5" fill="${c}"/>`).join('')}</svg>`,
    );
    const pad = 30;
    const composed = await sharp(winFile)
      .composite([
        { input: lights, left: 0, top: 0 },
        { input: framed, left: Math.round(panel.x) - pad, top: Math.round(panel.y) - pad },
      ])
      .png()
      .toBuffer();
    fs.mkdirSync(OUT, { recursive: true });
    await sharp(composed).resize(W, H).png({ compressionLevel: 9 }).toFile(path.join(OUT, `1-save-${scheme}.png`));
    await sharp(composed)
      .resize(W, H)
      .extract({ left: W - 496, top: 0, width: 496, height: 620 })
      .png({ compressionLevel: 9 })
      .toFile(path.join(OUT, `1-save-narrow-${scheme}.png`));
    log(`1-save-${scheme}: готово`);
  } finally {
    await b.closePopup().catch(() => undefined);
    if (preview) await b.closeTab(preview);
    await b.closeTab(tab);
  }
}

async function pageShots(b: B, only: Set<string> | null): Promise<void> {
  const want = (n: string): boolean => only === null || only.has(n);
  await b.m.navigate(`${SERVER}/`);
  for (const scheme of SCHEMES) {
    const v = scheme === 'dark' ? 0 : 1;
    await b.chrome(`Services.prefs.setIntPref('layout.css.prefers-color-scheme.content-override', ${v});`);
    await sleep(800);
    const dark = await b.content<boolean>(`return matchMedia('(prefers-color-scheme: dark)').matches;`);
    if (dark !== (scheme === 'dark')) log(`внимание: prefers-color-scheme не ${scheme}`);
    for (const narrow of [false, true]) {
      await setViewport(b, narrow ? 480 : 1200, narrow ? 600 : 750, 0, 0);
      if (want('2-preview')) await shotPreview(b, scheme, narrow);
      if (want('3-search')) await shotSearch(b, scheme, narrow);
      if (want('4-ask')) await shotAsk(b, scheme, narrow);
    }
  }
}

/** Кадр сохранения на схему — в отдельном запуске Firefox: во втором подряд окошко плагина не открывается. */
async function saveShots(): Promise<void> {
  for (const scheme of SCHEMES) {
    let session: { m: InstanceType<typeof Marionette>; b: B } | null = null;
    try {
      session = await open();
      await session.b.m.navigate(`${SERVER}/`);
      await setScheme(session.b, scheme);
      await shotSave(session.b, scheme);
    } finally {
      await stopFirefox(session?.m ?? null);
    }
  }
}

// ---------- запуск ----------

const cmd = process.argv[2];
const onlyArg = process.argv.indexOf('--only');
const only = onlyArg >= 0 ? new Set((process.argv[onlyArg + 1] ?? '').split(',')) : null;
if (!['seed', 'shots', 'all'].includes(cmd ?? '')) {
  console.error('usage: shoot.ts seed|shots|all [--only 1-save,2-preview,3-search,4-ask]');
  process.exit(1);
}
await requireStand(cmd !== 'seed' ? only === null || only.has('4-ask') : true);
const wantPages = only === null || ['2-preview', '3-search', '4-ask'].some((n) => only.has(n));
const wantSave = only === null || only.has('1-save');
if (cmd === 'seed' || cmd === 'all') {
  let session: { m: InstanceType<typeof Marionette>; b: B } | null = null;
  try {
    session = await open();
    await seed(session.b);
  } finally {
    await stopFirefox(session?.m ?? null);
  }
}
if (cmd === 'all') {
  log('жду AI-обработку (до 5 мин)');
  await until(async () => ((await feed()).every((i) => i.processing !== 'pending') ? true : null), 300_000, 3000);
}
if (cmd === 'shots' || cmd === 'all') {
  if (wantPages) {
    const hl = await openHeadless();
    try {
      await pageShots(hl.b, only);
    } finally {
      await hl.stop();
    }
  }
  // Кадр сохранения — последним: закладка Вэннивара Буша окажется вверху ленты.
  if (wantSave) await saveShots();
}
