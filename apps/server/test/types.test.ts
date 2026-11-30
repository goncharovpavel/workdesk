import crypto from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { TOKEN_HEADER } from '@workdesk/shared';
import { AiProcessor } from '../src/ai/process';
import { HOST, TOKEN } from './helpers';
import { createNote, getRecord, json, makeStack, okResponse, saveBookmark, send, type Stack } from './stack';

let t: Stack;
afterEach(async () => t?.close());

const putType = (id: string, type: unknown) => send(t.app, 'PUT', `/api/records/${id}/type`, { type });
const getRule = (domain: string) => t.s.rules.get(domain);
const waitFor = async <T>(probe: () => T | null, ms = 5000): Promise<T | null> => {
  const end = Date.now() + ms;
  for (;;) {
    const v = probe();
    if (v !== null) return v;
    if (Date.now() > end) return null;
    await new Promise((r) => setTimeout(r, 20));
  }
};

describe('ручная смена типа', () => {
  it('manual, задача ai поставлена, новый запрос знает тип и не спрашивает его; content_rev не растёт', async () => {
    t = makeStack();
    const id = await saveBookmark(t.app, { url: 'https://shop.example.com/item' });
    await t.s.drain();
    const before = await getRecord(t.app, id);
    expect(before).toMatchObject({ type: 'article', typeSource: 'ai' });
    const rev = t.s.repo.get(id)!.content_rev;
    const requests = t.transport.requests.length;

    const res = await putType(id, 'service');
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      id,
      type: 'service',
      typeSource: 'manual',
      processing: 'pending',
      suggestion: { kind: 'create', domain: 'shop.example.com', type: 'service' },
    });
    expect(t.s.repo.get(id)!.content_rev).toBe(rev);
    expect(t.s.jobs.get(id, 'ai')).toMatchObject({ status: 'pending' });

    await t.s.drain();
    const done = await getRecord(t.app, id);
    expect(done).toMatchObject({ type: 'service', typeSource: 'manual', processing: 'done' });
    expect(done.ai?.fields.what).toBe('Делает полезное');
    const fresh = t.transport.requests.slice(requests);
    expect(fresh.length).toBeGreaterThan(0);
    const system = fresh.map((r) => String((r.body.messages as { role: string; content: string }[]).find((m) => m.role === 'system')?.content ?? '')).join('\n');
    const user = fresh.map((r) => String((r.body.messages as { role: string; content: string }[]).find((m) => m.role === 'user')?.content ?? '')).join('\n');
    expect(system).toContain('Тип записи уже известен: service (сервис). Поле "type" не нужно.');
    expect(system).not.toContain('"type" — одно из');
    expect(user).toContain('shop.example.com');
  });

  it('тот же тип — только manual, без новой задачи и без content_rev', async () => {
    t = makeStack();
    const id = await saveBookmark(t.app);
    await t.s.drain();
    const rev = t.s.repo.get(id)!.content_rev;
    expect((await putType(id, 'article')).status).toBe(200);
    const rec = await getRecord(t.app, id);
    expect(rec).toMatchObject({ type: 'article', typeSource: 'manual', processing: 'done' });
    expect(t.s.jobs.get(id, 'ai')).toMatchObject({ status: 'done' });
    expect(t.s.repo.get(id)!.content_rev).toBe(rev);
  });

  it('заметка — 400 note_type, нет записи — 404, мусор — bad_payload', async () => {
    t = makeStack();
    const note = await createNote(t.app, 'Заметка про типы');
    expect((await putType(note, 'service')).status).toBe(400);
    expect(await json<{ error: string }>(putType(note, 'service'))).toEqual({ error: 'note_type' });
    expect((await putType('nonexistent1', 'service')).status).toBe(404);
    const id = await saveBookmark(t.app);
    const bad = await putType(id, 'note');
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: 'bad_payload', field: 'type' });
    expect((await putType(id, 'garbage')).status).toBe(400);
    expect((await send(t.app, 'PUT', `/api/records/${id}/type`, {})).status).toBe(400);
  });

  it('тело больше 4 КБ — 413 у типа, правил, отказа и apply', async () => {
    t = makeStack();
    const id = await saveBookmark(t.app);
    const res = await send(t.app, 'PUT', `/api/records/${id}/type`, { type: 'service', padding: 'x'.repeat(5000) });
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'body_too_large' });

    const big = 'x'.repeat(5000);
    const added = await send(t.app, 'POST', '/api/rules', { domain: 'created.example', type: 'tool', padding: big });
    expect(added.status).toBe(413);
    expect(await added.json()).toEqual({ error: 'body_too_large' });
    expect(t.s.rules.get('created.example')).toBeNull();

    const dismissed = await send(t.app, 'POST', '/api/rules/dismissed', { domain: 'created.example', padding: big });
    expect(dismissed.status).toBe(413);
    expect(await dismissed.json()).toEqual({ error: 'body_too_large' });
    expect(t.s.rules.listDismissed()).toEqual([]);

    expect((await send(t.app, 'POST', '/api/rules', { domain: 'big.example', type: 'tool' })).status).toBe(200);
    const applied = await send(t.app, 'POST', '/api/rules/big.example/apply', { padding: big });
    expect(applied.status).toBe(413);
    expect(await applied.json()).toEqual({ error: 'body_too_large' });
    expect(t.s.rules.get('big.example')).toMatchObject({ type: 'tool' });
  });

  it('устаревший результат AI не записывается: старый запуск завершился после смены типа', async () => {
    t = makeStack();
    const id = await saveBookmark(t.app, { url: 'https://old.example.com/page' });
    await t.s.drain();
    const oldAi = (await getRecord(t.app, id)).ai!;

    t.s.jobs.enqueue(id, 'ai');
    const job = t.s.jobs.claim('ai');
    expect(job).not.toBeNull();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    t.transport.responder = async (req) => {
      await gate;
      return okResponse(req, {
        type: 'discussion',
        summary: 'Поздний пересказ уже про обсуждение.',
        tags: ['поздний'],
        about: 'Поздний тред',
        keyPoints: ['поздняя мысль'],
      });
    };
    const before = t.transport.requests.length;
    const processor = new AiProcessor(t.db, t.s.repo, t.s.jobs, t.s.gateway);
    const run = processor.run(job!);
    expect(await waitFor(() => (t.transport.requests.length > before ? true : null))).toBe(true);

    expect((await putType(id, 'service')).status).toBe(200);
    release();
    expect(await run).toBe('stale');
    expect(t.s.jobs.get(id, 'ai')).toMatchObject({ status: 'pending' });
    const rec = await getRecord(t.app, id);
    expect(rec).toMatchObject({ type: 'service', typeSource: 'manual' });
    // Поздний ответ с другим типом, пересказом и полями не попал ни в record_ai, ни в тип.
    expect(rec.ai).toEqual(oldAi);
    expect(rec.ai?.summary).not.toBe('Поздний пересказ уже про обсуждение.');

    await t.s.aiRunner.drain();
    expect((await getRecord(t.app, id)).processing).toBe('done');
    expect(t.s.repo.get(id)).toMatchObject({ type: 'service', type_source: 'manual' });
  });

  it('ответ со старым вопросом о типе не пишется после apply правила того же типа', async () => {
    t = makeStack();
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    t.transport.responder = async (req) => {
      calls += 1;
      if (calls === 1) {
        return okResponse(req, {
          type: 'service',
          summary: 'Первый пересказ про сервис.',
          tags: ['первый'],
          what: 'Первое действие',
          useFor: 'Первое применение',
          pricing: 'free',
        });
      }
      if (calls === 2) {
        await gate;
        return okResponse(req, {
          type: 'discussion',
          summary: 'Поздний пересказ про обсуждение.',
          tags: ['поздний'],
          about: 'Поздний тред',
          keyPoints: ['поздняя мысль'],
        });
      }
      return okResponse(req, {
        type: 'service',
        summary: 'Второй пересказ про сервис.',
        tags: ['второй'],
        what: 'Второе действие',
        useFor: 'Второе применение',
        pricing: 'paid',
      });
    };
    const id = await saveBookmark(t.app, { url: 'https://same.example/page' });
    await t.s.drain();
    const before = await getRecord(t.app, id);
    expect(before).toMatchObject({ type: 'service', typeSource: 'ai', processing: 'done' });
    const oldAi = before.ai!;
    expect(oldAi).toMatchObject({
      summary: 'Первый пересказ про сервис.',
      tags: ['первый'],
      fields: { what: 'Первое действие', useFor: 'Первое применение', pricing: 'free' },
    });

    // Новый запуск начат, когда тип ещё спрашивают.
    t.s.jobs.enqueue(id, 'ai');
    const job = t.s.jobs.claim('ai');
    expect(job).not.toBeNull();
    const requests = t.transport.requests.length;
    const processor = new AiProcessor(t.db, t.s.repo, t.s.jobs, t.s.gateway);
    const run = processor.run(job!);
    expect(await waitFor(() => (t.transport.requests.length > requests ? true : null))).toBe(true);

    // Apply правила того же типа не перезапускает задачу: источник становится rule, тип прежний.
    expect((await send(t.app, 'POST', '/api/rules', { domain: 'same.example', type: 'service' })).status).toBe(200);
    const applied = await send(t.app, 'POST', '/api/rules/same.example/apply', {});
    expect(await applied.json()).toEqual({ updated: 0 });
    expect(t.s.repo.get(id)).toMatchObject({ type: 'service', type_source: 'rule' });

    release();
    expect(await run).toBe('stale');
    expect(t.s.jobs.get(id, 'ai')).toMatchObject({ status: 'pending' });
    const after = await getRecord(t.app, id);
    expect(after).toMatchObject({ type: 'service', typeSource: 'rule', processing: 'pending' });
    expect(after.ai).toEqual(oldAi);

    // Следующий запуск уже знает тип правила и пишет поля сервиса.
    await t.s.aiRunner.drain();
    const done = await getRecord(t.app, id);
    expect(done).toMatchObject({ type: 'service', typeSource: 'rule', processing: 'done' });
    expect(done.ai).toMatchObject({
      summary: 'Второй пересказ про сервис.',
      tags: ['второй'],
      fields: { what: 'Второе действие', useFor: 'Второе применение', pricing: 'paid' },
    });
  });

  it('ручной тип главнее правила и повторной AI-обработки при обновлении закладки', async () => {
    t = makeStack();
    const id = await saveBookmark(t.app, { url: 'https://site1.example/page' });
    await t.s.drain();
    expect((await putType(id, 'service')).status).toBe(200);
    t.s.rules.set('site1.example', 'discussion');
    const res = await t.app.request(`${HOST}/api/capture/replace`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [TOKEN_HEADER]: TOKEN },
      body: JSON.stringify({
        captureId: crypto.randomUUID(),
        capturedAt: '2026-11-20T10:00:00.000Z',
        url: 'https://site1.example/page',
        tabTitle: 'Обновлённая вкладка',
        card: { title: 'Новый заголовок', description: null, siteName: null, pageType: null, publishedAt: null, imageUrl: null },
        text: 'Обновлённый текст страницы. '.repeat(10),
        textSource: 'readability',
        extractor: null,
        textTruncated: false,
        discussion: null,
        thumb: null,
      }),
    });
    expect((await res.json()) as { status: string }).toMatchObject({ status: 'updated' });
    await t.s.drain();
    expect(await getRecord(t.app, id)).toMatchObject({ type: 'service', typeSource: 'manual' });
  });
});

describe('правила: добавление, перенос, affected, apply, удаление', () => {
  async function bookmark(url: string, text = 'Текст страницы для правил. '.repeat(5)): Promise<string> {
    return saveBookmark(t.app, { url, text });
  }

  it('URL нормализуется, неверный домен — 400, конфликт — 409 с текущим типом, move переносит', async () => {
    t = makeStack();
    const added = await send(t.app, 'POST', '/api/rules', { domain: 'https://www.Example.org/some/path?x=1', type: 'tool' });
    expect(added.status).toBe(200);
    expect(await added.json()).toMatchObject({ rule: { domain: 'example.org', type: 'tool' }, from: null, affected: 0 });
    expect(getRule('example.org')).toMatchObject({ domain: 'example.org', type: 'tool' });

    expect((await send(t.app, 'POST', '/api/rules', { domain: 'not a domain', type: 'tool' })).status).toBe(400);
    expect(await json(send(t.app, 'POST', '/api/rules', { domain: 'not a domain', type: 'tool' }))).toEqual({ error: 'bad_domain' });

    const conflict = await send(t.app, 'POST', '/api/rules', { domain: 'example.org', type: 'service' });
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toEqual({ error: 'rule_exists', domain: 'example.org', type: 'tool' });

    const moved = await send(t.app, 'POST', '/api/rules', { domain: 'example.org', type: 'service', move: true });
    expect(moved.status).toBe(200);
    expect(await moved.json()).toMatchObject({ rule: { domain: 'example.org', type: 'service' }, from: 'tool' });

    const same = await send(t.app, 'POST', '/api/rules', { domain: 'example.org', type: 'service', move: true });
    expect(same.status).toBe(200);
    expect(await same.json()).toMatchObject({ rule: { type: 'service' }, from: 'service' });
  });

  it('affected учитывает поддомены, но не записи под более точным правилом, ручные, заметки и тот же тип', async () => {
    t = makeStack();
    const a1 = await bookmark('https://a.example.com/1');
    const a2 = await bookmark('https://a.example.com/2');
    const b = await bookmark('https://b.sub.example.com/3');
    const c = await bookmark('https://example.com/4');
    const d = await bookmark('https://example.com/5');
    const selection = await t.app.request(`${HOST}/api/capture/selection`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [TOKEN_HEADER]: TOKEN },
      body: JSON.stringify({
        captureId: crypto.randomUUID(),
        capturedAt: '2026-11-20T09:30:00.000Z',
        url: 'https://a.example.com/1',
        tabTitle: 'Выделение',
        text: 'Заметка с того же хоста.',
        textTruncated: false,
      }),
    });
    expect(selection.status).toBe(200);
    await t.s.drain();
    t.db.prepare("UPDATE records SET type = 'discussion', type_source = 'ai' WHERE id = ?").run(d);
    expect((await putType(a2, 'discussion')).status).toBe(200);

    expect((await send(t.app, 'POST', '/api/rules', { domain: 'sub.example.com', type: 'tool' })).status).toBe(200);
    const added = await send(t.app, 'POST', '/api/rules', { domain: 'example.com', type: 'discussion' });
    expect(await added.json()).toMatchObject({ rule: { domain: 'example.com', type: 'discussion' }, from: null, affected: 2 });
    expect(getRule('example.com')).toMatchObject({ type: 'discussion' });

    // Apply той же транзакцией: a1 и c получают тип, d — только источник rule, ручная и заметка не тронуты.
    const applied = await send(t.app, 'POST', '/api/rules/example.com/apply', {});
    expect(await applied.json()).toEqual({ updated: 2 });
    expect(t.s.repo.get(a1)).toMatchObject({ type: 'discussion', type_source: 'rule' });
    expect(t.s.repo.get(c)).toMatchObject({ type: 'discussion', type_source: 'rule' });
    expect(t.s.repo.get(d)).toMatchObject({ type: 'discussion', type_source: 'rule' });
    expect(t.s.jobs.get(a1, 'ai')).toMatchObject({ status: 'pending' });
    expect(t.s.repo.get(a2)).toMatchObject({ type: 'discussion', type_source: 'manual' });
    expect(t.s.repo.get(b)).toMatchObject({ type: 'article', type_source: 'ai' });
    expect(t.db.prepare("SELECT type_source FROM records WHERE kind = 'note' AND host = 'a.example.com'").get()).toMatchObject({ type_source: 'note' });
    expect(await json(send(t.app, 'POST', '/api/rules/example.com/apply', {}))).toEqual({ updated: 0 });

    // Удаление правила не меняет тип сохранённых записей.
    const before = t.s.repo.get(a1)!.type;
    expect((await send(t.app, 'DELETE', '/api/rules/example.com')).status).toBe(200);
    expect(t.s.repo.get(a1)!.type).toBe(before);
    expect((await send(t.app, 'DELETE', '/api/rules/example.com')).status).toBe(404);
    expect((await send(t.app, 'POST', '/api/rules/example.com/apply', {})).status).toBe(404);
  });
});

describe('отказы от предложения', () => {
  it('добавить, список, предложение исчезает для домена и поддомена, отмена, повторная отмена — 404', async () => {
    t = makeStack();
    const one = await saveBookmark(t.app, { url: 'https://medium.com/a', text: 'Первая страница. '.repeat(5) });
    const sub = await saveBookmark(t.app, { url: 'https://blog.medium.com/b', text: 'Вторая страница. '.repeat(5) });
    await t.s.drain();
    const before1 = (await json<{ suggestion: unknown }>(putType(one, 'discussion'))).suggestion;
    expect(before1).toMatchObject({ kind: 'move', domain: 'medium.com', from: 'article', type: 'discussion' });

    const dismissed = await send(t.app, 'POST', '/api/rules/dismissed', { domain: 'https://medium.com/x' });
    expect(dismissed.status).toBe(200);
    expect(await dismissed.json()).toEqual({ domain: 'medium.com' });
    expect((await json<{ dismissed: { domain: string }[] }>(send(t.app, 'GET', '/api/rules'))).dismissed.map((d) => d.domain)).toContain('medium.com');
    expect((await json<{ suggestion: unknown }>(putType(one, 'service'))).suggestion).toBeNull();
    expect((await json<{ suggestion: unknown }>(putType(sub, 'service'))).suggestion).toBeNull();

    expect((await send(t.app, 'DELETE', '/api/rules/dismissed/medium.com')).status).toBe(200);
    expect((await send(t.app, 'DELETE', '/api/rules/dismissed/medium.com')).status).toBe(404);
    expect((await json<{ suggestion: unknown }>(putType(one, 'discussion'))).suggestion).toMatchObject({ kind: 'move', domain: 'medium.com' });
  });
});
