import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { MetaPart } from '../src/format';
import { MetaParts } from '../src/components/MetaParts';

const render = (parts: MetaPart[]): string => renderToStaticMarkup(createElement(MetaParts, { parts }));

describe('MetaParts', () => {
  const parts: MetaPart[] = [
    { text: 'www.reddit.com', host: true },
    { text: 'обсуждение' },
    { text: '13:40' },
    { text: 'по смыслу', status: true },
    { text: 'ошибка обработки', status: true, danger: true },
  ];

  it('домен — span.meta-host, статус — span.mark, ошибка — span.mark.meta-danger', () => {
    const html = render(parts);
    expect(html).toContain('<span class="meta-host">www.reddit.com</span>');
    expect(html).toContain('<span class="mark">по смыслу</span>');
    expect(html).toContain('<span class="mark meta-danger">ошибка обработки</span>');
    expect(html.indexOf('meta-danger')).toBeGreaterThan(html.indexOf('class="mark">по смыслу'));
  });

  it('части идут по порядку через « · »', () => {
    const html = render(parts);
    const texts = ['www.reddit.com', 'обсуждение', '13:40', 'по смыслу', 'ошибка обработки'];
    const positions = texts.map((text) => html.indexOf(text));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    expect(html.split(' · ').length).toBe(parts.length);
    expect(html.startsWith('<span><span class="meta-host">')).toBe(true);
  });

  it('пустой список — пустая строка', () => {
    expect(render([])).toBe('');
  });
});
