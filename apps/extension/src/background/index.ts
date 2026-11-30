import type { PageSnapshot } from '../page/index';
import { showBadge, showQueueCount } from './badge';
import type { CaptureDeps, TabInfo } from './capture';
import { deliver, deliverMeta, deliverSelection, sendOutcomeOf, type DeliverDeps } from './deliver';
import { parseMessage, type BackgroundMessage, type SaveResult } from './messages';
import { Queue, type SendOutcome } from './queue';
import { replaceHeld, saveMeta, saveTab, type SaveEnv } from './save';
import { LANGUAGE_KEY, initLanguage, rememberLanguage } from '../i18n';
import { MENU_SAVE_PAGE, menuItems } from './menus';
import { MENU_REMEMBER_SELECTION, readSelection, rememberSelection, type SelectionDeps } from './selection';
import { loadSettings } from './settings';
import { openStore, type QueueOp } from './store';
import { makeThumbnail } from './thumbnail';

/** Фон: только подписки и связывание. Логика — в save.ts, selection.ts, queue.ts, capture.ts, deliver.ts, badge.ts, settings.ts. */

const FLUSH_ALARM = 'flush';
const SERVER_ORIGINS = ['http://localhost/*', 'http://127.0.0.1/*'];
const log = (message: string): void => console.log(`[workdesk] ${message}`);

const deliverDeps: DeliverDeps = {
  fetch: (url, init) => fetch(url, init),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  // Язык приложения приходит заголовком любого ответа сервера; смену подхватывает `storage.onChanged` ниже.
  onLanguage: (value) => void rememberLanguage(browser.storage.local, value).catch(() => undefined),
};

async function sendOp(op: QueueOp, options: { retry: boolean }): Promise<SendOutcome> {
  const settings = await loadSettings(browser.storage.local);
  if (!settings.token) return { kind: 'bad_token' };
  try {
    const response =
      op.kind === 'meta'
        ? await deliverMeta(settings, op.payload, deliverDeps, options)
        : op.kind === 'selection'
          ? await deliverSelection(settings, op.payload, deliverDeps, options)
          : await deliver(settings, op.payload, deliverDeps, { ...options, replace: op.kind === 'replace' });
    return { kind: 'ok', response };
  } catch (err) {
    return sendOutcomeOf(err);
  }
}

const queue = new Queue({
  store: openStore(indexedDB),
  send: sendOp,
  now: () => Date.now(),
  randomId: () => crypto.randomUUID(),
  alarm: {
    // Пересоздание сдвинуло бы срок: ставим, только если alarm ещё нет.
    set: async () => {
      if (!(await browser.alarms.get(FLUSH_ALARM))) browser.alarms.create(FLUSH_ALARM, { periodInMinutes: 1 });
    },
    clear: async () => void (await browser.alarms.clear(FLUSH_ALARM)),
  },
  onCount: (count) => void showQueueCount(browser.action, count).catch(() => undefined),
  log,
});

const captureDeps = (): CaptureDeps => ({
  captureVisible: (windowId) => browser.tabs.captureVisibleTab(windowId, { format: 'jpeg', quality: 90 }),
  activeTabId: async (windowId) => (await browser.tabs.query({ active: true, windowId }))[0]?.id,
  makeThumbnail,
  injectPage: async (tabId) => {
    const [result] = await browser.scripting.executeScript({ target: { tabId }, files: ['page.js'] });
    if (!result || result.error || !result.result) throw new Error('page snapshot not received');
    return result.result as PageSnapshot;
  },
  tabState: async (tabId) => {
    const t = await browser.tabs.get(tabId);
    return { url: t.url, status: t.status };
  },
  now: () => new Date(),
  log,
});

const env: SaveEnv = {
  settings: () => loadSettings(browser.storage.local),
  hasServerAccess: () => browser.permissions.contains({ origins: SERVER_ORIGINS }),
  openOptions: () => browser.runtime.openOptionsPage(),
  badge: (tabId, state) => showBadge(browser.action, tabId, state),
  captureDeps,
  queue,
  randomId: () => crypto.randomUUID(),
  log,
};

const selectionDeps: SelectionDeps = {
  injectSelection: async (tabId, frameId) => {
    const [result] = await browser.scripting.executeScript({ target: { tabId, frameIds: [frameId] }, func: readSelection });
    return result && !result.error && typeof result.result === 'string' ? result.result : null;
  },
  now: () => new Date(),
};

const tabInfo = (tab: browser.tabs.Tab): TabInfo | null =>
  tab.id === undefined || tab.windowId === undefined ? null : { id: tab.id, windowId: tab.windowId, url: tab.url, title: tab.title };

/** Окошко: вкладка по id (адрес виден благодаря activeTab, выданному при открытии окошка). */
async function popupSave(tabId: number, captureId: string): Promise<SaveResult> {
  let info: TabInfo | null = null;
  try {
    info = tabInfo(await browser.tabs.get(tabId));
  } catch {
    info = null;
  }
  if (!info) {
    await queue.abandonCapture(captureId);
    return { outcome: 'error', captureId, recordId: null, serverUrl: null, reason: 'restricted' };
  }
  return saveTab(info, env, { popup: true, captureId });
}

function handle(msg: BackgroundMessage): Promise<unknown> {
  switch (msg.type) {
    case 'save':
      // До первого await: поля окошка, пришедшие следом, ждут этот захват.
      queue.beginCapture(msg.captureId);
      return popupSave(msg.tabId, msg.captureId);
    case 'meta':
      return saveMeta(msg, env).then(() => ({ ok: true }));
    case 'replace':
      return replaceHeld(msg.captureId, env);
    case 'queue-status':
      return queue.status();
    case 'flush':
      return queue.flush().then(() => queue.status());
  }
}

browser.runtime.onMessage.addListener((message: unknown, sender: browser.runtime.MessageSender) => {
  // Только свои страницы (окошко, настройки).
  if (sender.id !== browser.runtime.id || !sender.url?.startsWith(browser.runtime.getURL(''))) return undefined;
  const msg = parseMessage(message);
  if (!msg) return undefined;
  return handle(msg).catch((err: unknown) => {
    log(`message ${msg.type}: ${err instanceof Error ? err.message : String(err)}`);
    throw new Error('background error');
  });
});

browser.menus.onClicked.addListener((info, tab) => {
  if (!tab) return;
  if (info.menuItemId === MENU_REMEMBER_SELECTION) {
    if (tab.id === undefined) return;
    void rememberSelection(
      { tabId: tab.id, frameId: info.frameId ?? 0, selectionText: info.selectionText, tabUrl: tab.url, tabTitle: tab.title },
      env,
      selectionDeps,
    ).catch((err: unknown) => log(`selection: ${err instanceof Error ? err.message : String(err)}`));
    return;
  }
  if (info.menuItemId !== MENU_SAVE_PAGE) return;
  const t = tabInfo(tab);
  if (t) void saveTab(t, env, { popup: false });
});

browser.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === FLUSH_ALARM) void queue.flush();
});

function createMenus(): Promise<void> {
  return browser.menus.removeAll().then(() => {
    for (const item of menuItems()) browser.menus.create({ ...item, contexts: [...item.contexts] });
  });
}

/** Язык плагина: из `storage.local`, до первого ответа сервера — язык Firefox. */
const languageReady = initLanguage(browser.storage.local, () => browser.i18n.getUILanguage()).catch(() => undefined);

function startup(): void {
  void languageReady.then(createMenus);
  void queue
    .pruneHeld()
    .catch(() => 0)
    .then(() => queue.flush());
}

// Язык сменился (сервер прислал новый): пункты меню и подсказка кнопки — заново.
browser.storage.onChanged.addListener((changes) => {
  if (!(LANGUAGE_KEY in changes)) return;
  void initLanguage(browser.storage.local, () => browser.i18n.getUILanguage())
    .then(() => Promise.all([createMenus(), queue.status().then((s) => showQueueCount(browser.action, s.count))]))
    .catch(() => undefined);
});

// Фон загружен (в том числе после выгрузки event page): alarm сверяется с очередью.
void queue.settle().catch(() => undefined);

browser.runtime.onInstalled.addListener(startup);
browser.runtime.onStartup.addListener(startup);
