import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { AiGateway, PrivateRecordError } from '../src/ai/gateway';
import crypto from 'node:crypto';
import { TOKEN_HEADER } from '@workdesk/shared';
import { HOST, TOKEN } from './helpers';
import { LONG_NOTE, createNote, getRecord, makeStack, okResponse, saveBookmark, send, type Stack } from './stack';

/** Приватная запись не уходит внешнему AI ни при каких правках. Подменный транспорт пишет тела всех запросов. */

let t: Stack;
afterEach(async () => t?.close());

const CANARY = 'КАНАРЕЙКА-7f3a9c-приватно';

describe('приватность', () => {
  it('канарейка в приватной заметке среди обычных записей: после всех задач её нет ни в одном теле', async () => {
    t = makeStack();
    await saveBookmark(t.app, { url: 'https://example.com/a' });
    await saveBookmark(t.app, { url: 'https://habr.com/ru/articles/1/' });
    const priv = await createNote(t.app, `Секрет: ${CANARY}. ${LONG_NOTE}`, true);
    const open = await createNote(t.app, `Обычная заметка. ${LONG_NOTE}`);
    // Выделение тоже обычная заметка; приватную правим — новый текст тоже с канарейкой.
    await send(t.app, 'PATCH', `/api/notes/${priv}`, { text: `Правка ${CANARY} ${LONG_NOTE}` });
    t.clock.advance(61_000);
    await t.s.drain();

    expect(t.transport.requests.length).toBe(3);
    expect(t.transport.allBodies()).not.toContain(CANARY);
    expect(t.transport.allBodies()).toContain('Обычная заметка');
    expect(t.s.jobs.get(priv, 'ai')?.status).toBe('skipped');
    expect(t.s.jobs.get(open, 'ai')?.status).toBe('done');
    // Эмбеддинги локальные: у приватной заметки они есть.
    expect(t.s.jobs.get(priv, 'embed')?.status).toBe('done');
    expect(t.db.prepare('SELECT count(*) FROM chunks WHERE record_id = ?').pluck().get(priv)).toBeGreaterThan(0);
  });

  it('заметку сделали приватной, пока задача ждала: запроса нет', async () => {
    t = makeStack();
    const id = await createNote(t.app, `${CANARY} ${LONG_NOTE}`);
    expect(t.s.jobs.get(id, 'ai')?.status).toBe('pending');
    await send(t.app, 'PATCH', `/api/notes/${id}`, { private: true });
    t.clock.advance(61_000);
    await t.s.drain();
    expect(t.transport.requests).toHaveLength(0);
    expect(t.s.jobs.get(id, 'ai')?.status).toBe('skipped');
  });

  it('сделали приватной во время запроса: результат не записан, record_ai нет, в индексе нет AI', async () => {
    t = makeStack();
    const id = await createNote(t.app, `Обычный текст ${LONG_NOTE}`);
    t.clock.advance(61_000);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    t.transport.responder = async (req) => {
      await gate;
      return okResponse(req, { summary: 'Пересказ со словом шпинат.', tags: ['шпинат'] });
    };
    const running = t.s.aiRunner.tick();
    await new Promise((r) => setTimeout(r, 10));
    expect(t.transport.requests).toHaveLength(1);
    const res = await send(t.app, 'PATCH', `/api/notes/${id}`, { private: true });
    expect(res.status).toBe(200);
    release();
    await running;

    expect(t.db.prepare('SELECT count(*) FROM record_ai WHERE record_id = ?').pluck().get(id)).toBe(0);
    const ids = ((await (await send(t.app, 'GET', '/api/search?q=шпинат&mode=fts')).json()) as { items: { id: string }[] }).items.map((i) => i.id);
    expect(ids).not.toContain(id);
    expect(t.s.jobs.get(id, 'ai')?.status).toBe('skipped');
    const rec = await getRecord(t.app, id);
    expect(rec.ai).toBeNull();
    expect(rec.processing).toBe('off');
  });

  it('сделали приватной после обработки: пересказ, фрагмент пересказа и AI в индексе удалены', async () => {
    t = makeStack();
    const id = await createNote(t.app, `Обычный текст ${LONG_NOTE}`);
    t.transport.responder = (req) => okResponse(req, { summary: 'Пересказ со словом шпинат.', tags: ['шпинат'] });
    t.clock.advance(61_000);
    await t.s.drain();
    expect(t.db.prepare("SELECT count(*) FROM chunks WHERE record_id = ? AND part = 'summary'").pluck().get(id)).toBe(1);
    const before = (await getRecord(t.app, id)).ai;
    expect(before?.summary).toContain('шпинат');

    await send(t.app, 'PATCH', `/api/notes/${id}`, { private: true });
    expect(t.db.prepare('SELECT count(*) FROM record_ai WHERE record_id = ?').pluck().get(id)).toBe(0);
    expect(t.db.prepare("SELECT count(*) FROM chunks WHERE record_id = ? AND part = 'summary'").pluck().get(id)).toBe(0);
    expect(t.db.prepare('SELECT count(*) FROM chunks c JOIN chunk_vecs v ON v.rowid = c.id WHERE c.record_id = ?').pluck().get(id)).toBeGreaterThan(0);
    const ids = ((await (await send(t.app, 'GET', '/api/search?q=шпинат&mode=fts')).json()) as { items: { id: string }[] }).items.map((i) => i.id);
    expect(ids).not.toContain(id);
    // Текст тот же: фрагменты текста не пересчитываются.
    const passagesBefore = t.backend.calls.passages;
    await t.s.drain();
    expect(t.backend.calls.passages).toBe(passagesBefore);
  });

  it('приватную сделали обычной: запрос ушёл', async () => {
    t = makeStack();
    const id = await createNote(t.app, `Была приватной. ${LONG_NOTE}`, true);
    t.clock.advance(61_000);
    await t.s.drain();
    expect(t.transport.requests).toHaveLength(0);
    await send(t.app, 'PATCH', `/api/notes/${id}`, { private: false });
    await t.s.drain();
    expect(t.transport.requests).toHaveLength(1);
    expect(t.transport.allBodies()).toContain('Была приватной');
    expect((await getRecord(t.app, id)).processing).toBe('done');
  });

  it('прямой вызов шлюза с приватной записью: исключение, транспорт не вызван', async () => {
    t = makeStack();
    const priv = await createNote(t.app, 'приватная', true);
    const open = await saveBookmark(t.app);
    let called = 0;
    const gateway = new AiGateway(t.db, () => t.config.ai.processing, async () => {
      called++;
      return { content: '{}', finishReason: 'stop', model: null };
    });
    const req = { messages: [{ role: 'user' as const, content: 'x' }], maxTokens: 10, json: true, timeoutMs: 1000 };
    await expect(gateway.chat({ ...req, recordIds: [open, priv] })).rejects.toBeInstanceOf(PrivateRecordError);
    await expect(gateway.chat({ ...req, recordIds: ['нет-такой-записи'] })).rejects.toBeInstanceOf(PrivateRecordError);
    await expect(gateway.chat({ ...req, recordIds: [] })).rejects.toThrow();
    expect(called).toBe(0);
    await gateway.chat({ ...req, recordIds: [open] });
    expect(called).toBe(1);
  });

  it('«Запомнить выделенное»: обработка сразу (короткое — skipped, без запроса), эмбеддинги — сразу', async () => {
    t = makeStack();
    const res = await t.app.request(`${HOST}/api/capture/selection`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [TOKEN_HEADER]: TOKEN },
      body: JSON.stringify({ captureId: crypto.randomUUID(), capturedAt: '2026-11-20T10:00:00.000Z', url: 'https://example.com/s', tabTitle: 'Вкладка', text: 'Короткое выделение', textTruncated: false }),
    });
    expect(res.status).toBe(200);
    expect(t.transport.requests).toHaveLength(0);
    await t.s.drain();
    expect(t.transport.requests).toHaveLength(0);
    expect(t.db.prepare("SELECT status FROM jobs WHERE kind = 'embed'").pluck().all()).toEqual(['done']);
  });

  it('структура: ai/transport.ts импортируется только из ai/gateway.ts', () => {
    const src = fileURLToPath(new URL('../src/', import.meta.url));
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(ts|tsx|mts|js|mjs)$/.test(e.name)) files.push(p);
      }
    };
    walk(src);
    const importers = files.filter((f) => /from\s+['"][^'"]*\/transport(\.ts|\.js)?['"]|import\(\s*['"][^'"]*\/transport/.test(fs.readFileSync(f, 'utf8')));
    expect(importers.map((f) => path.relative(src, f))).toEqual([path.join('ai', 'gateway.ts')]);
  });
});
