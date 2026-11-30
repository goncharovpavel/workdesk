import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { LANGUAGE_HEADER, TOKEN_HEADER, type AskEvent, type RecordType } from '@workdesk/shared';
import { migrate } from '../src/db/migrate';
import { en, embedReasonText, ru, t as dict } from '../src/i18n';
import { ASK_SYSTEM_PROMPT, ASK_SYSTEM_PROMPT_EN } from '../src/ask/prompt';
import { buildKeywordsMessages, buildMessages, KEYWORDS_LINE, KEYWORDS_LINE_EN, systemPrompt, type PromptInput } from '../src/ai/prompt';
import { getLanguage } from '../src/settings/language';
import { HOST, TOKEN, payload, postCapture } from './helpers';
import { json, makeStack, okAnswer, okResponse, saveBookmark, send, type Stack } from './stack';

let t: Stack;
afterEach(async () => t?.close());

const migrationsDir = fileURLToPath(new URL('../src/db/migrations/', import.meta.url));

describe('миграция 011: язык по умолчанию для существующей базы', () => {
  const upTo10 = (): { db: Database.Database; cleanup(): void } => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'workdesk-m11-'));
    for (const f of fs.readdirSync(migrationsDir).filter((n) => !n.startsWith('011_'))) fs.copyFileSync(path.join(migrationsDir, f), path.join(tmp, f));
    const db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    expect(migrate(db, tmp)).toBe(10);
    fs.copyFileSync(path.join(migrationsDir, '011_ui_language.sql'), path.join(tmp, '011_ui_language.sql'));
    return { db, cleanup: () => fs.rmSync(tmp, { recursive: true, force: true }) };
  };
  const lang = (db: Database.Database) => db.prepare("SELECT value FROM app_meta WHERE key = 'ui_language'").pluck().get();

  it('в базе есть записи — ui_language = ru', () => {
    const { db } = upTo10();
    db.exec("INSERT INTO records (id, kind, created_at, updated_at, private, note_source) VALUES ('n1', 'note', '2026-01-02T00:00:00Z', '2026-01-02T00:00:00Z', 0, 'app')");
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'workdesk-m11b-'));
    for (const f of fs.readdirSync(migrationsDir)) fs.copyFileSync(path.join(migrationsDir, f), path.join(tmp, f));
    expect(migrate(db, tmp)).toBe(11);
    expect(lang(db)).toBe('ru');
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('пустая база — ключа нет', () => {
    const { db } = upTo10();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'workdesk-m11c-'));
    for (const f of fs.readdirSync(migrationsDir)) fs.copyFileSync(path.join(migrationsDir, f), path.join(tmp, f));
    expect(migrate(db, tmp)).toBe(11);
    expect(lang(db)).toBeUndefined();
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});

describe('/api/settings/language', () => {
  it('GET на пустой базе сохраняет язык по Accept-Language, второй GET его не меняет', async () => {
    t = makeStack({ language: null });
    expect(getLanguage(t.db)).toBe('en');
    expect(t.db.prepare("SELECT count(*) FROM app_meta WHERE key = 'ui_language'").pluck().get()).toBe(0);
    const first = await json<{ language: string }>(send(t.app, 'GET', '/api/settings/language', undefined, { 'accept-language': 'en-US,en;q=0.9,ru;q=0.8' }));
    expect(first).toEqual({ language: 'en' });
    expect(t.db.prepare("SELECT value FROM app_meta WHERE key = 'ui_language'").pluck().get()).toBe('en');
    const second = await json<{ language: string }>(send(t.app, 'GET', '/api/settings/language', undefined, { 'accept-language': 'ru-RU,ru;q=0.9' }));
    expect(second).toEqual({ language: 'en' });
  });

  it('GET без Accept-Language на пустой базе — en; ru-заголовок — ru', async () => {
    t = makeStack({ language: null });
    expect(await json(send(t.app, 'GET', '/api/settings/language', undefined, { 'accept-language': 'ru-RU,ru;q=0.9,en;q=0.8' }))).toEqual({ language: 'ru' });
  });

  it('PUT с того же origin меняет язык', async () => {
    t = makeStack({ language: 'en' });
    const res = await send(t.app, 'PUT', '/api/settings/language', { language: 'ru' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ language: 'ru' });
    expect(getLanguage(t.db)).toBe('ru');
    expect(await json(send(t.app, 'GET', '/api/settings/language'))).toEqual({ language: 'ru' });
  });

  it('PUT с токеном плагина — 403, с чужого origin — 403, язык не меняется', async () => {
    t = makeStack({ language: 'ru' });
    const withToken = await send(t.app, 'PUT', '/api/settings/language', { language: 'en' }, { [TOKEN_HEADER]: TOKEN });
    expect(withToken.status).toBe(403);
    const foreign = await send(t.app, 'PUT', '/api/settings/language', { language: 'en' }, { 'sec-fetch-site': 'cross-site' });
    expect(foreign.status).toBe(403);
    const get = await send(t.app, 'GET', '/api/settings/language', undefined, { [TOKEN_HEADER]: TOKEN });
    expect(get.status).toBe(403);
    expect(getLanguage(t.db)).toBe('ru');
  });

  it('PUT с неверным значением или телом — 400', async () => {
    t = makeStack({ language: 'ru' });
    for (const body of [{ language: 'de' }, { language: 1 }, {}, [], null]) {
      expect((await send(t.app, 'PUT', '/api/settings/language', body)).status).toBe(400);
    }
    const bad = await t.app.request(`${HOST}/api/settings/language`, { method: 'PUT', headers: { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' }, body: '{' });
    expect(bad.status).toBe(400);
    expect(getLanguage(t.db)).toBe('ru');
  });
});

describe('язык и запросы плагина', () => {
  it('сохранение из плагина на пустой базе фиксирует язык по Accept-Language, ответ несёт заголовок', async () => {
    t = makeStack({ language: null });
    const res = await postCapture(t.app, payload({ thumb: null }), { 'accept-language': 'ru-RU,ru;q=0.9' });
    expect(res.status).toBe(200);
    expect(res.headers.get(LANGUAGE_HEADER)).toBe('ru');
    expect(getLanguage(t.db)).toBe('ru');
    const again = await postCapture(t.app, payload({ thumb: null, url: 'https://example.com/other' }), { 'accept-language': 'en-US' });
    expect(again.headers.get(LANGUAGE_HEADER)).toBe('ru');
  });

  it('пустая база и английский браузер — en', async () => {
    t = makeStack({ language: null });
    const res = await postCapture(t.app, payload({ thumb: null }), { 'accept-language': 'en-US,en;q=0.9' });
    expect(res.headers.get(LANGUAGE_HEADER)).toBe('en');
  });

  it('заголовок есть и у других ответов /api/capture*, а у остального API его нет', async () => {
    t = makeStack({ language: 'en' });
    const bad = await postCapture(t.app, '{not json');
    expect(bad.headers.get(LANGUAGE_HEADER)).toBe('en');
    const ping = await t.app.request(`${HOST}/api/capture/ping`, { headers: { [TOKEN_HEADER]: TOKEN } });
    expect(ping.headers.get(LANGUAGE_HEADER)).toBe('en');
    const ui = await send(t.app, 'GET', '/api/records');
    expect(ui.headers.get(LANGUAGE_HEADER)).toBeNull();
    const denied = await t.app.request(`${HOST}/api/capture`, { method: 'POST', body: '{}' });
    expect(denied.status).toBe(401);
  });
});

describe('язык AI-обработки', () => {
  it('en: английский промпт и подписи; ru: прежний русский', async () => {
    t = makeStack({ language: 'en' });
    t.transport.responder = (req) => okResponse(req, okAnswer({ summary: 'A summary about blackberry jam.', tags: ['jam'] }));
    await saveBookmark(t.app, { url: 'https://example.com/en', discussion: { savedComments: 3, totalComments: 10 } });
    await t.s.drain();
    const [system] = t.transport.systemMessages();
    const [user] = t.transport.userMessages();
    expect(system).toContain('You help sort through saved web pages.');
    expect(system).toContain(KEYWORDS_LINE_EN);
    expect(system).not.toContain('Ты помогаешь');
    expect(user).toContain('Title: Заголовок');
    expect(user).toContain('Site: example.com');
    expect(user).toContain('Page text:');
    expect(user).toContain('Discussion: saved 3 of 10 comments');

    await t.close();
    t = makeStack({ language: 'ru' });
    await saveBookmark(t.app, { url: 'https://example.com/ru', discussion: { savedComments: 3, totalComments: 10 } });
    await t.s.drain();
    expect(t.transport.systemMessages()[0]).toContain('Ты помогаешь разбирать сохранённые веб-страницы.');
    expect(t.transport.systemMessages()[0]).toContain(KEYWORDS_LINE);
    expect(t.transport.userMessages()[0]).toContain('Обсуждение: сохранено 3 из 10 комментариев');
  });

  it('язык берётся в момент запроса: смена между сохранением и обработкой', async () => {
    t = makeStack({ language: 'ru' });
    await saveBookmark(t.app, { url: 'https://example.com/late' });
    await send(t.app, 'PUT', '/api/settings/language', { language: 'en' });
    t.transport.responder = (req) => okResponse(req, okAnswer({ summary: 'A summary about jam.', tags: ['jam'] }));
    await t.s.drain();
    expect(t.transport.systemMessages()[0]).toContain('You help sort through saved web pages.');
  });

  it('en: русский пересказ не принимается, ошибка по-английски', async () => {
    t = makeStack({ language: 'en' });
    await saveBookmark(t.app, { url: 'https://example.com/ru-summary' });
    await t.s.drain();
    const processing = await json<{ errors: { error: string }[] }>(send(t.app, 'GET', '/api/processing'));
    expect(processing.errors[0]!.error).toContain('summary is not in English');
  });

  it('buildMessages и buildKeywordsMessages: lang выбирает версию, по умолчанию русская дословно', () => {
    const input: PromptInput = {
      kind: 'bookmark', host: 'example.com', card: { title: 'T', description: null, siteName: null, pageType: null },
      tabTitle: null, discussion: null, text: 'Body', cardOnly: false, askType: true, knownType: null,
    };
    expect(buildMessages(input)[0]!.content).toBe(systemPrompt(input, 'ru'));
    expect(buildMessages(input, 'en')[0]!.content).toContain('"type" — one of');
    expect(buildMessages(input, 'en')[1]!.content).toContain('Page text:\nBody');
    expect(buildKeywordsMessages(input, 'en')[0]!.content).toContain('You help find saved items.');
    expect(buildKeywordsMessages(input)[0]!.content).toContain('Ты помогаешь искать сохранённые записи.');
    const note: PromptInput = { ...input, kind: 'note', noteSource: 'selection', askType: false, knownType: 'note' };
    expect(buildMessages(note, 'en')[0]!.content).toContain('"title" — what the selected fragment is about');
    expect(buildMessages(note, 'en')[1]!.content).toContain('Note text:');
  });

  it('ошибка AI 401: en — по-английски, ru — как раньше', async () => {
    for (const [language, expected] of [['en', 'AI: key rejected (401)'], ['ru', 'AI: ключ не принят (401)']] as const) {
      t = makeStack({ language });
      const { AiHttpError } = await import('../src/ai/types');
      t.transport.responder = () => {
        throw new AiHttpError(401, '');
      };
      await saveBookmark(t.app, { url: `https://example.com/${language}` });
      await t.s.drain();
      const processing = await json<{ errors: { error: string }[] }>(send(t.app, 'GET', '/api/processing'));
      expect(processing.errors[0]!.error).toBe(expected);
      await t.close();
    }
  });
});

describe('«Спросить AI» и язык', () => {
  const run = async (stack: Stack, question: string): Promise<AskEvent[]> => {
    const events: AskEvent[] = [];
    for await (const e of stack.s.ask.run(question)) events.push(e);
    return events;
  };

  it('en: английский системный промпт и подписи источника; ru: прежние', async () => {
    t = makeStack({ language: 'en' });
    await saveBookmark(t.app);
    await run(t, 'заголовок');
    const req = t.transport.streamRequests[0]!;
    const messages = req.body.messages as { role: string; content: string }[];
    expect(messages[0]!.content).toBe(ASK_SYSTEM_PROMPT_EN);
    expect(messages[1]!.content).toContain('Title: Заголовок');
    expect(messages[1]!.content).toContain('Site: example.com');
    await t.close();

    t = makeStack({ language: 'ru' });
    await saveBookmark(t.app);
    await run(t, 'заголовок');
    const ruMessages = t.transport.streamRequests[0]!.body.messages as { role: string; content: string }[];
    expect(ruMessages[0]!.content).toBe(ASK_SYSTEM_PROMPT);
    expect(ruMessages[1]!.content).toContain('Заголовок: Заголовок');
  });

  it('маркер «ответа нет» распознаётся при любом языке; текст «не найдено» — по языку', async () => {
    for (const [language, marker, text] of [
      ['ru', 'NOT FOUND', 'В базе не найдено.'],
      ['en', 'НЕ НАЙДЕНО', 'Not found in your library.'],
      ['en', 'NOT FOUND', 'Not found in your library.'],
    ] as const) {
      t = makeStack({ language });
      await saveBookmark(t.app);
      t.transport.streamResponder = () => [{ type: 'text', text: marker }, { type: 'done', finishReason: 'stop', model: 'm' }];
      const events = await run(t, 'заголовок');
      expect(events.at(-1)).toMatchObject({ type: 'done', notFound: true, answer: text });
      await t.close();
    }
  });

  it('нет источников: «не найдено» на языке приложения', async () => {
    t = makeStack({ language: 'en', noEmbed: true });
    const events = await run(t, 'рецепт борща на говяжьем бульоне');
    expect(events.at(-1)).toMatchObject({ type: 'done', answer: 'Not found in your library.', notFound: true });
  });
});

describe('словарь сервера', () => {
  const same = (a: unknown, b: unknown, trail: string): void => {
    if (typeof a === 'function') {
      expect(typeof b, trail).toBe('function');
    } else if (typeof a === 'object' && a !== null) {
      expect(Object.keys(b as object).sort(), trail).toEqual(Object.keys(a).sort());
      for (const k of Object.keys(a)) same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${trail}.${k}`);
    } else {
      expect(typeof b, trail).toBe(typeof a);
    }
  };
  const strings = (v: unknown, out: string[] = []): string[] => {
    if (typeof v === 'string') out.push(v);
    else if (typeof v === 'function') out.push(String((v as (...a: never[]) => unknown)(...([1, 'x', 'x'] as never[]))));
    else if (typeof v === 'object' && v !== null) for (const x of Object.values(v)) strings(x, out);
    return out;
  };

  it('у en тот же набор ключей, что у ru; функции на тех же местах', () => {
    same(ru, en, 'm');
  });

  it('в en нет кириллицы, в ru есть русский текст', () => {
    expect(strings(en).filter((s) => /\p{Script=Cyrillic}/u.test(s))).toEqual([]);
    expect(/\p{Script=Cyrillic}/u.test(ru.untitled)).toBe(true);
  });

  it('t() выбирает словарь по языку', () => {
    expect(dict('en')).toBe(en);
    expect(dict('ru')).toBe(ru);
  });

  it('причина недоступности эмбеддингов: en как есть, ru — по-русски', () => {
    expect(embedReasonText('Node is x64: embeddings need Node for arm64', 'ru')).toBe('Node под x64: эмбеддингам нужен Node для arm64');
    expect(embedReasonText('model files missing in /m: a.json, b.onnx', 'ru')).toBe('нет файлов модели в /m: a.json, b.onnx');
    expect(embedReasonText('model failed to load: boom', 'ru')).toBe('модель не загрузилась: boom');
    expect(embedReasonText(en.embedNotConfigured, 'ru')).toBe(ru.embedNotConfigured);
    expect(embedReasonText(en.embedStopped, 'ru')).toBe(ru.embedStopped);
    expect(embedReasonText('model failed to load: boom', 'en')).toBe('model failed to load: boom');
    expect(embedReasonText(null, 'ru')).toBeNull();
    const types: RecordType[] = ['article', 'discussion', 'service', 'tool', 'note', 'other'];
    for (const type of types) expect(en.typeLabels[type]).toBe(type);
  });
});
