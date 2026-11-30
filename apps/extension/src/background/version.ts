import { EXTENSION_VERSION_HEADER } from '@workdesk/shared';

/** Заголовок с версией плагина для запросов к серверу; вне браузера (тесты) — пусто. */
export function versionHeader(): Record<string, string> {
  try {
    const version = (globalThis as { browser?: typeof browser }).browser?.runtime?.getManifest?.().version;
    return version ? { [EXTENSION_VERSION_HEADER]: version } : {};
  } catch {
    return {};
  }
}
