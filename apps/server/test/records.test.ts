import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { JPEG_BASE64, makeApp, payload, postCapture, thumbFiles, ui, type TestApp } from './helpers';

let t: TestApp;
beforeEach(() => {
  t = makeApp();
});
afterEach(() => t.close());

type Item = { id: string; title: string; host: string; thumbUrl: string | null; cardOnly: boolean; textTruncated: boolean; discussion: unknown };

async function save(n: number, extra: Partial<ReturnType<typeof payload>> = {}): Promise<string> {
  const res = await postCapture(t.app, payload({ url: `https://site${n}.example/page`, ...extra }));
  return ((await res.json()) as { recordId: string }).recordId;
}

describe('лента', () => {
  it('новые сверху, курсор и «показать ещё»', async () => {
    const saved: string[] = [];
    for (let i = 0; i < 5; i++) saved.push(await save(i));
    const first = (await (await ui(t.app, '/api/records?limit=2')).json()) as { items: Item[]; nextCursor: string | null };
    expect(first.items.map((i) => i.id)).toEqual([saved[4], saved[3]]);
    expect(first.nextCursor).not.toBeNull();
    const second = (await (await ui(t.app, `/api/records?limit=2&before=${first.nextCursor}`)).json()) as { items: Item[]; nextCursor: string | null };
    expect(second.items.map((i) => i.id)).toEqual([saved[2], saved[1]]);
    const third = (await (await ui(t.app, `/api/records?limit=2&before=${second.nextCursor}`)).json()) as { items: Item[]; nextCursor: string | null };
    expect(third.items.map((i) => i.id)).toEqual([saved[0]]);
    expect(third.nextCursor).toBeNull();
    expect((await ui(t.app, '/api/records?before=abc')).status).toBe(400);
  });

  it('отображаемый заголовок: карточка → вкладка → хост; пометки', async () => {
    await save(1, { card: { ...payload().card, title: null }, tabTitle: 'Из вкладки' });
    await save(2, { card: { ...payload().card, title: null }, tabTitle: '', text: '', textSource: 'none', discussion: { savedComments: 3, totalComments: 10 }, textTruncated: false });
    const { items } = (await (await ui(t.app, '/api/records')).json()) as { items: Item[] };
    expect(items[0]).toMatchObject({ title: 'site2.example', cardOnly: true, discussion: { savedComments: 3, totalComments: 10 } });
    expect(items[1]).toMatchObject({ title: 'Из вкладки', host: 'site1.example', cardOnly: false, discussion: null });
    expect(items[1]!.thumbUrl).toMatch(/^\/thumbs\/[A-Za-z0-9_-]{22}\.jpg$/);
  });
});

describe('запись', () => {
  it('целиком: карточка, текст, источник', async () => {
    const id = await save(1, { card: { title: 'T', description: 'D', siteName: 'S', pageType: 'article', publishedAt: '2026-01-01T00:00:00.000Z', imageUrl: 'https://cdn.example/a.png' } });
    const res = await ui(t.app, `/api/records/${id}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      id,
      kind: 'bookmark',
      url: 'https://site1.example/page',
      title: 'T',
      card: { title: 'T', description: 'D', siteName: 'S', pageType: 'article', publishedAt: '2026-01-01T00:00:00.000Z', imageUrl: 'https://cdn.example/a.png' },
      textSource: 'readability',
      tabTitle: 'Вкладка',
    });
    expect(String(body.text)).toContain('сохранение закладок');
    expect((await ui(t.app, '/api/records/nonexistent1')).status).toBe(404);
  });

  it('миниатюра отдаётся как image/jpeg', async () => {
    const id = await save(1, { thumb: JPEG_BASE64 });
    const rec = (await (await ui(t.app, `/api/records/${id}`)).json()) as Item;
    const img = await ui(t.app, rec.thumbUrl!);
    expect(img.status).toBe(200);
    expect(img.headers.get('content-type')).toBe('image/jpeg');
    expect(Buffer.from(await img.arrayBuffer()).toString('base64')).toBe(JPEG_BASE64);
    expect((await ui(t.app, '/thumbs/..%2Fworkdesk.db')).status).toBe(404);
    expect((await ui(t.app, '/thumbs/short.jpg')).status).toBe(404);
  });

  it('удаление убирает строки, индекс, captures и файл', async () => {
    const id = await save(1);
    const keep = await save(2);
    expect(thumbFiles(t.dataDir)).toHaveLength(2);
    const res = await ui(t.app, `/api/records/${id}`, 'DELETE');
    expect(res.status).toBe(200);
    for (const table of ['records', 'record_cards', 'record_texts', 'records_fts', 'captures']) {
      expect(t.db.prepare(`SELECT count(*) FROM ${table}`).pluck().get()).toBe(1);
    }
    const remaining = t.db.prepare('SELECT thumb_name FROM records').pluck().get() as string;
    expect(thumbFiles(t.dataDir)).toEqual([remaining]);
    expect(fs.existsSync(path.join(t.dataDir, 'thumbs', remaining))).toBe(true);
    expect((await ui(t.app, `/api/records/${id}`)).status).toBe(404);
    expect((await ui(t.app, `/api/records/${id}`, 'DELETE')).status).toBe(404);
    expect((await ui(t.app, `/api/records/${keep}`)).status).toBe(200);
    // После удаления тот же адрес сохраняется заново.
    expect(await (await postCapture(t.app, payload({ url: 'https://site1.example/page' }))).json()).toMatchObject({ status: 'saved' });
  });
});
