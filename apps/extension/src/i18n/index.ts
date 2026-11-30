import { LANGS, LANGUAGE_HEADER, langFromTag, parseLang, type Lang } from '@workdesk/shared';
import { en } from './en';
import { ru, type Messages } from './ru';

/**
 * Язык плагина равен языку приложения: сервер отдаёт его заголовком `x-workdesk-language` с любым ответом,
 * плагин хранит его в `storage.local`. До первого ответа — язык интерфейса Firefox (`ru*` → ru, иначе en).
 */

export type { Messages };

export const LANGUAGE_KEY = 'language';

const dictionaries: Record<Lang, Messages> = { ru, en };

// По умолчанию ru: тесты и страницы, ещё не прочитавшие хранилище, остаются русскими; в браузере язык ставит `initLanguage`.
let current: Lang = 'ru';

export const getLang = (): Lang => current;
export const setLang = (lang: Lang): void => {
  current = lang;
};
export const m = (): Messages => dictionaries[current];

export const locale = (lang: Lang): string => (lang === 'ru' ? 'ru-RU' : 'en-US');

export type PluralForms = { one: string; few?: string; many?: string; other: string };

export function plural(lang: Lang, n: number, forms: PluralForms): string {
  const category = new Intl.PluralRules(locale(lang)).select(Math.abs(n));
  return (forms as Record<string, string | undefined>)[category] ?? forms.other;
}

export const languageFromUi = (tag: string | undefined | null): Lang => langFromTag(tag ?? '');

/** Нужное подмножество `storage.local`. */
export type LanguageStorage = {
  get(keys: string[]): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
};

/** Язык из хранилища, иначе из языка интерфейса Firefox; ставится как текущий. */
export async function initLanguage(storage: LanguageStorage, uiLanguage: () => string | undefined): Promise<Lang> {
  let lang: Lang | null = null;
  try {
    lang = parseLang((await storage.get([LANGUAGE_KEY]))[LANGUAGE_KEY]);
  } catch {
    lang = null;
  }
  current = lang ?? languageFromUi(uiLanguage());
  return current;
}

/** Заголовок ответа сервера → хранилище. `true`, если язык изменился. */
export async function rememberLanguage(storage: LanguageStorage, header: string | null | undefined): Promise<boolean> {
  const lang = parseLang(header);
  if (!lang) return false;
  const saved = parseLang((await storage.get([LANGUAGE_KEY]))[LANGUAGE_KEY]);
  const changed = lang !== saved || lang !== current;
  current = lang;
  if (lang !== saved) await storage.set({ [LANGUAGE_KEY]: lang });
  return changed;
}

export { LANGS, LANGUAGE_HEADER };

/** Статичные тексты страницы: `data-i18n="путь.в.словаре"`, `data-i18n-placeholder="…"`; `<html lang>`. */
export function translateDocument(doc: Document): void {
  doc.documentElement.lang = current;
  const lookup = (path: string): string | null => {
    let node: unknown = m();
    for (const key of path.split('.')) node = typeof node === 'object' && node !== null ? (node as Record<string, unknown>)[key] : undefined;
    return typeof node === 'string' ? node : null;
  };
  for (const el of doc.querySelectorAll<HTMLElement>('[data-i18n]')) {
    const text = lookup(el.dataset.i18n ?? '');
    if (text !== null) el.textContent = text;
  }
  for (const el of doc.querySelectorAll<HTMLElement>('[data-i18n-placeholder]')) {
    const text = lookup(el.dataset.i18nPlaceholder ?? '');
    if (text !== null) el.setAttribute('placeholder', text);
  }
  const title = doc.documentElement.dataset.i18nTitle;
  if (title) {
    const text = lookup(title);
    if (text !== null) doc.title = text;
  }
}

/**
 * Причина из очереди → текст на текущем языке. В хранилище лежит код (`code:bad_token`, `code:server_unreachable`,
 * `code:server_status:503`); старые записи (русский или английский текст) показываются как есть.
 */
export function queueErrorText(stored: string): string {
  const t = m().options.queueError;
  if (stored === 'code:bad_token') return t.bad_token;
  if (stored === 'code:server_unreachable') return t.server_unreachable;
  const status = /^code:server_status:(\d+)$/.exec(stored)?.[1];
  return status ? t.server_status(status) : stored;
}
