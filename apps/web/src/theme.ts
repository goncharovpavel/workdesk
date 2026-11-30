/** Тема интерфейса: «Системная» следует ОС, «Светлая» и «Тёмная» её переопределяют. Выбор хранится в браузере. */

import { m } from './i18n';

export type Theme = 'system' | 'light' | 'dark';

export const THEME_KEY = 'workdesk-theme';

export const themeLabels = (): [Theme, string][] => [
  ['system', m().settings.themeSystem],
  ['light', m().settings.themeLight],
  ['dark', m().settings.themeDark],
];

export function parseTheme(value: string | null | undefined): Theme {
  return value === 'light' || value === 'dark' ? value : 'system';
}

export function readTheme(storage: Pick<Storage, 'getItem'> | null = safeStorage()): Theme {
  try {
    return parseTheme(storage?.getItem(THEME_KEY));
  } catch {
    return 'system';
  }
}

/** Ставит `data-theme` на `<html>`; у «Системной» атрибута нет — тогда решает `prefers-color-scheme`. */
export function applyTheme(theme: Theme, root: HTMLElement = document.documentElement): void {
  if (theme === 'system') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', theme);
}

export function saveTheme(theme: Theme, storage: Pick<Storage, 'setItem' | 'removeItem'> | null = safeStorage()): void {
  try {
    if (theme === 'system') storage?.removeItem(THEME_KEY);
    else storage?.setItem(THEME_KEY, theme);
  } catch {
    // Хранилище недоступно — тема действует до перезагрузки.
  }
  applyTheme(theme);
}

/** Выбор в одной вкладке сразу применяется в остальных открытых вкладках. */
export function syncThemeAcrossTabs(): void {
  window.addEventListener('storage', (event) => {
    if (event.key === THEME_KEY || event.key === null) applyTheme(readTheme());
  });
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}
