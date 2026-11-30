/** Язык приложения: один на всё, хранится на сервере. */

export type Lang = 'ru' | 'en';
export const LANGS: readonly Lang[] = ['ru', 'en'];
/** Заголовок ответов `/api/capture*`: текущий язык приложения для плагина. */
export const LANGUAGE_HEADER = 'x-workdesk-language';

export function parseLang(value: unknown): Lang | null {
  return value === 'ru' || value === 'en' ? value : null;
}

/** Первый по весу язык `ru*` → `ru`, иначе `en`. Без заголовка — `en`. */
export function langFromAcceptLanguage(header: string | undefined | null): Lang {
  if (!header) return 'en';
  let best: { tag: string; q: number } | null = null;
  for (const part of header.split(',')) {
    const [rawTag, ...params] = part.trim().split(';');
    const tag = (rawTag ?? '').trim().toLowerCase();
    if (tag === '') continue;
    let q = 1;
    for (const param of params) {
      const m = /^\s*q\s*=\s*([0-9.]+)\s*$/i.exec(param);
      if (m) q = Number(m[1]);
    }
    if (!Number.isFinite(q) || q <= 0) continue;
    if (best === null || q > best.q) best = { tag, q };
  }
  return best !== null && (best.tag === 'ru' || best.tag.startsWith('ru-')) ? 'ru' : 'en';
}

/** Язык по коду браузера (`navigator.language`, `getUILanguage`). */
export function langFromTag(tag: string | undefined | null): Lang {
  const t = (tag ?? '').toLowerCase();
  return t === 'ru' || t.startsWith('ru-') || t.startsWith('ru_') ? 'ru' : 'en';
}
