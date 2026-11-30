import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { HomeLogo, HomeLogoTitle } from '../src/components/HomeLogo';

describe('логотип Workdesk', () => {
  it('ссылка на главную с подписью и title', () => {
    const html = renderToStaticMarkup(createElement(HomeLogo));
    expect(html).toContain('class="logo-link"');
    expect(html).toContain('href="/"');
    expect(html).toContain('title="На главную"');
    expect(html).toContain('>Workdesk</a>');
    expect(html).toMatch(/<img src="\/favicon\.svg" alt=""[^>]*class="logo-icon"/);
    expect(html).not.toContain('<h1');
  });

  it('на главной — внутри h1.logo, на других страницах — без h1', () => {
    // React добавляет <link rel="preload"> для картинки перед разметкой — его отрезаем.
    const strip = (html: string) => html.replace(/^<link [^>]*>/, '');
    const main = strip(renderToStaticMarkup(createElement(HomeLogoTitle)));
    expect(main).toMatch(/^<h1 class="logo"><a href="\/" class="logo-link" title="На главную"><img [^>]*>Workdesk<\/a><\/h1>$/);
    const page = strip(renderToStaticMarkup(createElement(HomeLogo)));
    expect(page.startsWith('<a ')).toBe(true);
    expect(page).not.toContain('<h1');
  });
});
