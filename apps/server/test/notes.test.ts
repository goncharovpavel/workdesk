import crypto from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TOKEN_HEADER, type CaptureResponse, type FeedResponse, type FullRecord, type SearchResponse } from '@workdesk/shared';
import { RecordsRepo } from '../src/records/repo';
import { search } from '../src/search/routes';
import { HOST, TOKEN, makeApp, payload, postCapture, type TestApp } from './helpers';

let t: TestApp;
let repo: RecordsRepo;
beforeEach(() => {
  t = makeApp();
  repo = new RecordsRepo(t.db);
});
afterEach(() => t.close());

const uiSend = (method: string, urlPath: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> =>
  Promise.resolve(
    t.app.request(`${HOST}${urlPath}`, {
      method,
      headers: { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
const json = async <T>(res: Response | Promise<Response>): Promise<T> => (await (await res).json()) as T;

async function createNote(text: string, priv = false): Promise<string> {
  const res = await uiSend('POST', '/api/notes', { text, private: priv });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}
const record = (id: string) => json<FullRecord>(uiSend('GET', `/api/records/${id}`));
const ids = (q: string, filter: 'all' | 'notes' | 'readLater' = 'all') => search(repo, q, 20, filter).map((i) => i.id);

async function saveBookmark(n: number, text = `Текст закладки номер ${n} про сохранение. `.repeat(5)): Promise<string> {
  const res = await postCapture(t.app, payload({ url: `https://example.com/page-${n}`, text }));
  return ((await res.json()) as CaptureResponse).recordId;
}

const selection = (over: Record<string, unknown> = {}) => ({
  captureId: crypto.randomUUID(),
  capturedAt: '2026-11-20T09:30:00.000Z',
  url: 'https://example.com/article?utm_source=x#part',
  tabTitle: 'Статья про кашалотов',
  text: 'Кашалоты ныряют на глубину до двух километров.',
  textTruncated: false,
  ...over,
});
const postSelection = (body: unknown, headers: Record<string, string> = { [TOKEN_HEADER]: TOKEN }) =>
  Promise.resolve(t.app.request(`${HOST}/api/capture/selection`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }));

describe('заметки: POST и PATCH /api/notes', () => {
  it('создание: kind note, private, текст; без карточки, миниатюры, url_key и источника текста', async () => {
    const id = await createNote('Список дел\nкупить молоко', true);
    const r = await record(id);
    expect(r).toMatchObject({ id, kind: 'note', private: true, noteSource: 'app', title: 'Список дел', description: 'купить молоко', text: 'Список дел\nкупить молоко', url: null, thumbUrl: null, textSource: null });
    const row = repo.get(id)!;
    expect(row.url_key).toBeNull();
    expect(row.thumb_name).toBeNull();
    expect(t.db.prepare('SELECT count(*) FROM record_cards WHERE record_id = ?').pluck().get(id)).toBe(0);
  });

  it('правка текста и приватности; updated_at меняется, только если что-то изменилось', async () => {
    const id = await createNote('Первая версия');
    t.db.prepare("UPDATE records SET updated_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(id);
    const same = await json<{ updatedAt: string }>(uiSend('PATCH', `/api/notes/${id}`, { text: 'Первая версия', private: false }));
    expect(same.updatedAt).toBe('2020-01-01T00:00:00.000Z');
    const res = await uiSend('PATCH', `/api/notes/${id}`, { text: 'Вторая версия' });
    expect(res.status).toBe(200);
    const changed = (await res.json()) as { updatedAt: string; private: boolean };
    expect(changed.updatedAt).not.toBe('2020-01-01T00:00:00.000Z');
    expect(changed.private).toBe(false);
    expect((await record(id)).text).toBe('Вторая версия');
    const priv = await json<{ private: boolean }>(uiSend('PATCH', `/api/notes/${id}`, { private: true }));
    expect(priv.private).toBe(true);
    expect((await record(id)).private).toBe(true);
    expect((await record(id)).text).toBe('Вторая версия');
  });

  it('400 на пустую, 413 на большую', async () => {
    expect((await uiSend('POST', '/api/notes', { text: '' })).status).toBe(400);
    expect((await uiSend('POST', '/api/notes', { text: '  \n ' })).status).toBe(400);
    expect((await uiSend('POST', '/api/notes', { private: true })).status).toBe(400);
    expect((await uiSend('POST', '/api/notes', { text: 'я'.repeat(100_001) })).status).toBe(413);
    const id = await createNote('есть текст');
    expect((await uiSend('PATCH', `/api/notes/${id}`, { text: ' ' })).status).toBe(400);
    expect((await uiSend('PATCH', `/api/notes/${id}`, { text: 'a'.repeat(200_001) })).status).toBe(413);
    expect((await record(id)).text).toBe('есть текст');
  });

  it('PATCH /api/notes на закладку и несуществующую запись → 404', async () => {
    const bookmark = await saveBookmark(1);
    expect((await uiSend('PATCH', `/api/notes/${bookmark}`, { text: 'чужое' })).status).toBe(404);
    expect((await uiSend('PATCH', '/api/notes/nonexistent123', { text: 'x' })).status).toBe(404);
    expect((await record(bookmark)).text).toContain('Текст закладки');
  });

  it('заголовок из первой строки, без текста строки — «Заметка»', async () => {
    const a = await createNote('\n  Идея для доклада \nподробности');
    expect((await record(a)).title).toBe('Идея для доклада');
    const b = await createNote('x');
    t.db.prepare("UPDATE record_texts SET text = '   ' WHERE record_id = ?").run(b);
    expect((await record(b)).title).toBe('Заметка');
  });

  it('строка индекса после правки: старое слово не находится, новое находится', async () => {
    const id = await createNote('Заголовок\nпро апельсины');
    expect(ids('апельсины')).toEqual([id]);
    await uiSend('PATCH', `/api/notes/${id}`, { text: 'Заголовок\nпро бананы' });
    expect(ids('апельсины')).toEqual([]);
    expect(ids('бананы')).toEqual([id]);
    // Первая строка — в колонке заголовка.
    expect(ids('заголовок')).toEqual([id]);
  });

  it('удаление убирает строку индекса', async () => {
    const id = await createNote('Удаляемая заметка про кенгуру');
    expect(ids('кенгуру')).toEqual([id]);
    expect((await uiSend('DELETE', `/api/records/${id}`)).status).toBe(200);
    expect(ids('кенгуру')).toEqual([]);
    expect(t.db.prepare('SELECT count(*) FROM records_fts').pluck().get()).toBe(0);
    expect(t.db.prepare('SELECT count(*) FROM record_texts').pluck().get()).toBe(0);
  });
});

describe('PATCH /api/records/:id', () => {
  it('readLater для закладки и заметки; why — только закладке', async () => {
    const bookmark = await saveBookmark(1);
    const note = await createNote('Заметка');
    for (const id of [bookmark, note]) {
      expect(await json(uiSend('PATCH', `/api/records/${id}`, { readLater: true }))).toMatchObject({ id, readLater: true });
      expect((await record(id)).readLater).toBe(true);
      expect(await json(uiSend('PATCH', `/api/records/${id}`, { readLater: false }))).toMatchObject({ id, readLater: false });
    }
    const why = await uiSend('PATCH', `/api/records/${note}`, { why: 'зачем' });
    expect(why.status).toBe(400);
    expect(await json(uiSend('PATCH', `/api/records/${bookmark}`, { why: '  для доклада про жирафов ' }))).toEqual({ id: bookmark, why: 'для доклада про жирафов', readLater: false });
    expect(ids('жирафов')).toEqual([bookmark]);
    expect(await json(uiSend('PATCH', `/api/records/${bookmark}`, { why: '' }))).toMatchObject({ why: null });
    expect(ids('жирафов')).toEqual([]);
  });

  it('404, неверное тело, лишние поля', async () => {
    const bookmark = await saveBookmark(1);
    expect((await uiSend('PATCH', '/api/records/nonexistent123', { readLater: true })).status).toBe(404);
    expect((await uiSend('PATCH', `/api/records/${bookmark}`, { readLater: 'да' })).status).toBe(400);
    expect((await uiSend('PATCH', `/api/records/${bookmark}`, { title: 'x' })).status).toBe(400);
    expect((await uiSend('PATCH', `/api/records/${bookmark}`, { why: 'я'.repeat(1001) })).status).toBe(400);
  });

  it('метка «обновлено»: refreshedAt ставит только «Обновить закладку», не «зачем» и «прочитать позже»', async () => {
    const p = payload({ url: 'https://example.com/refresh' });
    const { recordId } = await json<CaptureResponse>(postCapture(t.app, p));
    await uiSend('PATCH', `/api/records/${recordId}`, { why: 'зачем', readLater: true });
    expect((await record(recordId)).refreshedAt).toBeNull();
    const res = await t.app.request(`${HOST}/api/capture/replace`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [TOKEN_HEADER]: TOKEN },
      body: JSON.stringify(payload({ url: 'https://example.com/refresh', text: 'Новая версия. '.repeat(10) })),
    });
    expect(((await res.json()) as CaptureResponse).status).toBe('updated');
    const r = await record(recordId);
    expect(r.refreshedAt).toBe(repo.get(recordId)!.updated_at);
    await uiSend('PATCH', `/api/records/${recordId}`, { readLater: false });
    expect((await record(recordId)).refreshedAt).toBe(r.refreshedAt);
  });
});

describe('фильтры ленты и поиска', () => {
  it('фильтр до LIMIT: 30 закладок и 1 заметка, filter=notes&limit=5 → заметка есть', async () => {
    const note = await createNote('Одна заметка про сохранение');
    for (let i = 0; i < 30; i++) await saveBookmark(i);
    const all = await json<FeedResponse>(uiSend('GET', '/api/records?limit=5'));
    expect(all.items.map((i) => i.id)).not.toContain(note);
    const notes = await json<FeedResponse>(uiSend('GET', '/api/records?filter=notes&limit=5'));
    expect(notes.items.map((i) => i.id)).toEqual([note]);
    expect(notes.nextCursor).toBeNull();
    expect(notes.items[0]).toMatchObject({ kind: 'note', private: false, noteSource: 'app', thumbUrl: null });

    const hits = await json<SearchResponse>(uiSend('GET', `/api/search?q=${encodeURIComponent('сохранение')}&limit=5`));
    expect(hits.items).toHaveLength(5);
    const noteHits = await json<SearchResponse>(uiSend('GET', `/api/search?q=${encodeURIComponent('сохранение')}&limit=5&filter=notes`));
    expect(noteHits.items.map((i) => i.id)).toEqual([note]);
  });

  it('filter=readLater в ленте и поиске; порядок — новые первыми; курсор', async () => {
    const ids3 = [await saveBookmark(1), await saveBookmark(2), await saveBookmark(3)];
    const note = await createNote('Заметка про сохранение');
    for (const id of [ids3[0]!, ids3[2]!, note]) await uiSend('PATCH', `/api/records/${id}`, { readLater: true });
    const page1 = await json<FeedResponse>(uiSend('GET', '/api/records?filter=readLater&limit=2'));
    expect(page1.items.map((i) => i.id)).toEqual([note, ids3[2]]);
    const page2 = await json<FeedResponse>(uiSend('GET', `/api/records?filter=readLater&limit=2&before=${page1.nextCursor}`));
    expect(page2.items.map((i) => i.id)).toEqual([ids3[0]]);
    expect(ids('сохранение', 'readLater').sort()).toEqual([ids3[0], ids3[2], note].sort());
    expect((await uiSend('GET', '/api/records?filter=bogus')).status).toBe(400);
    expect((await uiSend('GET', '/api/search?q=a&filter=bogus')).status).toBe(400);
  });
});

describe('POST /api/capture/selection', () => {
  it('saved: заметка из выделения с источником, не приватная', async () => {
    const body = selection();
    const res = await postSelection(body);
    expect(res.status).toBe(200);
    const r = (await res.json()) as CaptureResponse;
    expect(r).toEqual({ status: 'saved', recordId: expect.any(String), why: null, readLater: false });
    const rec = await record(r.recordId);
    expect(rec).toMatchObject({
      kind: 'note',
      private: false,
      noteSource: 'selection',
      url: 'https://example.com/article?utm_source=x#part',
      host: 'example.com',
      tabTitle: 'Статья про кашалотов',
      capturedAt: '2026-11-20T09:30:00.000Z',
      text: body.text,
      thumbUrl: null,
    });
    expect(repo.get(r.recordId)!.url_key).toBeNull();
    // Заголовок вкладки — в колонке заголовка индекса.
    expect(ids('кашалотов')).toEqual([r.recordId]);
  });

  it('повтор captureId → прежний ответ, вторая заметка не появляется', async () => {
    const body = selection();
    const first = await json<CaptureResponse>(postSelection(body));
    const again = await json<CaptureResponse>(postSelection({ ...body, text: 'другой текст' }));
    expect(again).toEqual(first);
    expect(t.db.prepare("SELECT count(*) FROM records WHERE kind = 'note'").pluck().get()).toBe(1);
  });

  it('два выделения с одной страницы → две заметки', async () => {
    const a = await json<CaptureResponse>(postSelection(selection({ text: 'Первое выделение' })));
    const b = await json<CaptureResponse>(postSelection(selection({ text: 'Второе выделение' })));
    expect(a.recordId).not.toBe(b.recordId);
    expect([a.status, b.status]).toEqual(['saved', 'saved']);
    expect(t.db.prepare("SELECT count(*) FROM records WHERE kind = 'note'").pluck().get()).toBe(2);
  });

  it('заголовок: вкладка без AI, AI-заголовок после обработки, вкладка у приватной; описание — всё выделение', async () => {
    const text = `▸ Таблица лидеров livebench.ai: модели и проценты. ${'Ещё немного текста выделения. '.repeat(8)}`;
    const { recordId } = await json<CaptureResponse>(postSelection(selection({ text })));
    const before = await record(recordId);
    expect(before.title).toBe('Статья про кашалотов');
    expect(before.description).toBe(text.replace(/\s+/g, ' ').trim().slice(0, 300));
    // AI-ответ выделения: заголовок лежит в record_ai и после переиндексации находится поиском.
    const row = repo.get(recordId)!;
    t.db
      .prepare('INSERT INTO record_ai (record_id, title, summary, tags, fields, model, content_rev, processed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(recordId, 'Выделение: рейтинг моделей', 'Пересказ выделения.', '["таблица"]', '{}', 'fake', row.content_rev, '2026-11-20T10:00:00.000Z');
    repo.reindex(recordId);
    expect((await record(recordId)).title).toBe('Выделение: рейтинг моделей');
    expect(ids('нейросетевой')).not.toContain(recordId);
    expect(ids('рейтинг')).toEqual([recordId]);
    // Сделали приватной: AI-заголовок больше не используется, вкладка остаётся.
    await uiSend('PATCH', `/api/notes/${recordId}`, { private: true });
    expect((await record(recordId)).title).toBe('Статья про кашалотов');
  });

  it('AI-заголовок выделения — только для текущей версии текста', async () => {
    const text = `▸ Старое выделение с рейтингом. ${'Достаточно длинный текст выделения. '.repeat(20)}`;
    const { recordId } = await json<CaptureResponse>(postSelection(selection({ text })));
    const first = repo.get(recordId)!;
    t.db
      .prepare('INSERT INTO record_ai (record_id, title, summary, tags, fields, model, content_rev, processed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(recordId, 'Выделение: архивный заголовок', 'Пересказ.', '[]', '{}', 'fake', first.content_rev, '2026-11-20T10:00:00.000Z');
    repo.reindex(recordId);
    expect((await record(recordId)).title).toBe('Выделение: архивный заголовок');
    expect(ids('архивный')).toEqual([recordId]);

    // Текст отредактировали, AI ещё не пересчитан — старый заголовок не используется.
    expect((await uiSend('PATCH', `/api/notes/${recordId}`, { text: `▸ Новое выделение. ${'Другой длинный текст. '.repeat(20)}` })).status).toBe(200);
    const edited = repo.get(recordId)!;
    expect(edited.content_rev).toBe(first.content_rev + 1);
    expect((await record(recordId)).title).toBe('Статья про кашалотов');
    expect(ids('архивный')).toEqual([]);

    // Новая обработка с текущей версией — новый AI-заголовок.
    t.db.prepare('UPDATE record_ai SET title = ?, content_rev = ?, processed_at = ? WHERE record_id = ?').run('Выделение: свежий заголовок', edited.content_rev, '2026-11-20T10:01:00.000Z', recordId);
    repo.reindex(recordId);
    expect((await record(recordId)).title).toBe('Выделение: свежий заголовок');
    expect(ids('свежий')).toEqual([recordId]);
  });

  it('без токена → 401; пусто → 400; неверный адрес → 400; большой текст → 413', async () => {
    expect((await postSelection(selection(), {})).status).toBe(401);
    expect((await postSelection(selection(), { 'sec-fetch-site': 'same-origin' })).status).toBe(401);
    expect((await postSelection(selection({ text: '  ' }))).status).toBe(400);
    expect((await postSelection(selection({ url: 'about:reader?url=x' }))).status).toBe(400);
    expect((await postSelection(selection({ text: 'я'.repeat(100_001) }))).status).toBe(413);
    expect(t.db.prepare('SELECT count(*) FROM records').pluck().get()).toBe(0);
  });
});

describe('правила доступа /api/notes', () => {
  it('только same-origin; токен → 403', async () => {
    const id = await createNote('x');
    for (const [method, urlPath] of [
      ['POST', '/api/notes'],
      ['PATCH', `/api/notes/${id}`],
      ['PATCH', `/api/records/${id}`],
    ] as const) {
      const token = await uiSend(method, urlPath, { text: 'y' }, { [TOKEN_HEADER]: TOKEN });
      expect(token.status, `${method} ${urlPath}`).toBe(403);
      expect(await token.json()).toEqual({ error: 'token_not_allowed' });
      const cross = await uiSend(method, urlPath, { text: 'y' }, { 'sec-fetch-site': 'cross-site' });
      expect(cross.status).toBe(403);
      const none = await Promise.resolve(t.app.request(`${HOST}${urlPath}`, { method, headers: { 'content-type': 'application/json' }, body: '{"text":"y"}' }));
      expect(none.status).toBe(403);
    }
    expect((await record(id)).text).toBe('x');
  });
});
