import crypto from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TOKEN_HEADER, type CaptureResponse, type MetaResponse } from '@workdesk/shared';
import { RecordsRepo } from '../src/records/repo';
import { search } from '../src/search/routes';
import { HOST, JPEG_BASE64, TOKEN, makeApp, payload, postCapture, thumbFiles, type TestApp } from './helpers';

let t: TestApp;
let repo: RecordsRepo;
beforeEach(() => {
  t = makeApp();
  repo = new RecordsRepo(t.db);
});
afterEach(() => {
  vi.restoreAllMocks();
  t.close();
});

const post = (urlPath: string, body: unknown): Promise<Response> =>
  Promise.resolve(
    t.app.request(`${HOST}${urlPath}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [TOKEN_HEADER]: TOKEN },
      body: JSON.stringify(body),
    }),
  );
const replace = async (body: unknown): Promise<CaptureResponse> => (await (await post('/api/capture/replace', body)).json()) as CaptureResponse;
const meta = (body: unknown): Promise<Response> => post('/api/capture/meta', body);
const row = (id: string) => repo.get(id)!;
const ids = (q: string): string[] => search(repo, q, 20).map((i) => i.id);

const OTHER_JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1]), Buffer.alloc(300, 9), Buffer.from([0xff, 0xd9])]).toString('base64');

async function saveFirst(): Promise<{ captureId: string; recordId: string; thumb: string }> {
  const p = payload({ text: 'Первая версия про апельсины. '.repeat(10) });
  const res = (await (await postCapture(t.app, p)).json()) as CaptureResponse;
  return { captureId: p.captureId, recordId: res.recordId, thumb: row(res.recordId).thumb_name! };
}

const second = (overrides: Parameters<typeof payload>[0] = {}) =>
  payload({
    tabTitle: 'Новая вкладка',
    capturedAt: '2026-11-21T09:00:00.000Z',
    card: { title: 'Новый заголовок', description: 'Новое описание', siteName: 'Сайт 2', pageType: 'website', publishedAt: null, imageUrl: null },
    text: 'Вторая версия про бананы. '.repeat(10),
    textSource: 'visible',
    textTruncated: true,
    discussion: { savedComments: 5, totalComments: 9 },
    thumb: OTHER_JPEG,
    ...overrides,
  });

describe('POST /api/capture/replace', () => {
  it('updated: поля заменены; url, created_at, why и read_later_at — нет', async () => {
    const first = await saveFirst();
    await meta({ captureId: first.captureId, why: 'для доклада', readLater: true });
    const before = row(first.recordId);
    const res = await replace(second({ url: 'https://example.com/article?utm_source=x' }));
    expect(res).toEqual({ status: 'updated', recordId: first.recordId, why: 'для доклада', readLater: true });
    const after = row(first.recordId);
    expect(after).toMatchObject({
      url: before.url,
      created_at: before.created_at,
      why: 'для доклада',
      read_later_at: before.read_later_at,
      tab_title: 'Новая вкладка',
      captured_at: '2026-11-21T09:00:00.000Z',
      text_source: 'visible',
      text_truncated: 1,
      card_only: 0,
      discussion_saved: 5,
      discussion_total: 9,
      title: 'Новый заголовок',
      description: 'Новое описание',
      page_type: 'website',
    });
    expect(after.updated_at).not.toBe(before.updated_at);
    expect(repo.text(first.recordId)).toContain('бананы');
    expect(t.db.prepare('SELECT count(*) FROM records').pluck().get()).toBe(1);
    expect(t.db.prepare("SELECT count(*) FROM captures WHERE status = 'updated'").pluck().get()).toBe(1);
  });

  it('после «Обновить» stored.createdAt — время создания записи, capturedAt — нового снимка', async () => {
    const first = await saveFirst();
    const created = row(first.recordId).created_at;
    await replace(second());
    const again = (await (await postCapture(t.app, payload())).json()) as CaptureResponse;
    expect(again.status).toBe('exists');
    expect(again.stored).toMatchObject({ createdAt: created, capturedAt: '2026-11-21T09:00:00.000Z' });
  });

  it('строка индекса заменена; «зачем» остаётся в индексе', async () => {
    const first = await saveFirst();
    await meta({ captureId: first.captureId, why: 'тыквенный' });
    expect(ids('апельсины')).toEqual([first.recordId]);
    await replace(second());
    expect(ids('апельсины')).toEqual([]);
    expect(ids('бананы')).toEqual([first.recordId]);
    expect(ids('тыквенный')).toEqual([first.recordId]);
    expect(t.db.prepare('SELECT count(*) FROM records_fts').pluck().get()).toBe(1);
  });

  it('новая миниатюра: запись на новом файле, старый удалён', async () => {
    const first = await saveFirst();
    await replace(second());
    const files = thumbFiles(t.dataDir);
    expect(files).toHaveLength(1);
    expect(files[0]).not.toBe(first.thumb);
    expect(row(first.recordId).thumb_name).toBe(files[0]);
  });

  it('без новой миниатюры старая на месте', async () => {
    const first = await saveFirst();
    await replace(second({ thumb: null }));
    expect(thumbFiles(t.dataDir)).toEqual([first.thumb]);
    expect(row(first.recordId).thumb_name).toBe(first.thumb);
  });

  it('старый файл удаляется только после коммита', async () => {
    const first = await saveFirst();
    const seen: boolean[] = [];
    const original = RecordsRepo.prototype.updateBookmark;
    vi.spyOn(RecordsRepo.prototype, 'updateBookmark').mockImplementation(function (this: RecordsRepo, u, id) {
      const result = original.call(this, u, id);
      // Внутри вызова транзакция уже закоммичена, но файл ещё не тронут.
      seen.push(thumbFiles(t.dataDir).includes(first.thumb));
      return result;
    });
    await replace(second());
    expect(seen).toEqual([true]);
    expect(thumbFiles(t.dataDir)).not.toContain(first.thumb);
  });

  it('упавшая транзакция: новый файл удалён, запись прежняя', async () => {
    const first = await saveFirst();
    const before = row(first.recordId);
    t.db.exec("CREATE TRIGGER boom BEFORE UPDATE ON record_texts BEGIN SELECT RAISE(ABORT, 'boom'); END;");
    const res = await post('/api/capture/replace', second());
    expect(res.status).toBe(500);
    expect(thumbFiles(t.dataDir)).toEqual([first.thumb]);
    expect(row(first.recordId)).toEqual(before);
    expect(repo.text(first.recordId)).toContain('апельсины');
    expect(ids('апельсины')).toEqual([first.recordId]);
    expect(t.db.prepare("SELECT count(*) FROM captures WHERE status = 'updated'").pluck().get()).toBe(0);
  });

  it('повтор captureId → прежний ответ, без второй замены', async () => {
    await saveFirst();
    const p = second();
    const a = await replace(p);
    const files = thumbFiles(t.dataDir);
    const b = await replace({ ...p, text: 'Третья версия про сливы. '.repeat(10), thumb: JPEG_BASE64 });
    expect(b).toEqual(a);
    expect(thumbFiles(t.dataDir)).toEqual(files);
    expect(ids('сливы')).toEqual([]);
  });

  it('записи нет (удалили) → обычное сохранение, saved', async () => {
    const res = await replace(second());
    expect(res).toMatchObject({ status: 'saved', why: null, readLater: false });
    expect(row(res.recordId).title).toBe('Новый заголовок');
  });

  it('те же проверки тела, что у /api/capture', async () => {
    await saveFirst();
    expect((await post('/api/capture/replace', { ...second(), textSource: 'html' })).status).toBe(400);
    expect((await post('/api/capture/replace', second({ url: 'about:blank' }))).status).toBe(400);
    expect((await post('/api/capture/replace', second({ text: 'я'.repeat(600_000), thumb: null }))).status).toBe(413);
  });
});

describe('POST /api/capture/meta', () => {
  it('404 на неизвестный captureId', async () => {
    const res = await meta({ captureId: crypto.randomUUID(), why: 'x' });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'unknown_capture' });
  });

  it('по captureId нажатия exists — та же запись', async () => {
    const first = await saveFirst();
    const p = payload();
    await postCapture(t.app, p);
    const res = (await (await meta({ captureId: p.captureId, readLater: true })).json()) as MetaResponse;
    expect(res).toEqual({ recordId: first.recordId, why: null, readLater: true });
  });

  it('меняются только переданные поля', async () => {
    const { captureId, recordId } = await saveFirst();
    expect(await (await meta({ captureId, why: '  зачем  ' })).json()).toEqual({ recordId, why: 'зачем', readLater: false });
    expect(await (await meta({ captureId, readLater: true })).json()).toEqual({ recordId, why: 'зачем', readLater: true });
    expect(await (await meta({ captureId })).json()).toEqual({ recordId, why: 'зачем', readLater: true });
    expect(await (await meta({ captureId, why: null })).json()).toEqual({ recordId, why: null, readLater: true });
    expect(await (await meta({ captureId, readLater: false })).json()).toEqual({ recordId, why: null, readLater: false });
    expect(row(recordId).read_later_at).toBeNull();
  });

  it('readLater: true не сбрасывает существующую дату', async () => {
    const { captureId, recordId } = await saveFirst();
    await meta({ captureId, readLater: true });
    const at = row(recordId).read_later_at;
    expect(at).toBeTruthy();
    await new Promise((r) => setTimeout(r, 5));
    await meta({ captureId, readLater: true });
    expect(row(recordId).read_later_at).toBe(at);
  });

  it('why находится поиском, после стирания — нет', async () => {
    const { captureId, recordId } = await saveFirst();
    expect(ids('кукурузный')).toEqual([]);
    await meta({ captureId, why: 'Кукурузный доклад' });
    expect(ids('кукурузный')).toEqual([recordId]);
    expect(ids('апельсины')).toEqual([recordId]);
    await meta({ captureId, why: null });
    expect(ids('кукурузный')).toEqual([]);
    expect(ids('апельсины')).toEqual([recordId]);
  });

  it('updated_at не меняется без изменений', async () => {
    const { captureId, recordId } = await saveFirst();
    await meta({ captureId, why: 'одно', readLater: true });
    const at = row(recordId).updated_at;
    await new Promise((r) => setTimeout(r, 5));
    await meta({ captureId, why: ' одно ', readLater: true });
    await meta({ captureId });
    expect(row(recordId).updated_at).toBe(at);
    await meta({ captureId, why: 'другое' });
    expect(row(recordId).updated_at).not.toBe(at);
  });

  it('400 на неверное тело; лимит why', async () => {
    const { captureId } = await saveFirst();
    expect((await meta({ captureId, why: 'я'.repeat(1001) })).status).toBe(400);
    expect((await meta({ captureId, extra: 1 })).status).toBe(400);
    expect((await meta({ captureId, readLater: 'да' })).status).toBe(400);
  });

  it('интерфейс видит why, readLater и updatedAt', async () => {
    const { captureId, recordId } = await saveFirst();
    await meta({ captureId, why: 'зачем', readLater: true });
    const res = await t.app.request(`${HOST}/api/records/${recordId}`, { headers: { 'sec-fetch-site': 'same-origin' } });
    expect(await res.json()).toMatchObject({ why: 'зачем', readLater: true, updatedAt: expect.any(String) });
    const feed = (await (await t.app.request(`${HOST}/api/records`, { headers: { 'sec-fetch-site': 'same-origin' } })).json()) as { items: unknown[] };
    expect(feed.items[0]).toMatchObject({ why: 'зачем', readLater: true });
  });
});
