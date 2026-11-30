import { afterEach, describe, expect, it } from 'vitest';
import type { FeedResponse, SearchResponse } from '@workdesk/shared';
import { searchRecords } from '../src/search/hybrid';
import { createNote, json, makeStack, saveBookmark, send, type Stack } from './stack';

let t: Stack;
afterEach(async () => t?.close());

const TEXT = 'Светодиодная подсветка для сканирования фотоплёнки. '.repeat(20);

describe('фильтр по типу', () => {
  it('работает до LIMIT в ленте, полнотекстовом и векторном поиске', async () => {
    t = makeStack();
    const tool = await saveBookmark(t.app, { url: 'https://tool.example/item', text: TEXT });
    const articles: string[] = [];
    for (let i = 0; i < 30; i++) articles.push(await saveBookmark(t.app, { url: `https://article${i}.example/page`, text: TEXT }));
    await t.s.drain();
    t.db.prepare("UPDATE records SET type = 'tool', type_source = 'manual' WHERE id = ?").run(tool);

    // Инструмент — самый старый: без фильтра он не попадает в первые 5.
    const all = await json<FeedResponse>(send(t.app, 'GET', '/api/records?limit=5'));
    expect(all.items.map((i) => i.id)).not.toContain(tool);

    const feed = await json<FeedResponse>(send(t.app, 'GET', '/api/records?filter=tool&limit=5'));
    expect(feed.items.map((i) => i.id)).toEqual([tool]);

    const q = 'светодиодная подсветка';
    const hybrid = await json<SearchResponse>(send(t.app, 'GET', `/api/search?q=${encodeURIComponent(q)}&filter=tool&limit=5`));
    expect(hybrid.items.map((i) => i.id)).toContain(tool);
    expect(hybrid.items.every((i) => i.id === tool)).toBe(true);

    const fts = await json<SearchResponse>(send(t.app, 'GET', `/api/search?q=${encodeURIComponent(q)}&filter=tool&limit=5&mode=fts`));
    expect(fts.items.map((i) => i.id)).toEqual([tool]);

    const vector = await searchRecords({ repo: t.s.repo, embed: t.s.embed }, q, { limit: 5, filter: 'tool', mode: 'vector' });
    expect(vector.items.map((i) => i.id)).toEqual([tool]);

    const articleFeed = await json<FeedResponse>(send(t.app, 'GET', '/api/records?filter=article&limit=5'));
    expect(articleFeed.items).toHaveLength(5);
    expect(articleFeed.items.every((i) => i.type === 'article')).toBe(true);
  });

  it('other включает закладки без типа и не включает заметки', async () => {
    t = makeStack();
    const typed = await saveBookmark(t.app, { url: 'https://typed.example/a', text: TEXT });
    await t.s.drain();
    const untyped = await saveBookmark(t.app, { url: 'https://untyped.example/b', text: TEXT });
    const other = await saveBookmark(t.app, { url: 'https://other.example/c', text: TEXT });
    t.db.prepare("UPDATE records SET type = 'other', type_source = 'ai' WHERE id = ?").run(other);
    const note = await createNote(t.app, 'Заметка без типа. '.repeat(10));

    const feed = await json<FeedResponse>(send(t.app, 'GET', '/api/records?filter=other&limit=100'));
    const ids = feed.items.map((i) => i.id);
    expect(ids).toContain(untyped);
    expect(ids).toContain(other);
    expect(ids).not.toContain(typed);
    expect(ids).not.toContain(note);
    expect(feed.items.every((i) => i.kind === 'bookmark')).toBe(true);
  });

  it('неизвестный фильтр — 400 в ленте и поиске', async () => {
    t = makeStack();
    expect((await send(t.app, 'GET', '/api/records?filter=bad')).status).toBe(400);
    expect((await send(t.app, 'GET', '/api/search?q=x&filter=bad')).status).toBe(400);
    expect((await send(t.app, 'GET', '/api/records?filter=later')).status).toBe(400);
  });
});
