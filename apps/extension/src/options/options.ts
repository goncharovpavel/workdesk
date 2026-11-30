import { CAPTURE_PING_PATH, TOKEN_HEADER } from '@workdesk/shared';
import type { QueueStatusReply } from '../background/messages';
import { DEFAULT_SERVER_URL, loadSettings, parseServerUrl, saveSettings } from '../background/settings';
import { versionHeader } from '../background/version';

/** Страница настроек: адрес сервера, токен, проверка соединения, выдача доступа к localhost. */

const SERVER_ORIGINS = ['http://localhost/*', 'http://127.0.0.1/*'];

const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`нет #${id}`);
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
    queueLine.textContent = 'В очереди: нет ответа фона';
    return;
  }
  queueLine.textContent = `В очереди: ${q.count}`;
  queueError.textContent = q.count > 0 && q.lastError ? `Последняя ошибка: ${q.lastError}` : '';
  queueError.hidden = !queueError.textContent;
}

const refreshQueue = (): Promise<void> => browser.runtime.sendMessage({ type: 'queue-status' }).then(showQueue, () => showQueue(undefined));

const say = (text: string): void => {
  status.textContent = text;
  // «Сохранено» — на маркере; отказ соединения — цветом ошибки.
  status.dataset.tone = text === 'Сохранено' ? 'ok' : text === 'Неверный токен' || text === 'Сервер не отвечает' ? 'error' : '';
};

async function refreshGrant(): Promise<boolean> {
  const has = await browser.permissions.contains({ origins: SERVER_ORIGINS });
  grant.hidden = has;
  return has;
}

async function save(): Promise<boolean> {
  if (!parseServerUrl(server.value)) {
    say('Адрес: только http://localhost:<порт> или http://127.0.0.1:<порт>');
    return false;
  }
  await saveSettings(browser.storage.local, { serverUrl: server.value, token: token.value });
  server.value = parseServerUrl(server.value) ?? server.value;
  return true;
}

export type PingResult = 'Соединение есть' | 'Неверный токен' | 'Сервер не отвечает';

async function ping(serverUrl: string, tokenValue: string): Promise<PingResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(`${serverUrl}${CAPTURE_PING_PATH}`, {
      headers: { [TOKEN_HEADER]: tokenValue, ...versionHeader() },
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      signal: controller.signal,
    });
    if (res.status === 401 || res.status === 403) return 'Неверный токен';
    return res.ok ? 'Соединение есть' : 'Сервер не отвечает';
  } catch {
    return 'Сервер не отвечает';
  } finally {
    clearTimeout(timer);
  }
}

$('save').addEventListener('click', () => {
  void save().then((ok) => ok && say('Сохранено'));
});

$('check').addEventListener('click', () => {
  void (async () => {
    if (!(await save())) return;
    if (!(await refreshGrant())) {
      say('Нет доступа к localhost: нажмите «Выдать доступ»');
      return;
    }
    say('Проверяю…');
    const settings = await loadSettings(browser.storage.local);
    say(await ping(settings.serverUrl, settings.token));
  })();
});

grant.addEventListener('click', () => {
  // permissions.request — только прямо из обработчика нажатия.
  void browser.permissions.request({ origins: SERVER_ORIGINS }).then(async (granted) => {
    await refreshGrant();
    say(granted ? 'Доступ выдан' : 'Доступ не выдан');
  });
});

flushButton.addEventListener('click', () => {
  flushButton.disabled = true;
  queueLine.textContent = 'Отправляю…';
  void browser.runtime
    .sendMessage({ type: 'flush' })
    .then(showQueue, () => showQueue(undefined))
    .finally(() => {
      flushButton.disabled = false;
    });
});

setInterval(() => void refreshQueue(), 5000);

void (async () => {
  void refreshQueue();
  const settings = await loadSettings(browser.storage.local);
  server.value = settings.serverUrl || DEFAULT_SERVER_URL;
  token.value = settings.token;
  await refreshGrant();
})();
