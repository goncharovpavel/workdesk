import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { TOKEN_HEADER, type RetryResponse } from '@workdesk/shared';
import type { Config } from '../src/config';
import { openDb } from '../src/db';
import { createServices } from '../src/services';
import { HOST, TOKEN, payload } from './helpers';
import { createNote, getRecord, json, makeStack, okResponse, saveBookmark, send, type Stack } from './stack';

let t: Stack;
afterEach(async () => t?.close());

describe('очередь задач', () => {
  it('повторная постановка сдвигает run_after (заметка считается после паузы в наборе)', async () => {
    t = makeStack();
    const id = await createNote(t.app, 'Длинная заметка. '.repeat(20));
    const first = t.s.jobs.get(id, 'ai')!.runAfter;
    expect(first).toBe(t.clock.now + 60_000);
    t.clock.advance(30_000);
    await send(t.app, 'PATCH', `/api/notes/${id}`, { text: 'Длинная заметка, правка. '.repeat(20) });
    expect(t.s.jobs.get(id, 'ai')!.runAfter).toBe(t.clock.now + 60_000);
    expect(t.s.jobs.get(id, 'embed')!.runAfter).toBe(t.clock.now + 60_000);
    t.clock.advance(59_000);
    await t.s.drain();
    expect(t.transport.requests).toHaveLength(0);
    t.clock.advance(1000);
    await t.s.drain();
    expect(t.transport.requests).toHaveLength(1);
    expect(t.transport.allBodies()).toContain('правка');
  });

  it('старый запуск не помечает done задачу с новой версией', async () => {
    t = makeStack();
    const id = await saveBookmark(t.app);
    const old = t.s.jobs.claim('ai')!;
    expect(old.status).toBe('running');
    // Пока выполнялась — запись поменялась и задача поставлена заново.
    t.db.prepare('UPDATE records SET content_rev = content_rev + 1 WHERE id = ?').run(id);
    t.s.jobs.enqueue(id, 'ai');
    expect(t.s.jobs.complete(old)).toBe(false);
    expect(t.s.jobs.fail(old, 'x', { retryable: true })).toBeNull();
    const job = t.s.jobs.get(id, 'ai')!;
    expect(job).toMatchObject({ status: 'pending', contentRev: old.contentRev + 1 });
  });

  it('«Обновить закладку» во время задачи: результат отброшен, новая задача с новой версией', async () => {
    t = makeStack();
    const p = payload({ thumb: null, url: 'https://example.com/upd' });
    const id = await saveBookmark(t.app, p);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    t.transport.responder = async (req, n) => {
      if (n === 1) await gate;
      return okResponse(req, { title: n === 1 ? 'Старый результат' : 'Новый результат' });
    };
    const running = t.s.aiRunner.tick();
    await new Promise((r) => setTimeout(r, 10));
    const res = await t.app.request(`${HOST}/api/capture/replace`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [TOKEN_HEADER]: TOKEN },
      body: JSON.stringify({ ...p, captureId: crypto.randomUUID(), text: 'Новый текст страницы. '.repeat(10) }),
    });
    expect(res.status).toBe(200);
    release();
    await running;
    expect(t.db.prepare('SELECT count(*) FROM record_ai').pluck().get()).toBe(0);
    expect(t.s.jobs.get(id, 'ai')).toMatchObject({ status: 'pending', contentRev: 2 });
    await t.s.drain();
    expect((await getRecord(t.app, id)).ai?.title).toBe('Новый результат');
    expect(t.transport.userMessages()[1]).toContain('Новый текст страницы');
  });

  it('running при старте → pending; retry сбрасывает попытки', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'workdesk-s4-restart-'));
    const file = path.join(tmp, 'workdesk.db');
    t = makeStack({ dbFile: file });
    const id = await saveBookmark(t.app);
    t.s.jobs.claim('ai');
    expect(t.s.jobs.get(id, 'ai')?.status).toBe('running');
    // «Перезапуск»: новые сервисы на той же базе.
    const db2 = openDb(file);
    const s2 = createServices(db2, t.config, { embed: null });
    expect(s2.jobs.get(id, 'ai')?.status).toBe('pending');
    db2.close();

    t.transport.responder = () => {
      throw new Error('нечто');
    };
    t.db.prepare("UPDATE jobs SET status = 'error', attempts = 5, last_error = 'x' WHERE kind = 'ai'").run();
    const r = await json<RetryResponse>(send(t.app, 'POST', '/api/processing/retry', { recordId: id, kind: 'ai' }));
    expect(r.queued).toBe(1);
    expect(t.s.jobs.get(id, 'ai')).toMatchObject({ status: 'pending', attempts: 0, lastError: null });
    expect((await json<RetryResponse>(send(t.app, 'POST', '/api/processing/retry', {}))).queued).toBe(0);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('удаление записи удаляет её задачи', async () => {
    t = makeStack();
    const id = await saveBookmark(t.app);
    expect(t.db.prepare('SELECT count(*) FROM jobs WHERE record_id = ?').pluck().get(id)).toBe(2);
    await send(t.app, 'DELETE', `/api/records/${id}`);
    expect(t.db.prepare('SELECT count(*) FROM jobs').pluck().get()).toBe(0);
  });
});

describe('правила доменов', () => {
  it('тип по правилу ставится сразу при приёме: поддомен наследует, точное важнее', async () => {
    t = makeStack();
    const reddit = await saveBookmark(t.app, { url: 'https://old.reddit.com/r/x/comments/1/y/' });
    const gh = await saveBookmark(t.app, { url: 'https://github.com/a/b' });
    const none = await saveBookmark(t.app, { url: 'https://notreddit.com/a' });
    expect(t.db.prepare('SELECT id, type, type_source FROM records ORDER BY seq').all()).toEqual([
      { id: reddit, type: 'discussion', type_source: 'rule' },
      { id: gh, type: 'tool', type_source: 'rule' },
      { id: none, type: null, type_source: null },
    ]);
    t.s.rules.set('gist.github.com', 'other');
    const gist = await saveBookmark(t.app, { url: 'https://gist.github.com/a/1' });
    expect((await getRecord(t.app, gist)).type).toBe('other');
  });

  it('ручной тип и заметку правило не трогает; удаление правила тип не меняет', async () => {
    t = makeStack();
    const p = payload({ thumb: null, url: 'https://habr.com/ru/articles/5/' });
    const id = await saveBookmark(t.app, p);
    expect((await getRecord(t.app, id)).type).toBe('article');
    t.db.prepare("UPDATE records SET type = 'service', type_source = 'manual' WHERE id = ?").run(id);
    await t.app.request(`${HOST}/api/capture/replace`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [TOKEN_HEADER]: TOKEN },
      body: JSON.stringify({ ...p, captureId: crypto.randomUUID() }),
    });
    expect(await getRecord(t.app, id)).toMatchObject({ type: 'service', typeSource: 'manual' });
    // Ручной тип и AI не меняет (тип не спрашивается).
    await t.s.drain();
    expect(t.transport.systemMessages().at(-1)).toMatch(/уже известен: service/);
    expect(await getRecord(t.app, id)).toMatchObject({ type: 'service', typeSource: 'manual' });

    const other = await saveBookmark(t.app, { url: 'https://medium.com/@a/b' });
    expect(t.s.rules.remove('medium.com')).toBe(true);
    expect((await getRecord(t.app, other)).type).toBe('article');
    expect(t.s.rules.list().map((r) => r.domain)).not.toContain('medium.com');
    expect(t.s.rules.set('не домен', 'tool')).toBeNull();
  });
});

describe('записи, сохранённые до этапа 4', () => {
  it('при старте все записи без задач получают задачи и тип по правилу', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'workdesk-s4-backfill-'));
    const file = path.join(tmp, 'workdesk.db');
    const db = openDb(file);
    // Как после этапа 3b: записи без задач и без типа.
    db.exec(`INSERT INTO records (id, kind, url, url_key, host, created_at, updated_at) VALUES
        ('rec-reddit', 'bookmark', 'https://www.reddit.com/r/a', 'k1', 'www.reddit.com', 'now', 'now'),
        ('rec-plain1', 'bookmark', 'https://example.com/', 'k2', 'example.com', 'now', 'now');
      INSERT INTO record_texts (record_id, text) VALUES ('rec-reddit', 'текст'), ('rec-plain1', 'текст');
      INSERT INTO records (id, kind, created_at, updated_at, private, note_source, type, type_source) VALUES
        ('note-priv1', 'note', 'now', 'now', 1, 'app', 'note', 'note'),
        ('note-short', 'note', 'now', 'now', 0, 'app', 'note', 'note');
      INSERT INTO record_texts (record_id, text) VALUES ('note-priv1', '${'секрет '.repeat(50)}'), ('note-short', 'коротко');`);
    const config: Config = { port: 1, dataDir: tmp, token: 'x', ai: { processing: { baseUrl: '', apiKey: 'k', model: 'm' }, answers: { baseUrl: '', apiKey: '', model: '' } } };
    const s = createServices(db, config, { embed: null });
    const rows = db.prepare('SELECT r.id, r.type, r.type_source, e.status AS embed, a.status AS ai FROM records r LEFT JOIN jobs e ON e.record_id = r.id AND e.kind = \'embed\' LEFT JOIN jobs a ON a.record_id = r.id AND a.kind = \'ai\' ORDER BY r.id').all();
    expect(rows).toEqual([
      { id: 'note-priv1', type: 'note', type_source: 'note', embed: 'pending', ai: 'skipped' },
      { id: 'note-short', type: 'note', type_source: 'note', embed: 'pending', ai: 'skipped' },
      { id: 'rec-plain1', type: null, type_source: null, embed: 'pending', ai: 'pending' },
      { id: 'rec-reddit', type: 'discussion', type_source: 'rule', embed: 'pending', ai: 'pending' },
    ]);
    await s.stop();
    db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});
