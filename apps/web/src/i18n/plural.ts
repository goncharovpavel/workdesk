import type { Lang } from '@workdesk/shared';

export function locale(lang: Lang): string {
  return lang === 'ru' ? 'ru-RU' : 'en-US';
}

export type PluralForms = { one: string; few?: string; many?: string; other: string };

/** Форма слова по числу: `Intl.PluralRules` языка. У русского — one/few/many, у английского — one/other. */
export function plural(lang: Lang, n: number, forms: PluralForms): string {
  const category = new Intl.PluralRules(locale(lang)).select(Math.abs(n));
  return (forms as Record<string, string | undefined>)[category] ?? forms.other;
}
