import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Hono } from 'hono';
import { LIMITS } from '@workdesk/shared';

/** Файлы миниатюр `<dataDir>/thumbs/<случайное имя>.jpg` и маршрут `/thumbs/:name`. */

export const THUMB_NAME = /^[A-Za-z0-9_-]{22}\.jpg$/;

export function thumbsDir(dataDir: string): string {
  return path.join(dataDir, 'thumbs');
}

export function thumbUrl(name: string | null): string | null {
  return name ? `/thumbs/${name}` : null;
}

export type ThumbCheck = { ok: true; bytes: Buffer } | { ok: false; error: string };

/** base64 → JPEG: начало `FF D8 FF` и размер не больше лимита. */
export function decodeThumb(base64: string): ThumbCheck {
  const bytes = Buffer.from(base64, 'base64');
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) return { ok: false, error: 'thumb_not_jpeg' };
  if (bytes.length > LIMITS.thumbBytes) return { ok: false, error: 'thumb_too_large' };
  return { ok: true, bytes };
}

export function writeThumb(dataDir: string, bytes: Buffer): string {
  const dir = thumbsDir(dataDir);
  fs.mkdirSync(dir, { recursive: true });
  const name = `${crypto.randomBytes(16).toString('base64url')}.jpg`;
  fs.writeFileSync(path.join(dir, name), bytes, { flag: 'wx' });
  return name;
}

export function removeThumb(dataDir: string, name: string | null): void {
  if (!name || !THUMB_NAME.test(name)) return;
  fs.rmSync(path.join(thumbsDir(dataDir), name), { force: true });
}

export function registerThumbs(app: Hono, { dataDir }: { dataDir: string }): void {
  app.get('/thumbs/:name', (c) => {
    const name = c.req.param('name');
    if (!THUMB_NAME.test(name)) return c.text('not found', 404);
    let body: Buffer;
    try {
      body = fs.readFileSync(path.join(thumbsDir(dataDir), name));
    } catch {
      return c.text('not found', 404);
    }
    return c.body(new Uint8Array(body), 200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=31536000, immutable' });
  });
}
