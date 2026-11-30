import { describe, expect, it } from 'vitest';
import { CHUNK_OVERLAP, CHUNK_TOKENS, chunkText, chunkWindows, type ChunkTokenizer } from '../src/embed/chunk';
import { MODELS } from '../src/embed/models';
import { meanPoolNormalize } from '../src/embed/pooling';

/** Токенизатор-пустышка: один токен — одно слово. */
function wordTokenizer(): ChunkTokenizer {
  const vocab: string[] = [];
  return {
    encode: (text) =>
      text
        .split(/\s+/)
        .filter(Boolean)
        .map((word) => {
          let id = vocab.indexOf(word);
          if (id < 0) id = vocab.push(word) - 1;
          return id;
        }),
    decode: (ids) => ids.map((id) => vocab[id]).join(' '),
  };
}

const words = (n: number): string => Array.from({ length: n }, (_, i) => `w${i}`).join(' ');

describe('chunkWindows', () => {
  it('окна по 350 токенов с перекрытием 50', () => {
    expect(chunkWindows(1000)).toEqual([
      [0, 350],
      [300, 650],
      [600, 950],
      [900, 1000],
    ]);
  });

  it('короткий текст — одно окно; пустой — ни одного', () => {
    expect(chunkWindows(120)).toEqual([[0, 120]]);
    expect(chunkWindows(350)).toEqual([[0, 350]]);
    expect(chunkWindows(0)).toEqual([]);
  });

  it('окна покрывают все токены, соседние перекрываются ровно на overlap', () => {
    for (const total of [351, 399, 650, 651, 5000]) {
      const windows = chunkWindows(total);
      expect(windows[0]?.[0]).toBe(0);
      expect(windows.at(-1)?.[1]).toBe(total);
      for (let i = 1; i < windows.length; i++) {
        expect((windows[i - 1]?.[1] ?? 0) - (windows[i]?.[0] ?? 0)).toBe(CHUNK_OVERLAP);
      }
    }
  });

  it('неверные параметры отвергаются', () => {
    expect(() => chunkWindows(10, 0)).toThrow();
    expect(() => chunkWindows(10, 5, 5)).toThrow();
    expect(() => chunkWindows(10, 5, -1)).toThrow();
  });
});

describe('chunkText', () => {
  it('режет по токенизатору модели и сохраняет перекрытие по тексту', () => {
    const chunks = chunkText(words(800), wordTokenizer());
    expect(chunks.map((c) => [c.tokenStart, c.tokenEnd])).toEqual([
      [0, 350],
      [300, 650],
      [600, 800],
    ]);
    expect(chunks[0]?.text.split(' ')).toHaveLength(CHUNK_TOKENS);
    // последние 50 слов первого фрагмента — первые 50 слов второго
    expect(chunks[0]?.text.split(' ').slice(-CHUNK_OVERLAP)).toEqual(chunks[1]?.text.split(' ').slice(0, CHUNK_OVERLAP));
  });

  it('пустой и пробельный текст не даёт фрагментов', () => {
    expect(chunkText('', wordTokenizer())).toEqual([]);
    expect(chunkText('   \n ', wordTokenizer())).toEqual([]);
  });

  it('размер и перекрытие настраиваются', () => {
    expect(chunkText(words(10), wordTokenizer(), { size: 4, overlap: 1 }).map((c) => c.text)).toEqual([
      'w0 w1 w2 w3',
      'w3 w4 w5 w6',
      'w6 w7 w8 w9',
    ]);
  });
});

describe('модели и пулинг', () => {
  it('префиксы и размерности из описаний', () => {
    expect(MODELS['e5-small-q8']).toMatchObject({ queryPrefix: 'query: ', passagePrefix: 'passage: ', dim: 384, pooling: 'mean' });
    expect(MODELS['gemma-q8'].queryPrefix).toBe('task: search result | query: ');
    expect(MODELS['gemma-q4'].passagePrefix).toBe('title: none | text: ');
    expect(MODELS['gemma-q4']).toMatchObject({ dtype: 'q4', pooling: 'sentence_embedding', dim: 768 });
  });

  it('средний пулинг учитывает маску и нормализует', () => {
    // batch=1, tokens=3, dim=2; третий токен — паддинг (маска 0)
    const hidden = Float32Array.from([3, 0, 1, 0, 100, 100]);
    const [vec] = meanPoolNormalize(hidden, [1n, 1n, 0n], 1, 3, 2);
    expect(vec?.[0]).toBeCloseTo(1, 6);
    expect(vec?.[1]).toBeCloseTo(0, 6);
  });
});
