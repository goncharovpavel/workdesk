import { describe, expect, it } from 'vitest';
import { LANGUAGE_HEADER, LANGS, langFromAcceptLanguage, langFromTag, parseLang } from '../src/lang';

describe('parseLang', () => {
  it('ru и en принимаются, остальное — null', () => {
    expect(parseLang('ru')).toBe('ru');
    expect(parseLang('en')).toBe('en');
    for (const bad of ['de', 'RU', '', null, undefined, 1, {}]) expect(parseLang(bad)).toBeNull();
    expect(LANGS).toEqual(['ru', 'en']);
    expect(LANGUAGE_HEADER).toBe('x-workdesk-language');
  });
});

describe('langFromAcceptLanguage', () => {
  it.each([
    ['ru-RU,ru;q=0.9,en;q=0.8', 'ru'],
    ['en-US,en;q=0.9,ru;q=0.8', 'en'],
    ['de', 'en'],
    ['', 'en'],
    [undefined, 'en'],
    ['en;q=0.5,ru;q=0.9', 'ru'],
    ['ru', 'ru'],
    ['*', 'en'],
    ['russian', 'en'],
    ['RU-ru', 'ru'],
    ['ru;q=0, en', 'en'],
  ])('%s → %s', (header, expected) => {
    expect(langFromAcceptLanguage(header as string | undefined)).toBe(expected);
  });
});

describe('langFromTag', () => {
  it('ru* → ru, остальное — en', () => {
    expect(langFromTag('ru')).toBe('ru');
    expect(langFromTag('ru-RU')).toBe('ru');
    expect(langFromTag('en-US')).toBe('en');
    expect(langFromTag('de')).toBe('en');
    expect(langFromTag(undefined)).toBe('en');
  });
});
