import { afterEach, describe, expect, it } from 'vitest';
import { en } from '../src/i18n/en';
import { getLang, loadLanguage, locale, m, plural, setLang } from '../src/i18n';
import { ru } from '../src/i18n/ru';

type Tree = { [key: string]: unknown };

/** Все пути до листьев: строки, функции, массивы строк. */
function leaves(tree: Tree, prefix = ''): [string, unknown][] {
  return Object.entries(tree).flatMap(([key, value]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? leaves(value as Tree, path) : [[path, value] as [string, unknown]];
  });
}

const CYRILLIC = /[А-Яа-яЁё]/;

describe('словари интерфейса', () => {
  afterEach(() => setLang('ru'));

  it('en повторяет ключи ru один в один, функции — на тех же ключах', () => {
    const a = leaves(ru as unknown as Tree);
    const b = leaves(en as unknown as Tree);
    expect(b.map(([k]) => k)).toEqual(a.map(([k]) => k));
    for (const [key, value] of a) {
      const other = b.find(([k]) => k === key)![1];
      expect(typeof other, key).toBe(typeof value);
      if (Array.isArray(value)) expect((other as unknown[]).length, key).toBe(value.length);
    }
  });

  it('в en нет кириллицы (функции вызваны с 1, 2, 5 и 21)', () => {
    for (const [key, value] of leaves(en as unknown as Tree)) {
      const texts: string[] = [];
      if (typeof value === 'string') texts.push(value);
      else if (Array.isArray(value)) texts.push(...(value as string[]));
      else if (typeof value === 'function') {
        for (const n of [1, 2, 5, 21]) {
          const args = Array.from({ length: (value as (...a: unknown[]) => unknown).length }, () => String(n));
          texts.push(String((value as (...a: unknown[]) => unknown)(...args)));
        }
      }
      for (const text of texts) expect(CYRILLIC.test(text), `${key}: ${text}`).toBe(false);
    }
  });

  it('русские формы множественного числа: 1, 2, 5, 11, 21, 22, 25', () => {
    const forms = ru.plural.comments;
    const pick = (n: number) => plural('ru', n, forms);
    expect([1, 2, 5, 11, 21, 22, 25].map(pick)).toEqual(['комментарий', 'комментария', 'комментариев', 'комментариев', 'комментарий', 'комментария', 'комментариев']);
  });

  it('английские формы: one и other', () => {
    expect([0, 1, 2, 5, 11, 21].map((n) => plural('en', n, en.plural.comments))).toEqual(['comments', 'comment', 'comments', 'comments', 'comments', 'comments']);
  });

  it('словарь и локаль следуют за setLang; по умолчанию ru', () => {
    expect(getLang()).toBe('ru');
    expect(locale('ru')).toBe('ru-RU');
    expect(m().common.back).toBe('← Назад');
    setLang('en');
    expect(locale(getLang())).toBe('en-US');
    expect(m().common.back).toBe('← Back');
  });

  it('язык до первой отрисовки: с сервера, иначе по языку браузера', async () => {
    expect(await loadLanguage(async () => ({ language: 'en' }), 'ru-RU')).toBe('en');
    expect(await loadLanguage(async () => ({ language: 'ru' }), 'en-US')).toBe('ru');
    const down = async () => {
      throw new Error('down');
    };
    expect(await loadLanguage(down, 'ru-RU')).toBe('ru');
    expect(await loadLanguage(down, 'de')).toBe('en');
  });
});
