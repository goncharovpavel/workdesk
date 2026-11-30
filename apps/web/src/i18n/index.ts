import { langFromTag, type Lang } from '@workdesk/shared';
import { en } from './en';
import { locale, plural, type PluralForms } from './plural';
import { ru, type Messages } from './ru';

/** Язык интерфейса: один на всё приложение, берётся с сервера до первого рендера (main.tsx). */

export type { Messages };

const dictionaries: Record<Lang, Messages> = { ru, en };

let current: Lang = 'ru';

export function getLang(): Lang {
  return current;
}

export function setLang(lang: Lang): void {
  current = lang;
}

/** Словарь текущего языка. Читать в момент показа, а не при загрузке модуля. */
export function m(): Messages {
  return dictionaries[current];
}

export { locale, plural, type PluralForms };

/** Названия языков — всегда на своём языке, поэтому вне словарей. */
export const LANGUAGE_NAMES: Record<Lang, string> = { ru: 'Русский', en: 'English' };

const formats = new Map<string, Intl.DateTimeFormat>();

/** Формат даты по текущему языку (кэшируется на пару «язык + параметры»). */
export function dateFormat(options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${current}:${JSON.stringify(options)}`;
  let format = formats.get(key);
  if (!format) {
    format = new Intl.DateTimeFormat(locale(current), options);
    formats.set(key, format);
  }
  return format;
}

/** Язык с сервера; если сервер не ответил — язык браузера (`ru*` → ru, иначе en). */
export async function loadLanguage(
  fetchLanguage: () => Promise<{ language: Lang }>,
  browserTag: string | undefined = typeof navigator === 'undefined' ? undefined : navigator.language,
): Promise<Lang> {
  try {
    const { language } = await fetchLanguage();
    return language === 'ru' ? 'ru' : 'en';
  } catch {
    return langFromTag(browserTag ?? '');
  }
}
