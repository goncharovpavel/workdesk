import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { EXTENSION_VERSION_HEADER, TOKEN_HEADER, type ProcessingResponse, type RulesResponse } from '@workdesk/shared';
import { AiHttpError } from '../src/ai/types';
import { builtExtensionVersion } from '../src/extension-version';
import { HOST, TOKEN } from './helpers';
import { LONG_NOTE, createNote, json, makeStack, saveBookmark, send, type Stack } from './stack';

let t: Stack;
afterEach(async () => t?.close());

describe('правила доступа: /api/processing, /api/processing/retry, /api/rules* — только same-origin', () => {
  it('same-origin — 200; чужой сайт, прямой переход и токен плагина — 403', async () => {
    t = makeStack();
    const id = await saveBookmark(t.app);
    const ROUTES: [string, string, string?][] = [
      ['GET', '/api/processing'],
      ['POST', '/api/processing/retry', '{}'],
      ['GET', '/api/rules'],
      ['POST', '/api/rules', JSON.stringify({ domain: 'example.org', type: 'tool' })],
      ['POST', '/api/rules/example.org/apply', '{}'],
      ['DELETE', '/api/rules/example.org'],
      ['POST', '/api/rules/dismissed', JSON.stringify({ domain: 'example.org' })],
      ['DELETE', '/api/rules/dismissed/example.org'],
      ['PUT', `/api/records/${id}/type`, JSON.stringify({ type: 'service' })],
      ['GET', `/api/records/${id}/similar`],
    ];
    for (const [method, p, payload] of ROUTES) {
      const body = payload;
      const ok = await t.app.request(`${HOST}${p}`, { method, body, headers: { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' } });
      expect(ok.status, `${method} ${p}`).toBe(200);
      for (const headers of [{ 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'none' }, {}, { 'sec-fetch-site': 'same-origin', [TOKEN_HEADER]: TOKEN }, { [TOKEN_HEADER]: TOKEN }] as Record<string, string>[]) {
        const res = await t.app.request(`${HOST}${p}`, { method, body, headers: { 'content-type': 'application/json', ...headers } });
        expect(res.status, `${method} ${p} ${JSON.stringify(headers)}`).toBe(403);
      }
    }
  });
});

describe('/api/processing', () => {
  it('AI, эмбеддинги, счётчики и ошибки; ключ не отдаётся', async () => {
    t = makeStack({ apiKey: 'sk-секретный-ключ', configFile: '/tmp/home/config.json' });
    t.transport.responder = () => {
      throw new AiHttpError(401, 'bad key');
    };
    const id = await saveBookmark(t.app);
    await saveBookmark(t.app, { url: 'https://example.com/2' });
    await t.s.drain();
    const raw = await (await send(t.app, 'GET', '/api/processing')).text();
    expect(raw).not.toContain('sk-секретный-ключ');
    const st = JSON.parse(raw) as ProcessingResponse;
    expect(st.ai).toEqual({ configured: true, model: 'deepseek-flash' });
    expect(st.embeddings).toMatchObject({ model: 'fake-64', state: 'loaded', reason: null });
    expect(st.jobs.ai).toMatchObject({ error: 2, pending: 0, done: 0 });
    expect(st.jobs.embed).toMatchObject({ done: 2 });
    expect(st.errors).toHaveLength(2);
    expect(st.errors[1]).toMatchObject({ recordId: id, title: 'Заголовок', kind: 'ai', attempts: 1 });
    expect(st.errors[0]!.error).toMatch(/401/);
    expect(st.configFile).toBe('/tmp/home/config.json');

    // Повтор одной записи и всех.
    expect(await json(send(t.app, 'POST', '/api/processing/retry', { recordId: id }))).toEqual({ queued: 1 });
    expect(await json(send(t.app, 'POST', '/api/processing/retry'))).toEqual({ queued: 1 });
    expect(await json(send(t.app, 'POST', '/api/processing/retry', { kind: 'embed' }))).toEqual({ queued: 0 });
    expect((await send(t.app, 'POST', '/api/processing/retry', { kind: 'x' })).status).toBe(400);
    expect((await t.app.request(`${HOST}/api/processing/retry`, { method: 'POST', body: '{', headers: { 'sec-fetch-site': 'same-origin' } })).status).toBe(400);
  });

  it('счётчики по записям: ошибка одной задачи — failed, pending — queued, приватная заметка — ready, удалённые не считаются', async () => {
    t = makeStack();
    const failedId = await saveBookmark(t.app, { url: 'https://example.com/failed' });
    const queuedId = await saveBookmark(t.app, { url: 'https://example.com/queued' });
    const readyId = await saveBookmark(t.app, { url: 'https://example.com/ready' });
    const noteId = await createNote(t.app, LONG_NOTE, true);
    const deletedId = await saveBookmark(t.app, { url: 'https://example.com/deleted' });
    await t.s.drain();

    t.db.prepare("UPDATE jobs SET status = 'error', last_error = 'boom' WHERE record_id = ? AND kind = 'ai'").run(failedId);
    t.db.prepare("UPDATE jobs SET status = 'pending' WHERE record_id = ? AND kind = 'embed'").run(queuedId);
    // Задержка обработки заметки (60 с) не должна влиять на сценарий: эмбеддинг готов, AI пропущен.
    t.db.prepare("UPDATE jobs SET status = 'done' WHERE record_id = ? AND kind = 'embed'").run(noteId);
    expect((await send(t.app, 'DELETE', `/api/records/${deletedId}`)).status).toBe(200);

    const st = await json<ProcessingResponse>(send(t.app, 'GET', '/api/processing'));
    expect(st.records).toEqual({ total: 4, ready: 2, queued: 1, failed: 1 });
    expect(st.records.ready + st.records.queued + st.records.failed).toBe(st.records.total);
    // Приватная заметка без задачи AI: эмбеддинг готов, ошибок и очереди нет.
    expect(t.s.jobs.get(noteId, 'ai')?.status).toBe('skipped');
    expect(t.s.jobs.get(noteId, 'embed')?.status).toBe('done');
    expect(t.s.jobs.get(readyId, 'ai')?.status).toBe('done');
  });

  it('эмбеддинги не настроены — unavailable с причиной', async () => {
    t = makeStack({ noEmbed: true });
    const st = await json<ProcessingResponse>(send(t.app, 'GET', '/api/processing'));
    expect(st.embeddings.state).toBe('unavailable');
    expect(st.embeddings.reason).toBeTruthy();
  });
});

describe('/api/rules', () => {
  it('список правил по умолчанию', async () => {
    t = makeStack();
    const r = await json<RulesResponse>(send(t.app, 'GET', '/api/rules'));
    expect(r.rules.map((x) => `${x.domain}:${x.type}`).sort()).toEqual(['github.com:tool', 'habr.com:article', 'medium.com:article', 'news.ycombinator.com:discussion', 'reddit.com:discussion']);
  });
});

describe('/api/search', () => {
  it('неверный mode — 400', async () => {
    t = makeStack();
    expect((await send(t.app, 'GET', '/api/search?q=x&mode=vector')).status).toBe(400);
  });
});

describe('/api/processing: версия плагина', () => {
  it('запоминает версию только из запроса к /api/capture* с верным токеном', async () => {
    t = makeStack();
    const before = await json<ProcessingResponse>(send(t.app, 'GET', '/api/processing'));
    expect(before.extension.version).toBeNull();
    expect(before.extension.seenAt).toBeNull();

    // Неверный токен и мусор вместо версии — не запоминаются.
    await t.app.request(`${HOST}/api/capture/ping`, { headers: { [TOKEN_HEADER]: 'wrong', [EXTENSION_VERSION_HEADER]: '9.9.9' } });
    await t.app.request(`${HOST}/api/capture/ping`, { headers: { [TOKEN_HEADER]: TOKEN, [EXTENSION_VERSION_HEADER]: '<b>1</b>' } });
    expect((await json<ProcessingResponse>(send(t.app, 'GET', '/api/processing'))).extension.version).toBeNull();

    const ok = await t.app.request(`${HOST}/api/capture/ping`, { headers: { [TOKEN_HEADER]: TOKEN, [EXTENSION_VERSION_HEADER]: '0.6.1' } });
    expect(ok.status).toBe(200);
    const after = await json<ProcessingResponse>(send(t.app, 'GET', '/api/processing'));
    expect(after.extension.version).toBe('0.6.1');
    expect(after.extension.seenAt).toMatch(/^\d{4}-\d\d-\d\dT/);
  });
});

describe('builtExtensionVersion', () => {
  it('читает версию из manifest.json; нет файла или мусор — null', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wd-ext-'));
    const file = path.join(dir, 'manifest.json');
    expect(builtExtensionVersion(file)).toBeNull();
    fs.writeFileSync(file, JSON.stringify({ version: '0.6.1' }));
    expect(builtExtensionVersion(file)).toBe('0.6.1');
    fs.writeFileSync(file, '{');
    expect(builtExtensionVersion(file)).toBeNull();
    fs.rmSync(dir, { recursive: true });
  });
});
