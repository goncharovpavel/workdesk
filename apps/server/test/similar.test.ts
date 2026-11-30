import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SimilarResponse } from '@workdesk/shared';
import { vecBlob } from '../src/embed/vec';
import { SIMILAR_MAX_DISTANCE } from '../src/similar/similar';
import { json, makeStack, saveBookmark, send, type Stack } from './stack';

let t: Stack;
afterEach(async () => t?.close());

const DIM = 64;

function unit(x: number, y: number): Float32Array {
  const v = new Float32Array(DIM);
  v[0] = x;
  v[1] = y;
  let norm = 0;
  for (let i = 0; i < DIM; i++) norm += v[i]! * v[i]!;
  norm = Math.sqrt(norm);
  for (let i = 0; i < DIM; i++) v[i]! /= norm;
  return v;
}

function setVector(id: string, v: Float32Array, text: string, rev = 1): void {
  const info = t.db.prepare('INSERT INTO chunks (record_id, part, ord, text, rev) VALUES (?, ?, ?, ?, ?)').run(id, 'text', 0, text, rev);
  t.db.prepare('INSERT INTO chunk_vecs (rowid, embedding) VALUES (?, ?)').run(BigInt(info.lastInsertRowid), vecBlob(v));
}

function setWhy(id: string, v: Float32Array, text: string): void {
  const info = t.db.prepare("INSERT INTO chunks (record_id, part, ord, text, rev) VALUES (?, 'why', 0, ?, 1)").run(id, text);
  t.db.prepare('INSERT INTO chunk_vecs (rowid, embedding) VALUES (?, ?)').run(BigInt(info.lastInsertRowid), vecBlob(v));
}

async function bookmark(url: string, text: string): Promise<string> {
  return saveBookmark(t.app, { url, text });
}

const similar = (id: string) => json<SimilarResponse>(send(t.app, 'GET', `/api/records/${id}/similar`));

describe('похожие записи', () => {
  it('свои фрагменты не в списке, порядок по расстоянию, дальше порога — нет', async () => {
    t = makeStack();
    const source = await bookmark('https://source.example/a', 'Исходная страница про кеширование.');
    setVector(source, unit(1, 0), 'исходный фрагмент');
    const near = await bookmark('https://near.example/b', 'Близкая страница.');
    setVector(near, unit(0.8, 0.6), 'близкий фрагмент');
    const mid = await bookmark('https://mid.example/c', 'Средняя страница.');
    setVector(mid, unit(0.6, 0.8), 'средний фрагмент');
    const far = await bookmark('https://far.example/d', 'Далёкая страница.');
    setVector(far, unit(0, 1), 'далёкий фрагмент');

    const res = await similar(source);
    expect(res.state).toBe('ok');
    expect(res.items.map((i) => i.id)).toEqual([near, mid]);
    expect(res.items.some((i) => i.id === far)).toBe(false);
    expect(res.items.some((i) => i.id === source)).toBe(false);
    expect(1 - 0.8).toBeLessThan(SIMILAR_MAX_DISTANCE);
    expect(1).toBeGreaterThan(SIMILAR_MAX_DISTANCE);
  });

  it('не больше 5, ближние первыми', async () => {
    t = makeStack();
    const source = await bookmark('https://s.example/a', 'Источник.');
    setVector(source, unit(1, 0), 'источник');
    const ids: string[] = [];
    for (let i = 0; i < 7; i++) {
      const id = await bookmark(`https://c${i}.example/b`, `Кандидат ${i}.`);
      const angle = (i + 1) * 0.05;
      setVector(id, unit(Math.cos(angle), Math.sin(angle)), `кандидат ${i}`);
      ids.push(id);
    }
    const res = await similar(source);
    expect(res.items).toHaveLength(5);
    expect(res.items.map((i) => i.id)).toEqual(ids.slice(0, 5));
  });

  it('копии с одинаковым текстом — одна самая новая; копия самой записи не показывается', async () => {
    t = makeStack();
    const sourceText = 'Одна и та же страница про кеш.';
    const source = await bookmark('https://s.example/a', sourceText);
    setVector(source, unit(1, 0), 'источник');
    const copyOld = await bookmark('https://copy.example/old', 'Текст копии, одинаковый.');
    setVector(copyOld, unit(0.95, 0.31), 'старая копия');
    const copyNew = await bookmark('https://copy.example/new', 'Текст копии,   одинаковый.');
    setVector(copyNew, unit(0.9, 0.44), 'новая копия');
    const sameText = await bookmark('https://same.example/x', sourceText);
    setVector(sameText, unit(0.99, 0.14), 'та же страница');

    const res = await similar(source);
    expect(res.state).toBe('ok');
    expect(res.items.map((i) => i.id)).toEqual([copyNew]);
    expect(res.items.some((i) => i.id === copyOld)).toBe(false);
    expect(res.items.some((i) => i.id === sameText)).toBe(false);
  });

  it('читает тексты только у кандидатов, которые могут попасть в ответ', async () => {
    t = makeStack();
    const source = await bookmark('https://many.example/source', 'Источник для сорока кандидатов.');
    setVector(source, unit(1, 0), 'источник');
    const ids: string[] = [];
    for (let i = 0; i < 40; i++) {
      const id = await bookmark(`https://many${i}.example/b`, `Уникальный текст кандидата ${i}.`);
      const angle = (i + 1) * 0.005;
      setVector(id, unit(Math.cos(angle), Math.sin(angle)), `фрагмент ${i}`);
      ids.push(id);
    }
    const textSpy = vi.spyOn(t.s.repo, 'text');
    const res = await similar(source);
    expect(res.state).toBe('ok');
    expect(res.items.map((i) => i.id)).toEqual(ids.slice(0, 5));
    expect(textSpy.mock.calls.length).toBeLessThanOrEqual(10);
    textSpy.mockRestore();
  });

  it('нет свежих фрагментов — pending; без эмбеддингов — unavailable', async () => {
    t = makeStack();
    const id = await bookmark('https://s.example/a', 'Текст.');
    expect(await similar(id)).toEqual({ state: 'pending', items: [] });
    setVector(id, unit(1, 0), 'устаревший', 1);
    t.db.prepare('UPDATE records SET content_rev = 2 WHERE id = ?').run(id);
    expect(await similar(id)).toEqual({ state: 'pending', items: [] });
    await t.close();
    t = makeStack({ noEmbed: true });
    const id2 = await bookmark('https://s.example/b', 'Текст.');
    expect(await similar(id2)).toEqual({ state: 'unavailable', items: [] });
  });

  it('часть «Зачем» не участвует в векторе записи', async () => {
    t = makeStack();
    const source = await bookmark('https://why.example/source', 'Источник.');
    setVector(source, unit(1, 0), 'источник');
    setWhy(source, unit(0, 1), 'похоже на кандидата');
    const candidate = await bookmark('https://why.example/candidate', 'Кандидат.');
    setVector(candidate, unit(0, 1), 'кандидат');
    setWhy(candidate, unit(1, 0), 'похоже на источник');
    // Если бы «Зачем» входило в вектор, обе записи стали бы ближе порога.
    expect(await similar(source)).toEqual({ state: 'ok', items: [] });
  });

  it('нет записи — 404', async () => {
    t = makeStack();
    expect((await send(t.app, 'GET', '/api/records/nonexistent1/similar')).status).toBe(404);
  });
});
