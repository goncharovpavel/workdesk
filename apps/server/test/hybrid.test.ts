import { afterEach, describe, expect, it } from 'vitest';
import type { SearchResponse } from '@workdesk/shared';
import type { EmbedService } from '../src/embed/service';
import { meaningSnippet, rrf, RRF_K, searchRecords, SOFT_RANK_OFFSET, vectorHits, vectorWorthy } from '../src/search/hybrid';
import { FakeBackend, createNote, json, makeStack, saveBookmark, send, type Stack } from './stack';

/**
 * Подменный эмбеддер «по темам»: измерение на каждое ключевое слово, плюс общее слабое измерение.
 * Запрос «фрукт» близок к тексту, где есть «фрукт», и далёк от остального.
 */
const TOPICS = ['фрукт', 'космос', 'музыка', 'рыбалка', 'погода'];
function topicVector(text: string, dim: number): Float32Array {
  const v = new Float32Array(dim);
  const lower = text.toLowerCase();
  TOPICS.forEach((topic, i) => {
    v[i] = lower.split(topic).length - 1;
  });
  v[dim - 1] = 0.05;
  let n = 0;
  for (const x of v) n += x * x;
  n = Math.sqrt(n);
  return v.map((x) => x / n);
}

let t: Stack;
afterEach(async () => t?.close());

const stack = () => makeStack({ backend: new FakeBackend(8, topicVector) });
const search = (q: string, extra = '') => json<SearchResponse>(send(t.app, 'GET', `/api/search?q=${encodeURIComponent(q)}${extra}`));

describe('RRF', () => {
  it('сумма 1/(60 + место); при равенстве выше та, что выше в полнотекстовом', () => {
    const fused = rrf([1, 2, 3], [3, 4, 1]);
    expect(fused.map((f) => f.seq)).toEqual([1, 3, 2, 4]);
    expect(fused[0]!.score).toBeCloseTo(1 / 61 + 1 / 63);
    // 2 (только fts, место 2) и 4 (только векторный, место 2) — равные оценки: выше полнотекстовая.
    const tie = rrf([5, 2], [6, 4]);
    expect(tie.map((f) => f.seq)).toEqual([5, 6, 2, 4]);
  });

  it('запись только из добора ниже записи только из вектора на первом месте', () => {
    const fused = rrf([10], [20], RRF_K, new Set([10]));
    expect(fused.map((f) => f.seq)).toEqual([20, 10]);
    expect(fused[1]).toMatchObject({ ftsRank: null, softRank: 1, vecRank: null });
  });

  it('добор#1 + вектор#2 не выше вектора#1', () => {
    // 10 — добор и второе векторное место, 20 — только вектор, первое место.
    const fused = rrf([10], [20, 10], RRF_K, new Set([10]));
    expect(fused.map((f) => f.seq)).toEqual([20, 10]);
    expect(fused[1]!.score).toBeCloseTo(1 / (RRF_K + 1));
  });

  it('добор + вектор#3 выше вектора#2 без текста', () => {
    // 20 — только вектор#1, 30 — только вектор#2, 10 — добор и вектор#3.
    const fused = rrf([10], [20, 30, 10], RRF_K, new Set([10]));
    expect(fused.map((f) => f.seq)).toEqual([20, 10, 30]);
  });

  it('добор#1 + вектор#20 — сумма, ограниченная только первым векторным местом', () => {
    const vec = [...Array.from({ length: 19 }, (_, i) => 100 + i), 10];
    const fused = rrf([10], vec, RRF_K, new Set([10]));
    const hit = fused.find((f) => f.seq === 10)!;
    expect(hit.vecRank).toBe(20);
    expect(hit.score).toBeCloseTo(Math.min(1 / (RRF_K + SOFT_RANK_OFFSET + 1) + 1 / (RRF_K + 20), 1 / (RRF_K + 1)));
  });
});

describe('гибридный поиск', () => {
  it('найденное только по смыслу — пометка meaning и начало лучшего фрагмента без подсветки', async () => {
    // Синоним в подменном векторе: слова запроса «фрукт» в тексте нет, иначе мягкий полнотекстовый поиск
    // (этап 8) нашёл бы запись по слову и пометка была бы «both».
    t = makeStack({ backend: new FakeBackend(8, (text, dim) => topicVector(text.replace(/плод/gi, 'фрукт'), dim)) });
    const id = await saveBookmark(t.app, { text: 'Про спелый плод и его вкус. '.repeat(3), card: { title: 'Яблоки', description: null, siteName: null, pageType: null, publishedAt: null, imageUrl: null } });
    await saveBookmark(t.app, { url: 'https://example.com/b', text: 'Про космос и звёзды. '.repeat(3) });
    await t.s.drain();
    const r = await search('сладкий фрукт');
    expect(r.mode).toBe('hybrid');
    expect(r.items[0]!.id).toBe(id);
    expect(r.items[0]!.match).toBe('meaning');
    expect(r.items[0]!.snippet?.ranges).toEqual([]);
    expect(r.items[0]!.snippet?.text.length).toBeLessThanOrEqual(241);
    // Полнотекстовое совпадение — text или both.
    const both = await search('плод');
    expect(both.items[0]).toMatchObject({ id, match: 'both' });
    const fts = await search('плод', '&mode=fts');
    expect(fts.mode).toBe('fts');
    expect(fts.items[0]!.match).toBe('text');
  });

  it('найденное только частью «Зачем» — фрагмент не из «Зачем»', async () => {
    t = makeStack({ backend: new FakeBackend(8, (text, dim) => topicVector(text.replace(/плод/gi, 'фрукт'), dim)) });
    const id = await saveBookmark(t.app, {
      url: 'https://why.example/page',
      card: { title: 'Lumenframe', description: 'Описание без совпадений', siteName: null, pageType: null, publishedAt: null, imageUrl: null },
      text: 'English page about lights and film. '.repeat(3),
    });
    t.s.repo.setMeta(id, { why: 'плод' }, new Date(t.clock.now).toISOString());
    await t.s.embedRunner.drain();
    expect(t.db.prepare('SELECT part, text FROM chunks WHERE record_id = ? ORDER BY part').all(id)).toContainEqual({ part: 'why', text: 'плод' });
    const r = await search('сладкий фрукт');
    expect(r.items[0]).toMatchObject({ id, match: 'meaning' });
    expect(r.items[0]!.snippet).toEqual({ text: 'Описание без совпадений', ranges: [] });
    expect(r.items[0]!.snippet?.text).not.toBe('плод');
  });

  it('длинный тред с многими фрагментами — одна позиция', async () => {
    t = stack();
    const thread = await saveBookmark(t.app, { text: 'рыбалка на озере, клюёт хорошо. '.repeat(150) });
    const other = await saveBookmark(t.app, { url: 'https://example.com/o', text: 'Заметки про рыбалка и погода. '.repeat(3) });
    await t.s.drain();
    expect(t.db.prepare('SELECT count(*) FROM chunks WHERE record_id = ?').pluck().get(thread)).toBeGreaterThan(10);
    const r = await searchRecords({ repo: t.s.repo, embed: t.s.embed }, 'клёв на озере рыбалка', { mode: 'vector' });
    expect(r.items.map((i) => i.id)).toEqual([thread, other]);
  });

  it('порог расстояния: дальше порога — не результат', async () => {
    t = stack();
    const fruit = await saveBookmark(t.app, { text: 'фрукт фрукт фрукт'.padEnd(60, ' ') });
    await saveBookmark(t.app, { url: 'https://example.com/m', text: 'музыка и концерты' });
    await t.s.drain();
    const qv = topicVector('фрукт', 8);
    expect(vectorHits(t.s.repo, qv, 'all', { maxDistance: 2 }).length).toBeGreaterThanOrEqual(2);
    const near = vectorHits(t.s.repo, qv, 'all', { maxDistance: 0.3 });
    expect(near.map((h) => h.recordId)).toEqual([fruit]);
    const r = await search('рыбалка');
    expect(r.mode).toBe('hybrid');
    expect(r.items).toEqual([]);
  });

  it('фильтр до обрезки: заметка находится, даже если ближе 300 фрагментов закладок', async () => {
    t = stack();
    for (let i = 0; i < 5; i++) await saveBookmark(t.app, { url: `https://example.com/p${i}`, text: 'погода погода сегодня. '.repeat(1000) });
    const note = await createNote(t.app, 'Моя заметка: погода и немного музыка.', false);
    t.clock.advance(61_000);
    await t.s.drain();
    expect(t.db.prepare('SELECT count(*) FROM chunks').pluck().get()).toBeGreaterThan(300);
    const r = await searchRecords({ repo: t.s.repo, embed: t.s.embed }, 'погода', { mode: 'vector', filter: 'notes', limit: 5 });
    expect(r.items.map((i) => i.id)).toEqual([note]);
    const viaApi = await search('погода завтра', '&filter=notes');
    expect(viaApi.items.map((i) => i.id)).toEqual([note]);
  });

  it('модель недоступна или эмбеддинг запроса не пришёл за 3 с → mode fts', async () => {
    t = stack();
    const id = await saveBookmark(t.app, { text: 'фрукт и ещё раз фрукт' });
    await t.s.drain();
    const never: EmbedService = {
      ...t.s.embed!,
      model: 'x',
      dim: 8,
      status: () => ({ state: 'loaded', reason: null }),
      available: () => true,
      chunk: async () => [],
      embedPassages: async () => [],
      embedQuery: () => new Promise(() => undefined),
      close: async () => undefined,
    };
    const slow = await searchRecords({ repo: t.s.repo, embed: never, queryTimeoutMs: 30 }, 'фрукт');
    expect(slow.mode).toBe('fts');
    expect(slow.items.map((i) => i.id)).toEqual([id]);
    expect(slow.semantic).toBe('loading');
    const down = await searchRecords({ repo: t.s.repo, embed: { ...never, available: () => false } }, 'фрукт');
    expect(down.mode).toBe('fts');
    expect(down.semantic).toBe('unavailable');
    const none = await searchRecords({ repo: t.s.repo, embed: null }, 'фрукт');
    expect(none.mode).toBe('fts');
    expect(none.semantic).toBe('unavailable');
    // Короткий запрос и mode=fts — поля нет; у гибридного ответа — тоже.
    const short = await search('фр');
    expect(short.mode).toBe('fts');
    expect('semantic' in short).toBe(false);
    const fts = await search('фрукт', '&mode=fts');
    expect('semantic' in fts).toBe(false);
    const hybrid = await search('фрукт');
    expect(hybrid.mode).toBe('hybrid');
    expect('semantic' in hybrid).toBe(false);
  });

  it('запрос короче 3 букв — без векторов', async () => {
    t = stack();
    await saveBookmark(t.app, { text: 'фрукт' });
    await t.s.drain();
    const before = t.backend.calls.queries;
    const r = await search('фр');
    expect(r.mode).toBe('fts');
    expect(t.backend.calls.queries).toBe(before);
    expect(vectorWorthy('C+')).toBe(false);
    expect(vectorWorthy('  a b ')).toBe(false);
    expect(vectorWorthy('Go!')).toBe(false);
    expect(vectorWorthy('npm')).toBe(true);
  });

  it('фрагмент для meaning: начало ~240 символов по границе слова', () => {
    const text = 'слово '.repeat(100);
    const s = meaningSnippet(text);
    expect(s.text.endsWith('…')).toBe(true);
    expect(s.text.length).toBeLessThanOrEqual(241);
    expect(s.text).not.toMatch(/ сл…$/);
    expect(meaningSnippet('коротко\n\n  тут').text).toBe('коротко тут');
  });

  it('пересказ тоже участвует: оценка записи — лучший из фрагментов, включая summary', async () => {
    t = stack();
    t.transport.responder = () => ({ content: JSON.stringify({ type: 'article', title: 'T', summary: 'Пересказ про космос.', tags: ['a'] }), finishReason: 'stop', model: null });
    const id = await saveBookmark(t.app, { text: 'текст без тем вовсе', card: { title: null, description: null, siteName: null, pageType: null, publishedAt: null, imageUrl: null } });
    await t.s.drain();
    const hits = vectorHits(t.s.repo, topicVector('космос', 8), 'all', { maxDistance: 0.3 });
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ recordId: id, part: 'summary' });
  });
});

describe('порядок мягкого добора', () => {
  it('без векторов: строгая запись выше добора и в fts, и в hybrid; soft: false — только строгая', async () => {
    t = makeStack({ noEmbed: true });
    const strict = await saveBookmark(t.app, { text: 'Запись про янтарь и коралл вместе. '.repeat(5) });
    const soft = await saveBookmark(t.app, { url: 'https://example.com/soft-only', text: 'Здесь только янтарь. '.repeat(5) });
    const deps = { repo: t.s.repo, embed: null };
    const fts = await searchRecords(deps, 'янтарь коралл', { mode: 'fts' });
    expect(fts.items.map((item) => item.id)).toEqual([strict, soft]);
    expect(fts.items[1]!.match).toBe('text');
    const hybrid = await searchRecords(deps, 'янтарь коралл', { mode: 'hybrid' });
    expect(hybrid.items.map((item) => item.id)).toEqual([strict, soft]);
    const onlyStrict = await searchRecords(deps, 'янтарь коралл', { mode: 'hybrid', soft: false });
    expect(onlyStrict.items.map((item) => item.id)).toEqual([strict]);
  });
});
