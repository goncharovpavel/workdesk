import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { TOKEN_HEADER } from '@workdesk/shared';
import type { Config } from '../src/config';
import { openDb } from '../src/db';
import { QueuedEmbedService, createEmbedService, modelPrecheck } from '../src/embed/service';
import { ensureVecTable } from '../src/embed/vec';
import { JobQueue } from '../src/jobs/queue';
import { createServices } from '../src/services';
import { HOST, TOKEN, payload } from './helpers';
import { FakeBackend, LONG_NOTE, createNote, makeStack, okResponse, saveBookmark, send, type Stack } from './stack';

let t: Stack;
afterEach(async () => t?.close());

const parts = (s: Stack, id: string) =>
  s.db.prepare('SELECT part, count(*) AS n, min(rev) AS rev FROM chunks WHERE record_id = ? GROUP BY part ORDER BY part').all(id) as { part: string; n: number; rev: number }[];
const vecCount = (s: Stack) => s.db.prepare('SELECT count(*) FROM chunk_vecs').pluck().get() as number;

describe('эмбеддинги записи', () => {
  it('части card, text и summary; у заметки нет card; у «только карточки» нет text', async () => {
    t = makeStack();
    const long = 'Слово '.repeat(200);
    const id = await saveBookmark(t.app, { text: long });
    const cardOnly = await saveBookmark(t.app, { url: 'https://example.com/card', text: '' });
    const note = await createNote(t.app, LONG_NOTE);
    t.clock.advance(61_000);
    await t.s.drain();
    expect(parts(t, id)).toEqual([
      { part: 'card', n: 1, rev: 1 },
      { part: 'summary', n: 1, rev: 1 },
      { part: 'text', n: 5, rev: 1 },
    ]);
    expect(parts(t, cardOnly).map((p) => p.part)).toEqual(['card', 'summary']);
    expect(parts(t, note).map((p) => p.part)).toEqual(['summary', 'text']);
    expect(t.db.prepare("SELECT text FROM chunks WHERE record_id = ? AND part = 'card'").pluck().get(id)).toBe('Заголовок\nОписание страницы');
    // У каждого фрагмента — вектор.
    expect(vecCount(t)).toBe(t.db.prepare('SELECT count(*) FROM chunks').pluck().get());
  });

  it('пересчитывается только устаревшее', async () => {
    t = makeStack();
    const p = payload({ thumb: null, url: 'https://example.com/r' });
    const id = await saveBookmark(t.app, p);
    await t.s.embedRunner.drain();
    const afterFirst = t.backend.calls.passageTexts;
    expect(afterFirst).toBe(2); // card + 1 фрагмент текста
    // AI записал пересказ → embed досчитывает только summary.
    await t.s.aiRunner.drain();
    await t.s.embedRunner.drain();
    expect(t.backend.calls.passageTexts - afterFirst).toBe(1);
    const summaryId = t.db.prepare("SELECT id FROM chunks WHERE record_id = ? AND part = 'summary'").pluck().get(id);
    // Повторная задача без изменений ничего не считает.
    t.s.jobs.enqueue(id, 'embed');
    await t.s.embedRunner.drain();
    expect(t.backend.calls.passageTexts - afterFirst).toBe(1);
    // «Обновить закладку»: card и text — заново, summary (тот же пересказ) — нет, пока AI не ответит иначе.
    await t.app.request(`${HOST}/api/capture/replace`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [TOKEN_HEADER]: TOKEN },
      body: JSON.stringify({ ...p, captureId: crypto.randomUUID(), text: 'Другой текст. '.repeat(20) }),
    });
    await t.s.embedRunner.drain();
    expect(t.backend.calls.passageTexts - afterFirst).toBe(3);
    expect(t.db.prepare("SELECT id FROM chunks WHERE record_id = ? AND part = 'summary'").pluck().get(id)).toBe(summaryId);
    expect(parts(t, id).find((x) => x.part === 'text')?.rev).toBe(2);
    // Новый пересказ → новый фрагмент summary.
    t.transport.responder = (req) => okResponse(req, { summary: 'Совсем другой пересказ страницы.' });
    await t.s.drain();
    expect(t.db.prepare("SELECT text FROM chunks WHERE record_id = ? AND part = 'summary'").pluck().get(id)).toBe('Совсем другой пересказ страницы.');
    expect(vecCount(t)).toBe(t.db.prepare('SELECT count(*) FROM chunks').pluck().get());
  });

  it('часть why: текст ровно «Зачем», пересчитывается при смене и удаляется при пустом', async () => {
    t = makeStack();
    const id = await saveBookmark(t.app);
    await t.s.embedRunner.drain();
    expect(parts(t, id).map((p) => p.part)).not.toContain('why');
    const rev = t.s.repo.get(id)!.content_rev;
    t.s.repo.setMeta(id, { why: 'статика для сайтов' }, new Date(t.clock.now).toISOString());
    expect(t.s.repo.get(id)!.content_rev).toBe(rev);
    expect(t.s.jobs.get(id, 'embed')?.status).toBe('pending');
    await t.s.embedRunner.drain();
    expect(t.db.prepare("SELECT text, rev FROM chunks WHERE record_id = ? AND part = 'why'").get(id)).toEqual({ text: 'статика для сайтов', rev });
    expect(vecCount(t)).toBe(t.db.prepare('SELECT count(*) FROM chunks').pluck().get());
    t.s.repo.setMeta(id, { why: 'видео с отпуска' }, new Date(t.clock.now).toISOString());
    // Старый вектор «Зачем» убран сразу, ещё до пересчёта: старая причина запись не находит.
    expect(t.db.prepare("SELECT count(*) FROM chunks WHERE record_id = ? AND part = 'why'").pluck().get(id)).toBe(0);
    expect(vecCount(t)).toBe(t.db.prepare('SELECT count(*) FROM chunks').pluck().get());
    await t.s.embedRunner.drain();
    expect(t.db.prepare("SELECT text FROM chunks WHERE record_id = ? AND part = 'why'").pluck().get(id)).toBe('видео с отпуска');
    t.s.repo.setMeta(id, { why: null }, new Date(t.clock.now).toISOString());
    await t.s.embedRunner.drain();
    expect(t.db.prepare("SELECT count(*) FROM chunks WHERE record_id = ? AND part = 'why'").pluck().get(id)).toBe(0);
    // У заметки части why нет, даже если поле почему-то заполнено.
    const note = await createNote(t.app, LONG_NOTE);
    t.db.prepare('UPDATE records SET why = ? WHERE id = ?').run('чужое зачем', note);
    t.s.jobs.enqueue(note, 'embed');
    await t.s.embedRunner.drain();
    expect(t.db.prepare("SELECT count(*) FROM chunks WHERE record_id = ? AND part = 'why'").pluck().get(note)).toBe(0);
  });

  it('смена why без смены текста ставит embed, та же или readLater — нет', async () => {
    t = makeStack();
    const id = await saveBookmark(t.app);
    await t.s.embedRunner.drain();
    expect(t.s.jobs.get(id, 'embed')?.status).toBe('done');
    const now = new Date(t.clock.now).toISOString();
    t.s.repo.setMeta(id, { readLater: true }, now);
    expect(t.s.jobs.get(id, 'embed')?.status).toBe('done');
    t.s.repo.setMeta(id, { why: 'для доклада' }, now);
    expect(t.s.jobs.get(id, 'embed')?.status).toBe('pending');
    await t.s.embedRunner.drain();
    t.s.repo.setMeta(id, { why: 'для доклада', readLater: false }, now);
    expect(t.s.jobs.get(id, 'embed')?.status).toBe('done');
  });

  it('why сменился во время расчёта — устаревший вектор не записывается', async () => {
    t = makeStack();
    const id = await saveBookmark(t.app, { text: 'Слово '.repeat(400) });
    t.s.repo.setMeta(id, { why: 'старое зачем' }, new Date(t.clock.now).toISOString());
    t.backend.batchDelayMs = 30;
    const first = t.s.embedRunner.tick();
    for (let i = 0; i < 200 && t.backend.calls.passages === 0; i++) await new Promise((r) => setTimeout(r, 5));
    expect(t.backend.calls.passages).toBeGreaterThan(0);
    t.s.repo.setMeta(id, { why: 'новое зачем' }, new Date(t.clock.now).toISOString());
    await first;
    expect(t.db.prepare("SELECT count(*) FROM chunks WHERE record_id = ? AND part = 'why' AND text = 'старое зачем'").pluck().get(id)).toBe(0);
    await t.s.embedRunner.drain();
    expect(t.db.prepare("SELECT text FROM chunks WHERE record_id = ? AND part = 'why'").pluck().get(id)).toBe('новое зачем');
  });

  it('удаление записи убирает фрагменты и строки chunk_vecs', async () => {
    t = makeStack();
    const a = await saveBookmark(t.app, { url: 'https://example.com/a' });
    const b = await saveBookmark(t.app, { url: 'https://example.com/b' });
    await t.s.drain();
    const before = vecCount(t);
    const aChunks = t.db.prepare('SELECT count(*) FROM chunks WHERE record_id = ?').pluck().get(a) as number;
    expect(aChunks).toBeGreaterThan(0);
    expect((await send(t.app, 'DELETE', `/api/records/${a}`)).status).toBe(200);
    expect(t.db.prepare('SELECT count(*) FROM chunks WHERE record_id = ?').pluck().get(a)).toBe(0);
    expect(vecCount(t)).toBe(before - aChunks);
    expect(t.db.prepare('SELECT count(*) FROM chunks WHERE record_id = ?').pluck().get(b)).toBeGreaterThan(0);
    expect(t.db.prepare('SELECT count(*) FROM chunk_vecs v WHERE NOT EXISTS (SELECT 1 FROM chunks c WHERE c.id = v.rowid)').pluck().get()).toBe(0);
  });

  it('смена модели в app_meta → таблица пересоздаётся, фрагменты очищены, все записи получают embed', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'workdesk-s4-model-'));
    const db = openDb(path.join(tmp, 'w.db'));
    try {
      const jobs = new JobQueue(db);
      expect(ensureVecTable(db, jobs, 'model-a', 8)).toEqual({ created: true, reindexed: false });
      expect(ensureVecTable(db, jobs, 'model-a', 8)).toEqual({ created: false, reindexed: false });
      db.exec(`INSERT INTO records (id, kind, created_at, updated_at) VALUES ('r1xxxxxx', 'note', 'now', 'now');
        INSERT INTO chunks (record_id, part, ord, text, rev) VALUES ('r1xxxxxx', 'text', 0, 'x', 1);`);
      db.prepare('INSERT INTO chunk_vecs (rowid, embedding) VALUES (?, ?)').run(1n, Buffer.from(new Float32Array(8).fill(0.1).buffer));
      db.prepare("UPDATE jobs SET status = 'done'").run();
      expect(ensureVecTable(db, jobs, 'model-b', 16)).toEqual({ created: true, reindexed: true });
      expect(db.prepare('SELECT count(*) FROM chunks').pluck().get()).toBe(0);
      expect(db.prepare('SELECT count(*) FROM chunk_vecs').pluck().get()).toBe(0);
      expect(db.prepare("SELECT value FROM app_meta WHERE key = 'embed_dim'").pluck().get()).toBe('16');
      expect(jobs.get('r1xxxxxx', 'embed')?.status).toBe('pending');
      // Новая размерность принимается.
      db.prepare('INSERT INTO chunk_vecs (rowid, embedding) VALUES (?, ?)').run(5n, Buffer.from(new Float32Array(16).fill(0.1).buffer));
    } finally {
      db.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('модель недоступна: задачи embed ждут без траты попыток, причина видна в настройках, полнотекстовый поиск работает', async () => {
    const backend = new FakeBackend();
    backend.failLoad = 'нет файлов модели';
    t = makeStack({ backend });
    const id = await saveBookmark(t.app, { text: 'Уникальнословоднище в тексте. '.repeat(5) });
    await t.s.embedRunner.drain();
    expect(t.s.jobs.get(id, 'embed')).toMatchObject({ status: 'pending', attempts: 0 });
    const st = (await (await send(t.app, 'GET', '/api/processing')).json()) as { embeddings: { state: string; reason: string } };
    expect(st.embeddings.state).toBe('unavailable');
    expect(st.embeddings.reason).toMatch(/нет файлов модели/);
    const r = (await (await send(t.app, 'GET', '/api/search?q=Уникальнословоднище')).json()) as { mode: string; items: { id: string }[] };
    expect(r.mode).toBe('fts');
    expect(r.items.map((i) => i.id)).toEqual([id]);
  });

  it('modelPrecheck: не arm64 и нет файлов — понятная причина', () => {
    expect(modelPrecheck('gemma-q4', '/нет/такой/папки', 'x64')).toMatch(/arm64/);
    expect(modelPrecheck('gemma-q4', '/нет/такой/папки', 'arm64')).toMatch(/model files missing.*model_q4\.onnx/);
  });
});

describe('сервис эмбеддингов', () => {
  it('запрос поиска не ждёт всю индексацию: встаёт в начало очереди и ждёт не дольше одной пачки', async () => {
    const backend = new FakeBackend();
    backend.batchDelayMs = 20;
    const svc = new QueuedEmbedService({ model: 'fake', dim: 16, backend });
    const texts = Array.from({ length: 80 }, (_, i) => `фрагмент ${i}`);
    const indexing = svc.embedPassages(texts);
    await new Promise((r) => setTimeout(r, 5));
    const started = Date.now();
    await svc.embedQuery('запрос');
    const waited = Date.now() - started;
    // Запрос выполнен сразу после текущей пачки (из 10), а не после всех.
    expect(backend.log.indexOf('query')).toBe(1);
    expect(waited).toBeLessThan(150);
    expect((await indexing).length).toBe(80);
    expect(backend.log.filter((x) => x === 'passages:8')).toHaveLength(10);
    await svc.close();
  });

  it('выгрузка после простоя и повторная загрузка', async () => {
    const backend = new FakeBackend();
    let unloads = 0;
    backend.unload = async () => {
      unloads++;
    };
    const svc = new QueuedEmbedService({ model: 'fake', dim: 16, backend, idleUnloadMs: 20 });
    expect(svc.status().state).toBe('idle');
    await svc.embedQuery('a');
    expect(svc.status().state).toBe('loaded');
    await new Promise((r) => setTimeout(r, 60));
    expect(svc.status().state).toBe('idle');
    expect(unloads).toBe(1);
    await svc.embedQuery('b');
    expect(backend.calls.load).toBe(2);
    await svc.close();
  });

  it('warm(): повторные вызовы во время загрузки ставят одну задачу; загруженной — сбрасывает таймер выгрузки', async () => {
    const backend = new FakeBackend();
    let release!: () => void;
    backend.load = () => {
      backend.calls.load++;
      return new Promise<void>((resolve) => {
        release = resolve;
      });
    };
    // Запасы по времени крупные: тест идёт параллельно с другими пакетами.
    const svc = new QueuedEmbedService({ model: 'fake', dim: 16, backend, idleUnloadMs: 400 });
    svc.warm();
    svc.warm();
    svc.warm();
    expect(svc.status().state).toBe('loading');
    release();
    await new Promise((r) => setTimeout(r, 20));
    expect(svc.status().state).toBe('loaded');
    expect(backend.calls.load).toBe(1);
    // Загружена: warm только заново отсчитывает простой.
    await new Promise((r) => setTimeout(r, 300));
    svc.warm();
    await new Promise((r) => setTimeout(r, 250));
    expect(svc.status().state).toBe('loaded');
    for (let i = 0; i < 100 && svc.status().state !== 'idle'; i++) await new Promise((r) => setTimeout(r, 20));
    expect(svc.status().state).toBe('idle');
    await svc.close();
  });

  it('warm(): без модели ничего не запускает', async () => {
    const backend = new FakeBackend();
    const svc = new QueuedEmbedService({ model: 'fake', dim: 16, backend, precheck: () => 'нет файлов модели' });
    svc.warm();
    expect(svc.status().state).toBe('unavailable');
    expect(backend.calls.load).toBe(0);
    await svc.close();
  });

  it('POST /api/search/warm: loading после запуска, loaded после загрузки, unavailable без модели', async () => {
    t = makeStack();
    const first = (await (await send(t.app, 'POST', '/api/search/warm')).json()) as { state: string };
    expect(first.state).toBe('loading');
    for (let i = 0; i < 50 && t.embed.status().state !== 'loaded'; i++) await new Promise((r) => setTimeout(r, 10));
    const again = (await (await send(t.app, 'POST', '/api/search/warm')).json()) as { state: string };
    expect(again.state).toBe('loaded');
    const none = makeStack({ noEmbed: true });
    try {
      const unavailable = (await (await send(none.app, 'POST', '/api/search/warm')).json()) as { state: string };
      expect(unavailable.state).toBe('unavailable');
    } finally {
      await none.close();
    }
  });

  it('настоящий worker_threads (режим fake) стартует в тестах и считает', async () => {
    const svc = createEmbedService({ modelsDir: '/нет', model: 'gemma-q4', idleUnloadSec: 300 }, { fake: { dim: 32 } });
    try {
      const chunks = await svc.chunk('один два три '.repeat(300));
      expect(chunks.length).toBeGreaterThan(1);
      const [v] = await svc.embedPassages(['один два']);
      expect(v).toBeInstanceOf(Float32Array);
      expect(v!.length).toBe(32);
      const q = await svc.embedQuery('один');
      expect(q.length).toBe(32);
      expect(svc.status().state).toBe('loaded');
    } finally {
      await svc.close();
    }
  }, 30_000);

  it('сервер с настоящим worker (fake): записи индексируются через задачи embed', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'workdesk-s4-worker-'));
    const db = openDb(path.join(tmp, 'w.db'));
    const config: Config = { port: 1, dataDir: tmp, token: 'x', ai: { processing: { baseUrl: '', apiKey: '', model: 'm' }, answers: { baseUrl: '', apiKey: '', model: '' } } };
    const embed = createEmbedService({ modelsDir: '/нет', model: 'gemma-q4', idleUnloadSec: 300 }, { fake: { dim: 32 } });
    const s = createServices(db, config, { embed });
    try {
      const id = 'note-worker1';
      s.notes.insert({ id, text: 'заметка про worker', private: true, source: 'selection', createdAt: 'now', url: null, host: null, tabTitle: null, capturedAt: null, textTruncated: false });
      await s.drain();
      expect(s.jobs.get(id, 'embed')?.status).toBe('done');
      expect(db.prepare('SELECT count(*) FROM chunk_vecs').pluck().get()).toBe(1);
    } finally {
      await s.stop();
      db.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }, 30_000);
});
