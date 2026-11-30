import { DEFAULT_PORT } from '@workdesk/shared';

export const DEFAULT_SERVER_URL = `http://127.0.0.1:${DEFAULT_PORT}`;

export type Settings = { serverUrl: string; token: string };

/** Нужное подмножество `storage.local` (подменяется в тестах). */
export type SettingsStorage = {
  get(keys: string[]): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
};

/**
 * Адрес сервера: только `http://localhost:<порт>` или `http://127.0.0.1:<порт>`, без пути, логина и прочего.
 * Возвращает адрес без хвостового `/` или null.
 */
export function parseServerUrl(input: string): string | null {
  const value = input.trim().replace(/\/+$/, '');
  const m = /^http:\/\/(localhost|127\.0\.0\.1):(\d{1,5})$/i.exec(value);
  if (!m) return null;
  const port = Number(m[2]);
  if (port < 1 || port > 65535) return null;
  return `http://${m[1]!.toLowerCase()}:${port}`;
}

export async function loadSettings(storage: SettingsStorage): Promise<Settings> {
  const raw = await storage.get(['serverUrl', 'token']);
  const serverUrl = typeof raw.serverUrl === 'string' ? (parseServerUrl(raw.serverUrl) ?? DEFAULT_SERVER_URL) : DEFAULT_SERVER_URL;
  const token = typeof raw.token === 'string' ? raw.token.trim() : '';
  return { serverUrl, token };
}

export async function saveSettings(storage: SettingsStorage, settings: Settings): Promise<void> {
  const serverUrl = parseServerUrl(settings.serverUrl);
  if (!serverUrl) throw new Error('адрес сервера: только http://localhost:<порт> или http://127.0.0.1:<порт>');
  await storage.set({ serverUrl, token: settings.token.trim() });
}
