import type { QueueStatusReply } from '../background/messages';
import { DEFAULT_SERVER_URL, loadSettings, parseServerUrl, saveSettings } from '../background/settings';
import { LANGUAGE_KEY, initLanguage, m, queueErrorText, rememberLanguage, translateDocument } from '../i18n';
import { ping, pingText } from './ping';

/** Страница настроек: адрес сервера, токен, проверка соединения, выдача доступа к localhost. */

const SERVER_ORIGINS = ['http://localhost/*', 'http://127.0.0.1/*'];

const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`no #${id}`);
  return el as T;
};

const server = $<HTMLInputElement>('server');
const token = $<HTMLInputElement>('token');
const status = $<HTMLDivElement>('status');
const grant = $<HTMLButtonElement>('grant');
const queueLine = $<HTMLSpanElement>('queue');
const queueError = $<HTMLDivElement>('queue-error');
const flushButton = $<HTMLButtonElement>('flush');

function showQueue(reply: unknown): void {
  const q = reply as QueueStatusReply | undefined;
  if (!q || typeof q.count !== 'number') {
    queueLine.textContent = m().options.queueUnknown;
    return;
  }
  queueLine.textContent = m().options.queue(q.count);
  queueError.textContent = q.count > 0 && q.lastError ? m().options.lastError(queueErrorText(q.lastError)) : '';
  queueError.hidden = !queueError.textContent;
}

const refreshQueue = (): Promise<void> => browser.runtime.sendMessage({ type: 'queue-status' }).then(showQueue, () => showQueue(undefined));

/** «Сохранено» — на маркере; отказ соединения — цветом ошибки. */
const say = (text: string, tone: 'ok' | 'error' | '' = ''): void => {
  status.textContent = text;
  status.dataset.tone = tone;
};

async function refreshGrant(): Promise<boolean> {
  const has = await browser.permissions.contains({ origins: SERVER_ORIGINS });
  grant.hidden = has;
  return has;
}

async function save(): Promise<boolean> {
  if (!parseServerUrl(server.value)) {
    say(m().options.badAddress);
    return false;
  }
  await saveSettings(browser.storage.local, { serverUrl: server.value, token: token.value });
  server.value = parseServerUrl(server.value) ?? server.value;
  return true;
}

$('save').addEventListener('click', () => {
  void save().then((ok) => ok && say(m().options.saved, 'ok'));
});

$('check').addEventListener('click', () => {
  void (async () => {
    if (!(await save())) return;
    if (!(await refreshGrant())) {
      say(m().options.noAccess);
      return;
    }
    say(m().options.checking);
    const settings = await loadSettings(browser.storage.local);
    const result = await ping(settings.serverUrl, settings.token, { onLanguage: (value) => void rememberLanguage(browser.storage.local, value).then((changed) => changed && translateDocument(document)) });
    say(pingText(result), result === 'ok' ? '' : 'error');
  })();
});

grant.addEventListener('click', () => {
  // permissions.request — только прямо из обработчика нажатия.
  void browser.permissions.request({ origins: SERVER_ORIGINS }).then(async (granted) => {
    await refreshGrant();
    say(granted ? m().options.granted : m().options.notGranted);
  });
});

flushButton.addEventListener('click', () => {
  flushButton.disabled = true;
  queueLine.textContent = m().options.sending;
  void browser.runtime
    .sendMessage({ type: 'flush' })
    .then(showQueue, () => showQueue(undefined))
    .finally(() => {
      flushButton.disabled = false;
    });
});

setInterval(() => void refreshQueue(), 5000);

// Язык сменился в приложении (плагин узнал его из ответа сервера) — страница перерисовывается.
browser.storage.onChanged.addListener((changes) => {
  if (LANGUAGE_KEY in changes) void initLanguage(browser.storage.local, () => browser.i18n.getUILanguage()).then(() => translateDocument(document));
});

void (async () => {
  await initLanguage(browser.storage.local, () => browser.i18n.getUILanguage());
  translateDocument(document);
  void refreshQueue();
  const settings = await loadSettings(browser.storage.local);
  server.value = settings.serverUrl || DEFAULT_SERVER_URL;
  token.value = settings.token;
  await refreshGrant();
})();
