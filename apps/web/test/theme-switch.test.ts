import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ThemeSection } from '../src/components/ThemeSection';
import { THEME_KEY, parseTheme, readTheme } from '../src/theme';

describe('тема', () => {
  it('неизвестное или пустое значение — системная', () => {
    expect(parseTheme('light')).toBe('light');
    expect(parseTheme('dark')).toBe('dark');
    expect(parseTheme(null)).toBe('system');
    expect(parseTheme('sepia')).toBe('system');
  });

  it('читает сохранённое, а сломанное хранилище даёт системную', () => {
    expect(readTheme({ getItem: (k) => (k === THEME_KEY ? 'dark' : null) })).toBe('dark');
    expect(readTheme({ getItem: () => { throw new Error('denied'); } })).toBe('system');
    expect(readTheme(null)).toBe('system');
  });

  it('скрипт в index.html читает тот же ключ', () => {
    const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
    expect(html).toContain(`localStorage.getItem('${THEME_KEY}')`);
  });

  it('«Внешний вид»: три варианта, без выбора нажата «Системная»', () => {
    const html = renderToStaticMarkup(createElement(ThemeSection));
    expect(html).toContain('<h2>Внешний вид</h2>');
    const options = [...html.matchAll(/<button[^>]*aria-pressed="(true|false)"[^>]*>([^<]+)<\/button>/g)].map((m) => [m[2], m[1]]);
    expect(options).toEqual([
      ['Системная', 'true'],
      ['Светлая', 'false'],
      ['Тёмная', 'false'],
      ['Русский', 'true'],
      ['English', 'false'],
    ]);
  });
});
