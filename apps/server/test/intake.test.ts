import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LIMITS, TOKEN_HEADER } from '@workdesk/shared';
import { RecordsRepo } from '../src/records/repo';
import { HOST, JPEG_BASE64, TOKEN, makeApp, payload, postCapture, thumbFiles, ui, type TestApp } from './helpers';

let t: TestApp;
beforeEach(() => {
  t = makeApp();
});
afterEach(() => t.close());

const count = (table: string): number => t.db.prepare(`SELECT count(*) FROM ${table}`).pluck().get() as number;

describe('POST /api/capture', () => {
  it('saved: запись, карточка, текст, индекс, captures и файл миниатюры', async () => {
    const res = await postCapture(t.app, payload());
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string; recordId: string };
    expect(body.status).toBe('saved');
    expect(body.recordId).toMatch(/^[A-Za-z0-9_-]{22}$/);
    for (const table of ['records', 'record_cards', 'record_texts', 'records_fts', 'captures']) expect(count(table)).toBe(1);
    const files = thumbFiles(t.dataDir);
    expect(files).toHaveLength(1);
    const row = t.db.prepare('SELECT thumb_name, url_key, host, card_only FROM records').get() as Record<string, unknown>;
    expect(row).toEqual({ thumb_name: files[0], url_key: 'https://example.com/article', host: 'example.com', card_only: 0 });
  });

  it('повтор captureId → тот же ответ и одна запись', async () => {
    const p = payload();
    const first = await (await postCapture(t.app, p)).json();
    const second = await (await postCapture(t.app, { ...p, url: 'https://other.example/x' })).json();
    expect(second).toEqual(first);
    expect(count('records')).toBe(1);
    expect(count('captures')).toBe(1);
    expect(thumbFiles(t.dataDir)).toHaveLength(1);
  });

  it('тот же url_key с новым captureId → exists, запись не меняется', async () => {
    const first = (await (await postCapture(t.app, payload({ url: 'https://example.com/article/?utm_source=x#top' }))).json()) as { recordId: string };
    const before = t.db.prepare('SELECT * FROM records').get();
    const res = await postCapture(t.app, payload({ url: 'https://EXAMPLE.com/article', card: { ...payload().card, title: 'Другой' }, text: 'другой текст '.repeat(30) }));
    expect(await res.json()).toEqual({
      status: 'exists',
      recordId: first.recordId,
      why: null,
      readLater: false,
      stored: { createdAt: expect.any(String), capturedAt: '2026-11-20T10:00:00.000Z', updatedAt: expect.any(String), textChars: payload().text.length, cardOnly: false, discussion: null },
    });
    expect(t.db.prepare('SELECT * FROM records').get()).toEqual(before);
    expect(t.db.prepare('SELECT title FROM record_cards').pluck().get()).toBe('Заголовок');
    expect(count('records')).toBe(1);
    expect(count('captures')).toBe(2);
    // Файл миниатюры есть только у сохранённой записи.
    expect(thumbFiles(t.dataDir)).toHaveLength(1);
  });

  it('повтор captureId, получившего exists, снова exists', async () => {
    await postCapture(t.app, payload());
    const p = payload();
    const a = await (await postCapture(t.app, p)).json();
    const b = await (await postCapture(t.app, p)).json();
    expect(a).toMatchObject({ status: 'exists', stored: { cardOnly: false } });
    expect(b).toEqual(a);
  });

  it('saved: why и readLater в ответе, stored нет; повтор — прежний статус, поля текущие', async () => {
    const p = payload();
    const first = (await (await postCapture(t.app, p)).json()) as Record<string, unknown>;
    expect(first).toEqual({ status: 'saved', recordId: expect.any(String), why: null, readLater: false });
    t.db.prepare("UPDATE records SET why = 'потом', read_later_at = '2026-11-20T11:00:00.000Z'").run();
    expect(await (await postCapture(t.app, p)).json()).toEqual({ ...first, why: 'потом', readLater: true });
  });

  it('exists у обсуждения: stored.discussion', async () => {
    await postCapture(t.app, payload({ url: 'https://www.reddit.com/r/a/comments/abc12/t/', discussion: { savedComments: 3, totalComments: 40 } }));
    const res = (await (await postCapture(t.app, payload({ url: 'https://old.reddit.com/r/a/comments/abc12/t/' }))).json()) as { stored: unknown };
    expect(res.stored).toMatchObject({ discussion: { savedComments: 3, totalComments: 40 } });
  });

  it('Reddit: www и old — одна запись', async () => {
    await postCapture(t.app, payload({ url: 'https://www.reddit.com/r/a/comments/abc12/title/' }));
    const res = await postCapture(t.app, payload({ url: 'https://old.reddit.com/r/a/comments/abc12/title/c0mment/' }));
    expect(await res.json()).toMatchObject({ status: 'exists' });
  });

  it('413 на тело больше 2 МБ — до разбора', async () => {
    const res = await postCapture(t.app, 'x'.repeat(LIMITS.bodyBytes + 10));
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'body_too_large' });
  });

  it('413 на текст больше 1 МБ', async () => {
    const res = await postCapture(t.app, payload({ text: 'я'.repeat(LIMITS.textBytes / 2 + 100), thumb: null }));
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'text_too_large' });
    expect(count('records')).toBe(0);
  });

  it('400 на неверный JSON и неверное тело', async () => {
    expect((await postCapture(t.app, '{не json')).status).toBe(400);
    expect((await postCapture(t.app, { ...payload(), textSource: 'html' })).status).toBe(400);
    expect((await postCapture(t.app, payload({ url: 'about:blank' }))).status).toBe(400);
  });

  it.each([
    ['не JPEG', Buffer.from('\x89PNG\r\n\x1a\n0000').toString('base64')],
    ['больше 300 КБ', Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(LIMITS.thumbBytes)]).toString('base64')],
  ])('битая миниатюра (%s) → 400, без записи и файла', async (_name, thumb) => {
    const res = await postCapture(t.app, payload({ thumb }));
    expect(res.status).toBe(400);
    expect(count('records')).toBe(0);
    expect(count('captures')).toBe(0);
    expect(thumbFiles(t.dataDir)).toEqual([]);
  });

  it('без миниатюры — без файла; «только карточка» при пустом тексте', async () => {
    const res = await postCapture(t.app, payload({ thumb: null, text: '', textSource: 'none' }));
    expect(res.status).toBe(200);
    expect(thumbFiles(t.dataDir)).toEqual([]);
    expect(t.db.prepare('SELECT card_only, thumb_name FROM records').get()).toEqual({ card_only: 1, thumb_name: null });
  });

  it('упавшая транзакция не оставляет файл и строк', async () => {
    t.db.exec("CREATE TRIGGER boom BEFORE INSERT ON record_texts BEGIN SELECT RAISE(ABORT, 'boom'); END;");
    const res = await postCapture(t.app, payload({ thumb: JPEG_BASE64 }));
    expect(res.status).toBe(500);
    expect(thumbFiles(t.dataDir)).toEqual([]);
    for (const table of ['records', 'record_cards', 'records_fts', 'captures']) expect(count(table)).toBe(0);
  });

  it('гонка на уникальности url_key: файл проигравшего удаляется, ответ — победителя', async () => {
    // Победитель уже записан, но проверка «есть ли ключ» его не видит (как при параллельной вставке).
    const winner = (await (await postCapture(t.app, payload())).json()) as { recordId: string };
    const original = RecordsRepo.prototype.findBookmarkByKey;
    let calls = 0;
    RecordsRepo.prototype.findBookmarkByKey = function (key: string) {
      calls += 1;
      return calls === 1 ? null : original.call(this, key);
    };
    try {
      const res = await postCapture(t.app, payload());
      expect(await res.json()).toMatchObject({ status: 'exists', recordId: winner.recordId });
    } finally {
      RecordsRepo.prototype.findBookmarkByKey = original;
    }
    expect(thumbFiles(t.dataDir)).toHaveLength(1);
    expect(count('records')).toBe(1);
  });

  it('ответ ping', async () => {
    const res = await t.app.request(`${HOST}/api/capture/ping`, { headers: { [TOKEN_HEADER]: TOKEN } });
    expect(await res.json()).toEqual({ ok: true });
    expect((await ui(t.app, '/api/capture/ping')).status).toBe(401);
  });
});
