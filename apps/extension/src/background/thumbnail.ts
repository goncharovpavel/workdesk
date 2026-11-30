import { LIMITS } from '@workdesk/shared';

export const THUMB_MAX_WIDTH = LIMITS.thumbWidth;
export const THUMB_QUALITY = 0.72;
/** Второй, последний заход, если первый JPEG больше лимита. */
export const THUMB_RETRY_QUALITY = 0.45;

/** Размер миниатюры: ширина не больше `maxWidth`, пропорции сохраняются, увеличения нет. */
export function fitWidth(width: number, height: number, maxWidth: number = THUMB_MAX_WIDTH): { width: number; height: number } {
  if (width <= 0 || height <= 0) return { width: 0, height: 0 };
  if (width <= maxWidth) return { width, height };
  return { width: maxWidth, height: Math.max(1, Math.round((height * maxWidth) / width)) };
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(binary);
}

export type Encoder = (quality: number) => Promise<Blob>;

/** Первый JPEG; если больше лимита — один раз пережать с меньшим качеством, иначе без миниатюры. */
export async function encodeWithinLimit(encode: Encoder, maxBytes: number = LIMITS.thumbBytes): Promise<Blob | null> {
  const first = await encode(THUMB_QUALITY);
  if (first.size <= maxBytes) return first;
  const second = await encode(THUMB_RETRY_QUALITY);
  return second.size <= maxBytes ? second : null;
}

/** Из data URL скриншота — JPEG (base64) шириной не больше 640 px и не больше 300 КБ, либо null. */
export async function makeThumbnail(dataUrl: string): Promise<string | null> {
  const source = await (await fetch(dataUrl)).blob();
  const bitmap = await createImageBitmap(source);
  try {
    const { width, height } = fitWidth(bitmap.width, bitmap.height);
    if (width === 0) return null;
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('нет 2d-контекста');
    ctx.drawImage(bitmap, 0, 0, width, height);
    const blob = await encodeWithinLimit((quality) => canvas.convertToBlob({ type: 'image/jpeg', quality }));
    return blob ? bytesToBase64(new Uint8Array(await blob.arrayBuffer())) : null;
  } finally {
    bitmap.close();
  }
}
