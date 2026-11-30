import { CAPTURE_PING_PATH, LANGUAGE_HEADER, TOKEN_HEADER } from '@workdesk/shared';
import { versionHeader } from '../background/version';
import { m } from '../i18n';

/** Проверка соединения: код результата, текст берётся из словаря в момент показа. */

export type PingResult = 'ok' | 'bad_token' | 'no_server';

export const pingText = (result: PingResult): string => m().options.ping[result];

export type PingDeps = {
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  /** Заголовок `x-workdesk-language` ответа сервера. */
  onLanguage?: (value: string | null) => void;
};

export async function ping(serverUrl: string, tokenValue: string, deps: PingDeps = {}): Promise<PingResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await (deps.fetch ?? fetch)(`${serverUrl}${CAPTURE_PING_PATH}`, {
      headers: { [TOKEN_HEADER]: tokenValue, ...versionHeader() },
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      signal: controller.signal,
    });
    deps.onLanguage?.(res.headers.get(LANGUAGE_HEADER));
    if (res.status === 401 || res.status === 403) return 'bad_token';
    return res.ok ? 'ok' : 'no_server';
  } catch {
    return 'no_server';
  } finally {
    clearTimeout(timer);
  }
}
