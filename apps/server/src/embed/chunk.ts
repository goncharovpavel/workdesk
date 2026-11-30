/** Нарезка текста на фрагменты по токенам токенизатора модели. */

export const CHUNK_TOKENS = 350;
export const CHUNK_OVERLAP = 50;

export type ChunkTokenizer = {
  /** Токены без служебных (CLS/SEP, BOS/EOS). */
  encode(text: string): number[];
  decode(ids: number[]): string;
};

export type Chunk = { text: string; tokenStart: number; tokenEnd: number };

/** Окна из `size` токенов с шагом `size - overlap`. Последнее окно не короче перекрытия, лишнего хвоста нет. */
export function chunkWindows(total: number, size: number = CHUNK_TOKENS, overlap: number = CHUNK_OVERLAP): Array<[number, number]> {
  if (size <= 0) throw new Error('size должен быть положительным');
  if (overlap < 0 || overlap >= size) throw new Error('overlap должен быть в диапазоне [0, size)');
  const windows: Array<[number, number]> = [];
  if (total <= 0) return windows;
  const step = size - overlap;
  for (let start = 0; ; start += step) {
    const end = Math.min(start + size, total);
    windows.push([start, end]);
    if (end >= total) break;
  }
  return windows;
}

export function chunkText(
  text: string,
  tokenizer: ChunkTokenizer,
  { size = CHUNK_TOKENS, overlap = CHUNK_OVERLAP }: { size?: number; overlap?: number } = {},
): Chunk[] {
  const ids = tokenizer.encode(text);
  const chunks: Chunk[] = [];
  for (const [start, end] of chunkWindows(ids.length, size, overlap)) {
    const piece = tokenizer.decode(ids.slice(start, end)).trim();
    if (piece.length > 0) chunks.push({ text: piece, tokenStart: start, tokenEnd: end });
  }
  return chunks;
}
