import crypto from 'node:crypto';

/**
 * Подменный эмбеддер для тестов и worker в режиме `fake`: мешок слов, хешированный в `dim` измерений,
 * с нормализацией. Тексты с общими словами ближе друг к другу. Настоящую модель не загружает.
 */
export function fakeVector(text: string, dim: number): Float32Array {
  const v = new Float32Array(dim);
  for (const word of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    const h = crypto.createHash('sha1').update(word).digest();
    v[h.readUInt32LE(0) % dim]! += 1;
  }
  let norm = 0;
  for (let i = 0; i < dim; i++) norm += v[i]! ** 2;
  norm = Math.sqrt(norm);
  if (norm === 0) {
    v[0] = 1;
    return v;
  }
  for (let i = 0; i < dim; i++) v[i]! /= norm;
  return v;
}

/** Нарезка без токенизатора модели: окна по `size` слов с перекрытием `overlap`. */
export function fakeChunks(text: string, size = 350, overlap = 50): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const out: string[] = [];
  for (let start = 0; start < words.length; start += size - overlap) {
    out.push(words.slice(start, start + size).join(' '));
    if (start + size >= words.length) break;
  }
  return out;
}
