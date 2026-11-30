import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { utf8Length, validateBlocks, LIMITS, type TextBlock } from '@workdesk/shared';
import { blocksText, preText } from '../src/page/blocks';
import { blockText } from '../src/page/visible-text';
import { pageText } from '../src/page/text';
import { htmlDoc, loadDoc } from './helpers';

/** Тексты, снятые кодом этапа 9b из HEAD (visible-text.ts и text.ts), — побайтная регрессия. */
const FROZEN = JSON.parse(fs.readFileSync(fileURLToPath(new URL('./fixtures-text-9b.json', import.meta.url)), 'utf8')) as Record<string, string>;

describe('регрессия текста: блоки не меняют плоский текст', () => {
  it.each(Object.keys(FROZEN))('%s', (file) => {
    const url = `https://fixtures.test/${file}`;
    const doc = loadDoc(file, url);
    if (doc.querySelector('pre')) return; // у `pre` новое правило: отступы и пустые строки сохраняются
    const t = pageText(doc, url);
    expect(t.text).toBe(FROZEN[file]);
  });

  it('страницы с pre: текст отличается только сохранённым кодом, блоки не пустые', () => {
    for (const file of ['markup.html', 'readme-github.html']) {
      const t = pageText(loadDoc(file), `https://fixtures.test/${file}`);
      expect(t.blocks?.length ?? 0).toBeGreaterThan(0);
      expect(t.text).toContain(file === 'markup.html' ? '    const config' : 'npm install @mozilla/readability');
      expect(t.text).not.toBe(FROZEN[file]);
    }
  });
});

describe('markup.html', () => {
  const url = 'https://fixtures.test/markup.html';
  const t = pageText(loadDoc('markup.html'), url);
  const blocks = t.blocks ?? [];
  const slice = (b: TextBlock): string => t.text.slice(b.start, b.end);

  it('типы и порядок: заголовки, абзацы, пункты, цитаты и код', () => {
    const types = blocks.map((b) => b.type);
    expect(types[0]).toBe('heading');
    expect(types).toContain('item');
    expect(types).toContain('quote');
    expect(types).toContain('code');
    expect(types.filter((x) => x === 'quote')).toHaveLength(2);
    expect(types.filter((x) => x === 'code')).toHaveLength(1);
  });

  it('h2 и h3 размечены уровнями 2 и 3', () => {
    const levels = blocks.filter((b) => b.type === 'heading').map((b) => (b.type === 'heading' ? b.level : 0));
    expect(levels).toContain(2);
    expect(levels.filter((x) => x === 3).length).toBeGreaterThanOrEqual(3);
  });

  it('вложенный список: depth 0 и 1, ordered по ul/ol', () => {
    const items = blocks.filter((b) => b.type === 'item');
    expect(items.some((b) => b.type === 'item' && !b.ordered && b.depth === 0)).toBe(true);
    expect(items.some((b) => b.type === 'item' && !b.ordered && b.depth === 1)).toBe(true);
    expect(items.some((b) => b.type === 'item' && b.ordered && b.depth === 0)).toBe(true);
  });

  it('код в строке — отрезок внутри абзаца и пункта', () => {
    const paragraph = blocks.find((b) => b.type === 'paragraph' && b.code && b.code.length > 0);
    expect(paragraph).toBeTruthy();
    if (paragraph && paragraph.type !== 'heading' && paragraph.type !== 'code') {
      const first = t.text.slice(paragraph.code![0]![0], paragraph.code![0]![1]);
      expect(first).toBe('pnpm install');
    }
    const item = blocks.find((b) => b.type === 'item' && b.code && b.code.length > 0);
    expect(item).toBeTruthy();
    if (item && item.type === 'item') expect(t.text.slice(item.code![0]![0], item.code![0]![1])).toBe('pnpm build');
  });

  it('pre: отступ в 4 пробела и пустая строка внутри', () => {
    const code = blocks.find((b) => b.type === 'code');
    expect(code).toBeTruthy();
    const text = slice(code!);
    expect(text.startsWith('    const config = {')).toBe(true);
    expect(text).toContain("};\n\n    if (config.mode");
    expect(text).toContain('\n      console.log');
  });

  it('таблица осталась текстом, картинки нет', () => {
    expect(t.text).toContain('Команда Что делает');
    expect(t.text).toContain('pnpm test Запускает тесты');
    expect(t.text).not.toMatch(/Обложка инструкции/);
    expect(blocks.every((b) => !slice(b).includes('Обложка инструкции'))).toBe(true);
  });
});

describe('readme-github.html', () => {
  const url = 'https://fixtures.test/readme-github.html';
  const t = pageText(loadDoc('readme-github.html'), url);
  const blocks = t.blocks ?? [];
  const text = (b: TextBlock): string => t.text.slice(b.start, b.end);

  it('заголовки README на месте', () => {
    const headings = blocks.filter((b) => b.type === 'heading').map((b) => text(b));
    expect(headings).toContain('Installation');
    expect(headings).toContain('Basic usage');
    expect(headings).toContain('Readability.js');
  });

  it('pre с командой установки — ровно как на GitHub', () => {
    const code = blocks.filter((b) => b.type === 'code').map((b) => text(b));
    expect(code[0]).toBe('npm install @mozilla/readability');
  });

  it('мусор кнопок и якорей не попал в текст', () => {
    expect(t.text).not.toMatch(/\bCopy\b/);
    expect(t.text).not.toContain('Permalink');
    expect(t.text).not.toContain('user-content');
    expect(t.text).not.toContain('#installation');
  });
});

describe('блоки: форма и обрезка', () => {
  it('каждый блок — непустой кусок текста без пробелов по краям (кроме code)', () => {
    for (const file of ['article.html', 'landing.html', 'short.html', 'meta-only.html', 'markup.html', 'readme-github.html']) {
      const t = pageText(loadDoc(file), `https://fixtures.test/${file}`);
      for (const block of t.blocks ?? []) {
        const value = t.text.slice(block.start, block.end);
        expect(value.length).toBeGreaterThan(0);
        if (block.type !== 'code') expect(value).toBe(value.trim());
      }
      expect(validateBlocks(t.blocks, t.text).ok).toBe(true);
    }
  });

  it('обрезка 1 МБ: блоки за концом отброшены, последний укорочен, validateBlocks проходит', () => {
    const paragraph = 'Сохранённый абзац текста на кириллице для проверки обрезки блоков. '.repeat(8);
    const count = Math.ceil((LIMITS.textBytes + 200_000) / (paragraph.length + 8));
    const html = `<body>${Array.from({ length: count }, (_, i) => `<div>${i} ${paragraph}</div>`).join('')}</body>`;
    const doc = loadDoc('short.html');
    doc.body.innerHTML = html;
    const t = pageText(doc, 'https://example.com/long');
    expect(t.textTruncated).toBe(true);
    expect(utf8Length(t.text)).toBeLessThanOrEqual(LIMITS.textBytes);
    expect(t.blocks).not.toBeNull();
    const blocks = t.blocks!;
    expect(blocks.length).toBeGreaterThan(100);
    expect(blocks[blocks.length - 1]!.end).toBeLessThanOrEqual(t.text.length);
    expect(blocks[blocks.length - 1]!.end).toBe(t.text.length);
    expect(validateBlocks(blocks, t.text).ok).toBe(true);
  });
});

describe('таблицы и неизвестные обёртки', () => {
  it('таблица — блок paragraph на строку tr, ячейки через пробел, пустые строки пропущены', () => {
    const doc = htmlDoc('<body><table><tbody><tr><td>Node.js</td><td>20+</td></tr><tr><td> </td><td></td></tr><tr><td>Python</td><td>3.10+</td></tr></tbody></table></body>');
    const r = blocksText(doc.body);
    expect(r.blocks).not.toBeNull();
    expect(r.blocks!.map((b) => r.text.slice(b.start, b.end))).toEqual(['Node.js 20+', 'Python 3.10+']);
    expect(r.blocks!.every((b) => b.type === 'paragraph')).toBe(true);
    expect(r.text).toBe('Node.js 20+\n\nPython 3.10+');
  });

  it('dl/dd и кастомный элемент с таблицей обходятся как контейнеры', () => {
    const preDoc = htmlDoc('<body><dl><dd><pre>  a\n    b</pre></dd></dl></body>');
    const pre = blocksText(preDoc.body);
    expect(pre.blocks).toEqual([{ type: 'code', start: 0, end: '  a\n    b'.length }]);
    expect(pre.text).toBe('  a\n    b');

    const tableDoc = htmlDoc('<body><markdown-accessiblity-table><table><tr><td>A</td><td>B</td></tr><tr><td>C</td><td>D</td></tr></table></markdown-accessiblity-table></body>');
    const table = blocksText(tableDoc.body);
    expect(table.blocks!.map((b) => table.text.slice(b.start, b.end))).toEqual(['A B', 'C D']);
  });
});

describe('сходимость и пробелы кода', () => {
  it('текст пункта после вложенного списка — абзац после вложенных пунктов, текст как у blockText', () => {
    const doc = htmlDoc('<body><ul><li>A<ul><li>B</li></ul>C</li><li>D</li></ul></body>');
    const old = blockText(doc.body);
    const r = blocksText(doc.body);
    expect(r.text).toBe(old);
    expect(r.blocks).not.toBeNull();
    expect(r.blocks!.map((b) => [b.type, r.text.slice(b.start, b.end), b.type === 'item' ? b.depth : null])).toEqual([
      ['item', 'A', 0],
      ['item', 'B', 1],
      ['paragraph', 'C', null],
      ['item', 'D', 0],
    ]);
  });

  it('пункт из нескольких абзацев со вложенным списком посередине (как в документации GamePush)', () => {
    const doc = htmlDoc('<body><ol><li><p>Условия:</p><ul><li>ИП: 70%</li><li>физлица: 60%</li></ul><p>Выплаты с площадок:</p><ul><li>раз в месяц</li></ul></li></ol></body>');
    const old = blockText(doc.body);
    const r = blocksText(doc.body);
    expect(r.text).toBe(old);
    expect(r.blocks!.map((b) => [b.type, r.text.slice(b.start, b.end)])).toEqual([
      ['item', 'Условия:'],
      ['item', 'ИП: 70%'],
      ['item', 'физлица: 60%'],
      ['paragraph', 'Выплаты с площадок:'],
      ['item', 'раз в месяц'],
    ]);
  });

  it('пробелы по краям code остаются снаружи отрезка', () => {
    const doc = htmlDoc('<body><p>Use<code> git </code>now</p><pre>код</pre></body>');
    const r = blocksText(doc.body);
    expect(r.text).toContain('Use git now');
    const paragraph = r.blocks!.find((b) => b.type === 'paragraph');
    expect(paragraph && paragraph.type === 'paragraph' ? paragraph.code : null).toBeTruthy();
    if (paragraph && paragraph.type === 'paragraph' && paragraph.code) {
      expect(r.text.slice(paragraph.code[0]![0], paragraph.code[0]![1])).toBe('git');
    }
  });
});

describe('скрытое и пропущенное', () => {
  it('pre и вложенные списки под скрытым предком не попадают в блоки и текст', () => {
    const doc = htmlDoc('<body><ul><li>item<div style="display:none"><pre>secret</pre><ul><li>hidden</li></ul></div></li></ul></body>');
    const r = blocksText(doc.body, { visibleOnly: true });
    expect(r.text).not.toContain('secret');
    expect(r.text).not.toContain('hidden');
    expect(r.blocks!.filter((b) => b.type === 'code')).toHaveLength(0);
    expect(r.blocks!.filter((b) => b.type === 'item')).toHaveLength(1);
  });

  it('script/style внутри pre и code не попадают в текст', () => {
    const doc = htmlDoc('<body><p>Use<code> git <script>bad()</script></code>now</p><pre>visible<script>bad()</script> tail</pre></body>');
    const r = blocksText(doc.body);
    expect(r.text).toContain('Use git now');
    expect(r.text).toContain('visible tail');
    expect(r.text).not.toContain('bad()');
    expect(r.text).not.toContain('git bad');
  });

  it('preText убирает пустые края одним срезом', () => {
    const doc = htmlDoc('<body><pre>\n\n\n  a\n    b\n\n\n</pre></body>');
    const pre = doc.querySelector('pre')!;
    expect(preText(pre)).toBe('  a\n    b');
  });
});

describe('общий лимит отрезков кода', () => {
  it('больше LIMITS.codeSpans на запись → blocks: null, текст на месте', () => {
    const paragraph = `<p>${'<code>x</code> '.repeat(64)}</p>`;
    const count = Math.ceil(LIMITS.codeSpans / 64) + 1;
    const doc = htmlDoc(`<body>${paragraph.repeat(count)}</body>`);
    const r = blocksText(doc.body);
    expect(r.blocks).toBeNull();
    expect(r.text.length).toBeGreaterThan(0);
  });
});
