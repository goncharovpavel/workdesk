import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import type { Hono } from 'hono';
import { TOKEN_HEADER, type CapturePayload } from '@workdesk/shared';
import { createApp } from '../src/app';
import type { Config } from '../src/config';
import { openDb } from '../src/db';
import { setLanguage } from '../src/settings/language';

export const PORT = 4791;
export const TOKEN = 'intake-token-0123456789-intake-token-01234';
export const HOST = `http://127.0.0.1:${PORT}`;

export type TestApp = { app: Hono; db: Database.Database; dataDir: string; close(): void };

export function makeApp(): TestApp {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'workdesk-test-'));
  const dataDir = path.join(tmp, 'data');
  fs.mkdirSync(dataDir);
  const webDistDir = path.join(tmp, 'dist');
  fs.mkdirSync(webDistDir);
  fs.writeFileSync(path.join(webDistDir, 'index.html'), '<p>stub</p>');
  const db = openDb(path.join(dataDir, 'workdesk.db'));
  // Существующие тесты идут по-русски; английский — в тестах языка.
  setLanguage('ru', db);
  const config: Config = {
    port: PORT,
    dataDir,
    token: TOKEN,
    ai: { processing: { baseUrl: '', apiKey: '', model: '' }, answers: { baseUrl: '', apiKey: '', model: '' } },
  };
  return {
    app: createApp({ config, db, webDistDir }),
    db,
    dataDir,
    close: () => {
      db.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    },
  };
}

/** Маленький настоящий JPEG-заголовок: FF D8 FF E0 … */
export const JPEG_BASE64 = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 7), Buffer.from([0xff, 0xd9])]).toString('base64');

export function payload(overrides: Partial<CapturePayload> = {}): CapturePayload {
  return {
    captureId: crypto.randomUUID(),
    capturedAt: '2026-11-20T10:00:00.000Z',
    url: 'https://example.com/article',
    tabTitle: 'Вкладка',
    card: { title: 'Заголовок', description: 'Описание страницы', siteName: 'Сайт', pageType: 'article', publishedAt: null, imageUrl: null },
    text: 'Текст страницы про сохранение закладок. '.repeat(10),
    blocks: null,
    textSource: 'readability',
    extractor: null,
    textTruncated: false,
    discussion: null,
    thumb: JPEG_BASE64,
    ...overrides,
  };
}

export function postCapture(app: Hono, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return Promise.resolve(
    app.request(`${HOST}/api/capture`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [TOKEN_HEADER]: TOKEN, ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
  );
}

export function ui(app: Hono, urlPath: string, method = 'GET'): Promise<Response> {
  return Promise.resolve(app.request(`${HOST}${urlPath}`, { method, headers: { 'sec-fetch-site': 'same-origin' } }));
}

export function thumbFiles(dataDir: string): string[] {
  const dir = path.join(dataDir, 'thumbs');
  return fs.existsSync(dir) ? fs.readdirSync(dir) : [];
}
