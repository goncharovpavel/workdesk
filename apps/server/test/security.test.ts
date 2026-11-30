import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import type { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TOKEN_HEADER } from '@workdesk/shared';
import { createApp } from '../src/app';
import type { Config } from '../src/config';
import { openDb } from '../src/db';
import { setLanguage } from '../src/settings/language';

const PORT = 4791;
const TOKEN = 'test-token-0123456789-test-token-0123456789a';
const INDEX_HTML = '<!doctype html><title>stub</title><p>workdesk-stub</p>';

let tmp: string;
let db: Database.Database;
let app: Hono;
let emptyApp: Hono;

const config: Config = {
  port: PORT,
  dataDir: '',
  token: TOKEN,
  ai: {
    processing: { baseUrl: '', apiKey: '', model: '' },
    answers: { baseUrl: '', apiKey: '', model: '' },
  },
};

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'workdesk-'));
  const webDistDir = path.join(tmp, 'dist');
  const emptyDistDir = path.join(tmp, 'empty-dist');
  fs.mkdirSync(webDistDir);
  fs.mkdirSync(emptyDistDir);
  fs.writeFileSync(path.join(webDistDir, 'index.html'), INDEX_HTML);
  db = openDb(path.join(tmp, 'workdesk.db'));
  setLanguage('ru', db);
  app = createApp({ config, db, webDistDir });
  emptyApp = createApp({ config, db, webDistDir: emptyDistDir });
});

afterAll(() => {
  db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

function get(
  host: string,
  urlPath: string,
  headers: Record<string, string> = {},
  target: Hono = app,
  method = 'GET',
) {
  return target.request(`http://${host}${urlPath}`, { method, headers });
}

const LOCAL = `localhost:${PORT}`;

function expectHardened(res: Response) {
  expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'self'");
  expect(res.headers.get('access-control-allow-origin')).toBeNull();
}

describe('Host', () => {
  it.each([
    ['evil.example:4791', 403],
    ['localhost:9999', 403],
    ['localhost', 403],
    ['127.0.0.1:9999', 403],
    ['localhost:4791', 200],
    ['127.0.0.1:4791', 200],
    ['LOCALHOST:4791', 200],
  ])('%s -> %i', async (host, status) => {
    const res = await get(host, '/', { 'sec-fetch-site': 'none' });
    expect(res.status).toBe(status);
    expectHardened(res);
  });

  it('чужой Host блокируется и для API, даже с верным токеном', async () => {
    const res = await get('evil.example:4791', '/api/health', { [TOKEN_HEADER]: TOKEN });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'forbidden_host' });
  });

  it('используется заголовок Host, если он передан', async () => {
    const res = await app.request('http://localhost:4791/', {
      headers: { host: 'evil.example:4791' },
    });
    expect(res.status).toBe(403);
  });

  it.each(['localhost:4791', '127.0.0.1:4791'])('%s пропускается и в API', async (host) => {
    const res = await get(host, '/api/health', { 'sec-fetch-site': 'same-origin' });
    expect(res.status).toBe(200);
  });
});

describe('/api/*', () => {
  const cases: [string, Record<string, string>, number][] = [
    ['same-origin', { 'sec-fetch-site': 'same-origin' }, 200],
    ['cross-site', { 'sec-fetch-site': 'cross-site' }, 403],
    ['same-site', { 'sec-fetch-site': 'same-site' }, 403],
    ['none', { 'sec-fetch-site': 'none' }, 403],
    ['без заголовка', {}, 403],
    // Токен плагина на API интерфейса не действует.
    ['верный токен + cross-site', { [TOKEN_HEADER]: TOKEN, 'sec-fetch-site': 'cross-site' }, 403],
    ['верный токен + same-origin', { [TOKEN_HEADER]: TOKEN, 'sec-fetch-site': 'same-origin' }, 403],
    ['верный токен без Sec-Fetch-Site', { [TOKEN_HEADER]: TOKEN }, 403],
    ['неверный токен', { [TOKEN_HEADER]: 'wrong' }, 403],
    ['пустой токен', { [TOKEN_HEADER]: '' }, 403],
  ];

  it.each(cases)('GET /api/health: %s -> %i', async (_name, headers, status) => {
    const res = await get(LOCAL, '/api/health', headers);
    expect(res.status).toBe(status);
    expectHardened(res);
  });

  it('коды ошибок в теле', async () => {
    expect(await (await get(LOCAL, '/api/health')).json()).toEqual({ error: 'forbidden_origin' });
    expect(await (await get(LOCAL, '/api/health', { [TOKEN_HEADER]: TOKEN })).json()).toEqual({
      error: 'token_not_allowed',
    });
  });

  it('ответ health содержит версию и схему', async () => {
    const res = await get(LOCAL, '/api/health', { 'sec-fetch-site': 'same-origin' });
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ ok: true, schemaVersion: 11 });
    expect(typeof body.version).toBe('string');
  });

  it('неизвестный путь API -> 404 not_found (после проверки доступа)', async () => {
    const ok = await get(LOCAL, '/api/nope', { 'sec-fetch-site': 'same-origin' });
    expect(ok.status).toBe(404);
    expect(await ok.json()).toEqual({ error: 'not_found' });
    expectHardened(ok);

    const denied = await get(LOCAL, '/api/nope', { 'sec-fetch-site': 'cross-site' });
    expect(denied.status).toBe(403);
  });

  it('не-GET методы подчиняются тем же правилам', async () => {
    const crossPost = await get(LOCAL, '/api/health', { 'sec-fetch-site': 'cross-site' }, app, 'POST');
    expect(crossPost.status).toBe(403);
    const sameOriginPost = await get(LOCAL, '/api/health', { 'sec-fetch-site': 'same-origin' }, app, 'POST');
    expect(sameOriginPost.status).toBe(404);
  });

  it('OPTIONS (preflight) идёт по тем же правилам и без CORS-заголовков', async () => {
    const preflight = await get(
      LOCAL,
      '/api/health',
      { 'sec-fetch-site': 'cross-site', origin: 'https://evil.example', 'access-control-request-method': 'GET' },
      app,
      'OPTIONS',
    );
    expect(preflight.status).toBe(403);
    expectHardened(preflight);
    expect(preflight.headers.get('access-control-allow-methods')).toBeNull();
  });
});

describe('/api/capture*: только с верным токеном', () => {
  const paths = ['/api/capture', '/api/capture/ping', '/api/capture/replace', '/api/capture/meta', '/api/capture/selection'];

  it.each(paths)('%s: верный токен пропускается (cross-site, без Sec-Fetch-Site)', async (urlPath) => {
    const ping = await get(LOCAL, '/api/capture/ping', { [TOKEN_HEADER]: TOKEN, 'sec-fetch-site': 'cross-site' });
    expect(ping.status).toBe(200);
    const res = await get(LOCAL, urlPath, { [TOKEN_HEADER]: TOKEN });
    expect(res.status).not.toBe(401);
    expect(res.status).not.toBe(403);
    expectHardened(res);
  });

  it.each(paths)('%s: без токена → 401, даже same-origin', async (urlPath) => {
    for (const headers of [{}, { 'sec-fetch-site': 'same-origin' }, { 'sec-fetch-site': 'cross-site' }] as Record<string, string>[]) {
      const res = await get(LOCAL, urlPath, headers, app, urlPath === '/api/capture/ping' ? 'GET' : 'POST');
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: 'bad_token' });
    }
  });

  it.each([
    ['неверный', 'wrong'],
    ['той же длины', 'x'.repeat(TOKEN.length)],
    ['пустой', ''],
  ])('%s токен → 401', async (_name, token) => {
    const res = await get(LOCAL, '/api/capture/ping', { [TOKEN_HEADER]: token });
    expect(res.status).toBe(401);
  });

  it('похожий путь /api/captures — это API интерфейса', async () => {
    const res = await get(LOCAL, '/api/captures', { [TOKEN_HEADER]: TOKEN });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'token_not_allowed' });
  });

  it.each(['/api/records', '/api/search?q=a', '/api/records/abcdefgh12'])('токен на %s → 403 token_not_allowed', async (urlPath) => {
    const res = await get(LOCAL, urlPath, { [TOKEN_HEADER]: TOKEN, 'sec-fetch-site': 'same-origin' });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'token_not_allowed' });
  });

  it('чужой сайт: API интерфейса, приём без токена и страница — отказ', async () => {
    expect((await get(LOCAL, '/api/records', { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect((await get(LOCAL, '/api/capture', { 'sec-fetch-site': 'cross-site' }, app, 'POST')).status).toBe(401);
    expect((await get(LOCAL, '/', { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
  });
});

describe('/thumbs/* — по правилу страниц', () => {
  it('same-origin и прямой переход пропускаются, чужой сайт — нет', async () => {
    // Файла нет → 404, но доступ пропущен.
    expect((await get(LOCAL, '/thumbs/AAAAAAAAAAAAAAAAAAAAAA.jpg', { 'sec-fetch-site': 'same-origin' })).status).toBe(404);
    expect((await get(LOCAL, '/thumbs/AAAAAAAAAAAAAAAAAAAAAA.jpg', { 'sec-fetch-site': 'none' })).status).toBe(404);
    expect((await get(LOCAL, '/thumbs/AAAAAAAAAAAAAAAAAAAAAA.jpg', { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
  });
});

describe('страницы и статика', () => {
  it.each([
    ['без заголовка', {}],
    ['none', { 'sec-fetch-site': 'none' }],
    ['same-origin', { 'sec-fetch-site': 'same-origin' }],
  ])('/: %s -> 200 с index.html', async (_name, headers) => {
    const res = await get(LOCAL, '/', headers);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(INDEX_HTML);
    expectHardened(res);
  });

  it.each([
    ['cross-site', { 'sec-fetch-site': 'cross-site' }],
    ['same-site', { 'sec-fetch-site': 'same-site' }],
  ])('/: %s -> 403', async (_name, headers) => {
    const res = await get(LOCAL, '/', headers);
    expect(res.status).toBe(403);
    expectHardened(res);
  });

  it('прямой запрос файла index.html', async () => {
    const res = await get(LOCAL, '/index.html');
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(INDEX_HTML);
  });

  it('SPA: путь без файла отдаёт index.html', async () => {
    const res = await get(LOCAL, '/some/deep/route');
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(INDEX_HTML);
    expectHardened(res);
  });

  it('без index.html -> 503 с пояснением', async () => {
    for (const urlPath of ['/', '/some/route']) {
      const res = await get(LOCAL, urlPath, {}, emptyApp);
      expect(res.status).toBe(503);
      expect(await res.text()).toBe('Интерфейс не собран: выполните pnpm build:web');
      expectHardened(res);
    }
  });

  it('API при несобранном интерфейсе работает', async () => {
    const res = await get(LOCAL, '/api/health', { 'sec-fetch-site': 'same-origin' }, emptyApp);
    expect(res.status).toBe(200);
  });
});
