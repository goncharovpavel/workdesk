import crypto from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LIMITS, TOKEN_HEADER, type FullRecord, type TextBlock } from '@workdesk/shared';
import { HOST, JPEG_BASE64, TOKEN, makeApp, payload, postCapture, ui, type TestApp } from './helpers';

let t: TestApp;
beforeEach(() => {
  t = makeApp();
});
afterEach(() => {
  vi.restoreAllMocks();
  t.close();
});

const TEXT = 'Первый абзац текста.\n\nВторой абзац с кодом.';
const FIRST_END = TEXT.indexOf('\n\n');
const SECOND_START = FIRST_END + 2;
const CODE_AT = TEXT.indexOf('кодом');
const BLOCKS: TextBlock[] = [
  { type: 'paragraph', start: 0, end: FIRST_END },
  { type: 'paragraph', start: SECOND_START, end: TEXT.length, code: [[CODE_AT, CODE_AT + 5]] },
];

const post = (urlPath: string, body: unknown): Promise<Response> =>
  Promise.resolve(
    t.app.request(`${HOST}${urlPath}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [TOKEN_HEADER]: TOKEN },
      body: JSON.stringify(body),
    }),
  );

const record = async (id: string): Promise<FullRecord> => (await (await ui(t.app, `/api/records/${id}`)).json()) as FullRecord;

describe('разметка в /api/capture', () => {
  it('блоки сохраняются и отдаются в GET /api/records/:id', async () => {
    const res = (await (await postCapture(t.app, payload({ text: TEXT, blocks: BLOCKS }))).json()) as { recordId: string };
    const body = await record(res.recordId);
    expect(body.text).toBe(TEXT);
    expect(body.blocks).toEqual(BLOCKS);
  });

  it('без блоков (старый плагин) → null, текст прежний', async () => {
    const p = payload({ text: TEXT });
    delete (p as Partial<typeof p>).blocks;
    const res = (await (await postCapture(t.app, p)).json()) as { recordId: string };
    const body = await record(res.recordId);
    expect(body.text).toBe(TEXT);
    expect(body.blocks).toBeNull();
  });

  it('битые блоки → 200, запись сохранена, blocks null и строка в логе', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const broken: TextBlock[] = [{ type: 'paragraph', start: 0, end: TEXT.length + 5 }];
    const res = await postCapture(t.app, payload({ text: TEXT, blocks: broken }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { recordId: string };
    expect((await record(body.recordId)).blocks).toBeNull();
    const line = warn.mock.calls.map((c) => String(c[0])).find((x) => x.includes('blocks dropped'));
    expect(line).toBeTruthy();
    expect(line).toContain('blocks dropped: ');
    expect(line).not.toContain('Первый абзац');
  });

  it('битый JSON и блоки, не сходящиеся с текстом, при чтении → null', async () => {
    const saved = (await (await postCapture(t.app, payload({ text: TEXT, blocks: BLOCKS }))).json()) as { recordId: string };
    t.db.prepare("UPDATE record_texts SET blocks = '{' WHERE record_id = ?").run(saved.recordId);
    expect((await record(saved.recordId)).blocks).toBeNull();
    t.db.prepare('UPDATE record_texts SET blocks = ? WHERE record_id = ?').run(JSON.stringify([{ type: 'heading', start: 0, end: 5, level: 5 }]), saved.recordId);
    expect((await record(saved.recordId)).blocks).toBeNull();
    t.db.prepare('UPDATE record_texts SET blocks = ? WHERE record_id = ?').run(JSON.stringify(BLOCKS), saved.recordId);
    expect((await record(saved.recordId)).blocks).toEqual(BLOCKS);
  });

  it('replace заменяет текст и блоки; replace без блоков → null', async () => {
    const first = (await (await postCapture(t.app, payload({ text: TEXT, blocks: BLOCKS }))).json()) as { recordId: string };
    const nextText = 'Новый текст про бананы.';
    const nextBlocks: TextBlock[] = [{ type: 'heading', start: 0, end: 5, level: 2 }];
    const replaced = await post('/api/capture/replace', payload({ text: nextText, blocks: nextBlocks, url: 'https://example.com/article', thumb: null }));
    expect(replaced.status).toBe(200);
    let body = await record(first.recordId);
    expect(body.text).toBe(nextText);
    expect(body.blocks).toEqual(nextBlocks);

    await post('/api/capture/replace', payload({ text: TEXT, blocks: null, url: 'https://example.com/article', thumb: null }));
    body = await record(first.recordId);
    expect(body.text).toBe(TEXT);
    expect(body.blocks).toBeNull();
  });
});

describe('заметки и выделение', () => {
  it('заметка и выделение — blocks null, правка заметки блоков не создаёт', async () => {
    const created = (await (
      await Promise.resolve(t.app.request(`${HOST}/api/notes`, {
        method: 'POST',
        headers: { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' },
        body: JSON.stringify({ text: 'Заметка про блоки и разметку. '.repeat(8) }),
      }))
    ).json()) as { id: string };
    expect((await record(created.id)).blocks).toBeNull();
    await Promise.resolve(t.app.request(`${HOST}/api/notes/${created.id}`, {
      method: 'PATCH',
      headers: { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'Другой текст заметки без разметки. '.repeat(8) }),
    }));
    expect((await record(created.id)).blocks).toBeNull();

    const selection = (await (
      await post('/api/capture/selection', {
        captureId: crypto.randomUUID(),
        capturedAt: '2026-11-20T10:00:00.000Z',
        url: 'https://example.com/article',
        tabTitle: 'Вкладка',
        text: 'Выделенный текст без разметки.',
        textTruncated: false,
      })
    ).json()) as { recordId: string };
    expect((await record(selection.recordId)).blocks).toBeNull();
  });
});

describe('лимит тела', () => {
  it('1 МБ текста, 8000 блоков и миниатюра 300 КБ проходят', async () => {
    const chunk = 'a\\'.repeat(61); // 122 символа, в JSON каждый \ экранируется
    const count = LIMITS.blocks;
    const pieces: string[] = [];
    const blocks: TextBlock[] = [];
    let offset = 0;
    for (let i = 0; i < count; i += 1) {
      if (i > 0) offset += 2;
      pieces.push(chunk);
      blocks.push({ type: 'paragraph', start: offset, end: offset + chunk.length });
      offset += chunk.length;
    }
    const text = pieces.join('\n\n');
    expect(text.length).toBeLessThanOrEqual(LIMITS.textBytes);
    const thumb = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(299_800, 7), Buffer.from([0xff, 0xd9])]).toString('base64');
    const body = payload({ text, blocks, thumb });
    const bytes = Buffer.byteLength(JSON.stringify(body));
    expect(bytes).toBeGreaterThan(2_000_000);
    expect(bytes).toBeLessThanOrEqual(LIMITS.bodyBytes);
    const res = await postCapture(t.app, body);
    expect(res.status).toBe(200);
    const saved = (await res.json()) as { recordId: string };
    const full = await record(saved.recordId);
    expect(full.blocks).toHaveLength(count);
    expect(full.text.length).toBe(text.length);
  });
});
