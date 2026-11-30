import { describe, expect, it } from 'vitest';
import { LIMITS } from '../src/capture';
import { truncateBlocks, validateBlocks, type CodeSpan, type TextBlock } from '../src/blocks';

const TEXT = 'Первый абзац текста.\n\nВторой абзац с кодом.'; // смещения — UTF-16, как в JS

function paragraph(start: number, end: number, code?: CodeSpan[]): TextBlock {
  return { type: 'paragraph', start, end, ...(code === undefined ? {} : { code }) };
}

describe('validateBlocks', () => {
  it('верные блоки всех типов', () => {
    const text = 'Заголовок\n\nАбзац с кодом.\n\n Пункт\n\nЦитата\n\nкод\nстрока';
    const codeStart = text.lastIndexOf('код');
    const codeLine = text.indexOf('строка');
    const blocks: TextBlock[] = [
      { type: 'heading', start: 0, end: 9, level: 2 },
      { type: 'paragraph', start: 11, end: text.indexOf('\n\n Пункт'), code: [[text.indexOf('кодом'), text.indexOf('кодом') + 5]] },
      { type: 'item', start: text.indexOf('Пункт'), end: text.indexOf('Цитата') - 2, ordered: false, depth: 0 },
      { type: 'quote', start: text.indexOf('Цитата'), end: codeStart - 2 },
      { type: 'code', start: codeStart, end: codeLine + 'строка'.length },
    ];
    const checked = validateBlocks(blocks, text);
    expect(checked.ok).toBe(true);
    if (checked.ok) expect(checked.value).toEqual(blocks);
  });

  it('блок за концом текста', () => {
    expect(validateBlocks([paragraph(0, TEXT.length + 1)], TEXT)).toMatchObject({ ok: false });
    expect(validateBlocks([paragraph(TEXT.length, TEXT.length + 1)], TEXT)).toMatchObject({ ok: false });
  });

  it('пересечение', () => {
    expect(validateBlocks([paragraph(0, 10), paragraph(5, 15)], TEXT)).toMatchObject({ ok: false });
  });

  it('не по порядку', () => {
    expect(validateBlocks([paragraph(10, 15), paragraph(0, 8)], TEXT)).toMatchObject({ ok: false, error: expect.stringContaining('order') });
  });

  it('неизвестный тип', () => {
    expect(validateBlocks([{ type: 'table', start: 0, end: 5 }], TEXT)).toMatchObject({ ok: false, error: expect.stringContaining('type') });
  });

  it('уровень заголовка 5', () => {
    expect(validateBlocks([{ type: 'heading', start: 0, end: 5, level: 5 }], TEXT)).toMatchObject({ ok: false, error: expect.stringContaining('level') });
  });

  it('depth 4', () => {
    expect(validateBlocks([{ type: 'item', start: 0, end: 5, ordered: false, depth: 4 }], TEXT)).toMatchObject({ ok: false, error: expect.stringContaining('depth') });
  });

  it('лимит блоков', () => {
    const many = Array.from({ length: LIMITS.blocks + 1 }, (_, i) => paragraph(i, i + 1));
    const text = 'x'.repeat(LIMITS.blocks + 1);
    expect(validateBlocks(many, text)).toMatchObject({ ok: false, error: expect.stringContaining('over') });
  });

  it('code вне блока и больше лимита отрезков', () => {
    expect(validateBlocks([paragraph(0, 5, [[3, 8]])], TEXT)).toMatchObject({ ok: false, error: expect.stringContaining('outside the block') });
    const spans = Array.from({ length: LIMITS.blockCode + 1 }, (_, i): CodeSpan => [i * 2, i * 2 + 1]);
    expect(validateBlocks([paragraph(0, TEXT.length, spans)], TEXT)).toMatchObject({ ok: false, error: expect.stringContaining('code') });
  });

  it('эмодзи и кириллица: смещения суррогатных пар считаются как в JS', () => {
    const text = '😀 начало 😀\n\nкод 😀';
    const firstEnd = text.indexOf('\n\n');
    const secondStart = firstEnd + 2;
    const codeAt = text.indexOf('код', secondStart);
    const blocks: TextBlock[] = [
      paragraph(0, firstEnd),
      paragraph(secondStart, text.length, [[codeAt, codeAt + 3]]),
    ];
    const checked = validateBlocks(blocks, text);
    expect(checked.ok).toBe(true);
    // Каждый эмодзи занимает две единицы UTF-16: длина строки 12, а не 10.
    expect(firstEnd).toBe(12);
    expect(text.slice(0, firstEnd)).toBe('😀 начало 😀');
    expect(text.slice(codeAt, codeAt + 3)).toBe('код');
  });

  it('не массив и не объекты', () => {
    expect(validateBlocks(null, TEXT)).toMatchObject({ ok: false });
    expect(validateBlocks([null], TEXT)).toMatchObject({ ok: false });
  });
});

describe('truncateBlocks', () => {
  const blocks: TextBlock[] = [
    { type: 'paragraph', start: 0, end: 5, code: [[1, 4]] },
    { type: 'code', start: 7, end: 20 },
  ];

  it('null остаётся null', () => {
    expect(truncateBlocks(null, 100)).toBeNull();
  });

  it('блоки за концом отброшены, последний укорочен, code подрезан', () => {
    expect(truncateBlocks(blocks, 10)).toEqual([
      { type: 'paragraph', start: 0, end: 5, code: [[1, 4]] },
      { type: 'code', start: 7, end: 10 },
    ]);
    expect(truncateBlocks(blocks, 4)).toEqual([{ type: 'paragraph', start: 0, end: 4, code: [[1, 4]] }]);
    expect(truncateBlocks(blocks, 2)).toEqual([{ type: 'paragraph', start: 0, end: 2, code: [[1, 2]] }]);
  });
});

describe('общий лимит отрезков кода', () => {
  it(`больше ${LIMITS.codeSpans} на запись → ошибка`, () => {
    const groups = Math.ceil(LIMITS.codeSpans / 64) + 1;
    const text = 'x'.repeat(groups * 128);
    const blocks: TextBlock[] = [];
    let offset = 0;
    let left = LIMITS.codeSpans + 1;
    for (let g = 0; g < groups; g += 1) {
      const count = Math.min(64, left);
      left -= count;
      const code: [number, number][] = [];
      for (let i = 0; i < count; i += 1) code.push([offset + i * 2, offset + i * 2 + 1]);
      blocks.push({ type: 'paragraph', start: offset, end: offset + count * 2, code });
      offset += count * 2;
    }
    expect(validateBlocks(blocks, text.slice(0, offset))).toMatchObject({ ok: false, error: expect.stringContaining('code') });
  });
});
