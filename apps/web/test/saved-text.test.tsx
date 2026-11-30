import fs from 'node:fs';
import path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { TextBlock } from '@workdesk/shared';
import { SavedText } from '../src/components/SavedText';

function render(blocks: TextBlock[] | null, text = ''): string {
  return renderToStaticMarkup(<SavedText text={text} blocks={blocks} />);
}

const parts = ['Заголовок', 'Подзаголовок', 'Мелкий заголовок', 'Абзац с кодом pnpm test.', 'Пункт', 'Вложенный', 'Второй', 'Цитата первая', 'Цитата вторая', 'код строки'];
const text = parts.join('\n\n');
const span = (value: string): [number, number] => {
  const start = text.indexOf(value);
  return [start, start + value.length];
};
const [h2, h3, h4, paragraph, item, nested, ordered, quote1, quote2, code] = parts;

const blocks: TextBlock[] = [
  { type: 'heading', start: span(h2!)[0], end: span(h2!)[1], level: 2 },
  { type: 'heading', start: span(h3!)[0], end: span(h3!)[1], level: 3 },
  { type: 'heading', start: span(h4!)[0], end: span(h4!)[1], level: 4 },
  {
    type: 'paragraph',
    start: span(paragraph!)[0],
    end: span(paragraph!)[1],
    code: [[text.indexOf('pnpm test'), text.indexOf('pnpm test') + 'pnpm test'.length]],
  },
  { type: 'item', start: span(item!)[0], end: span(item!)[1], ordered: false, depth: 0 },
  { type: 'item', start: span(nested!)[0], end: span(nested!)[1], ordered: false, depth: 1 },
  { type: 'item', start: span(ordered!)[0], end: span(ordered!)[1], ordered: true, depth: 0 },
  { type: 'quote', start: span(quote1!)[0], end: span(quote1!)[1] },
  { type: 'quote', start: span(quote2!)[0], end: span(quote2!)[1] },
  { type: 'code', start: span(code!)[0], end: span(code!)[1] },
];

describe('SavedText', () => {
  it('блоки → заголовки, вложенные списки, цитата из двух абзацев, pre и код в строке', () => {
    const html = render(blocks, text);
    expect(html).toContain('<h2>Заголовок</h2>');
    expect(html).toContain('<h3>Подзаголовок</h3>');
    expect(html).toContain('<h4>Мелкий заголовок</h4>');
    expect(html).toContain('<p class="block-p">Абзац с кодом <code>pnpm test</code>.</p>');
    expect(html).toContain('<ul><li>Пункт<ul><li>Вложенный</li></ul></li></ul>');
    expect(html).toContain('<ol><li>Второй</li></ol>');
    expect(html).toMatch(/<blockquote><p class="block-p">Цитата первая<\/p><p class="block-p">Цитата вторая<\/p><\/blockquote>/);
    expect(html).toContain('<pre><code>код строки</code></pre>');
    expect(html).toContain('>Копировать</button>');
    expect(html).not.toContain('<img');
  });

  it('null → абзацы, как у старой записи', () => {
    const html = render(null, 'Первый абзац.\n\nВторой абзац.');
    expect(html).toBe('<p>Первый абзац.</p><p>Второй абзац.</p>');
  });

  it('несходящиеся блоки → абзацы, без падения', () => {
    const html = render([{ type: 'heading', start: 0, end: 100, level: 2 }], 'Короткий текст.');
    expect(html).toBe('<p>Короткий текст.</p>');
  });

  it('пустой текст с блоками → пусто, без падения', () => {
    expect(render([{ type: 'paragraph', start: 0, end: 1 }], '')).toBe('');
  });

  it('текст между блоками группы завершает список и показывается абзацем', () => {
    const value = 'Первый\n\nМежду\n\nВторой';
    const html = render(
      [
        { type: 'item', start: 0, end: 6, ordered: false, depth: 0 },
        { type: 'item', start: 15, end: 21, ordered: false, depth: 0 },
      ],
      value,
    );
    expect(html).toBe('<ul><li>Первый</li></ul><p class="block-p">Между</p><ul><li>Второй</li></ul>');
  });

  it('текст между цитатами группы завершает blockquote', () => {
    const value = 'Первая\n\nМежду\n\nВторая';
    const html = render(
      [
        { type: 'quote', start: 0, end: 6 },
        { type: 'quote', start: 15, end: 21 },
      ],
      value,
    );
    expect(html).toBe('<blockquote><p class="block-p">Первая</p></blockquote><p class="block-p">Между</p><blockquote><p class="block-p">Вторая</p></blockquote>');
  });

  it('несколько абзацев в одном блоке — white-space: pre-line', () => {
    const value = 'Строка один\nСтрока два';
    const html = render([{ type: 'paragraph', start: 0, end: value.length }], value);
    expect(html).toContain('class="block-p block-multiline"');
    const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'styles.css'), 'utf8');
    expect(css).toContain('.text p.block-multiline');
    expect(css).toContain('white-space: pre-line;');
  });

  it('кнопка копирования стоит над pre, а не поверх кода', () => {
    const value = 'очень длинная строка кода';
    const html = render([{ type: 'code', start: 0, end: value.length }], value);
    expect(html).toContain('<div class="code-actions"><button');
    expect(html.indexOf('code-actions')).toBeLessThan(html.indexOf('<pre>'));
  });

  it('код в блоке — только текст, угловые скобки экранированы', () => {
    const value = '<script>alert(1)</script>';
    const html = render([{ type: 'code', start: 0, end: value.length }], value);
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('<script>');
  });
});
