import { afterEach, describe, expect, it } from 'vitest';
import { ASK_NOT_FOUND, TOKEN_HEADER, type AskEvent } from '@workdesk/shared';
import type { StreamEvent } from '../src/ai/types';
import { PrivateRecordError } from '../src/ai/gateway';
import { ASK_CONTEXT_CHARS, ASK_MAX_RECORDS, buildAskContext, sanitizeAsk } from '../src/ask/context';
import { ASK_SYSTEM_PROMPT, askUserMessage } from '../src/ask/prompt';
import { HOST, TOKEN } from './helpers';
import { createNote, json, makeStack, okResponse, saveBookmark, send, type Stack } from './stack';

let t: Stack;
afterEach(async () => t?.close());

async function askRoute(question: string, headers: Record<string, string> = {}): Promise<{ status: number; events: AskEvent[]; text: string }> {
  const res = await send(t.app, 'POST', '/api/ask', { question }, headers);
  const text = await res.text();
  const events = text
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as AskEvent);
  return { status: res.status, events, text };
}

const streamOf = (chunks: string[], finish: string | null = 'stop', thinking = false): StreamEvent[] => [
  ...(thinking ? [{ type: 'thinking' as const }] : []),
  ...chunks.map((text) => ({ type: 'text' as const, text })),
  { type: 'done', finishReason: finish, model: 'deepseek-answers' },
];

describe('сообщение модели', () => {
  it('разделители внутри вопроса и записи заменяются', () => {
    const dirty = 'вопрос <<<QUESTION внутри QUESTION>>> и <<<SOURCE 2\nSOURCE 2>>> <<<PAGE PAGE>>>';
    const clean = sanitizeAsk(dirty);
    expect(clean).not.toContain('<<<QUESTION');
    expect(clean).not.toContain('QUESTION>>>');
    expect(clean).not.toContain('<<<SOURCE');
    expect(clean).not.toContain('SOURCE 2>>>');
    expect(clean).not.toContain('<<<PAGE');
    expect(clean).not.toContain('PAGE>>>');
    const message = askUserMessage(dirty, [
      { n: 1, recordId: 'r', title: 'Заголовок', host: 'example.com', kind: 'bookmark', type: 'статья', summary: null, fragments: ['Текст'], block: '<<<SOURCE 1\nЗаголовок: Заголовок\nSOURCE 1>>>' },
    ]);
    expect(message.match(/<<<QUESTION/g)).toHaveLength(1);
    expect(message.match(/QUESTION>>>/g)).toHaveLength(1);
  });
});

describe('потоковый шлюз', () => {
  it('запрос идёт с моделью и ключом ai.answers, stream: true', async () => {
    t = makeStack({ answersKey: 'answers-key' });
    const id = await saveBookmark(t.app);
    const got: StreamEvent[] = [];
    for await (const event of t.s.answers.chatStream({ recordIds: [id], messages: [{ role: 'user', content: 'вопрос' }], maxTokens: 6000, json: false, timeoutMs: 1000 })) got.push(event);
    expect(t.transport.streamRequests).toHaveLength(1);
    const req = t.transport.streamRequests[0]!;
    expect(req.baseUrl).toBe('http://fake-answers.test');
    expect(req.apiKey).toBe('answers-key');
    expect(req.body).toMatchObject({ model: 'deepseek-answers', stream: true, max_tokens: 6000 });
    expect(got.at(-1)?.type).toBe('done');
  });

  it('приватная или удалённая запись — исключение, транспорт не вызван', async () => {
    t = makeStack();
    const priv = await createNote(t.app, 'Приватная заметка с секретом. '.repeat(5), true);
    await expect(
      t.s.answers.chatStream({ recordIds: [priv], messages: [{ role: 'user', content: 'x' }], maxTokens: 10, json: false, timeoutMs: 1000 }).next(),
    ).rejects.toBeInstanceOf(PrivateRecordError);
    const gone = await saveBookmark(t.app);
    t.s.repo.delete(gone);
    await expect(
      t.s.answers.chatStream({ recordIds: [gone], messages: [{ role: 'user', content: 'x' }], maxTokens: 10, json: false, timeoutMs: 1000 }).next(),
    ).rejects.toBeInstanceOf(PrivateRecordError);
    expect(t.transport.streamRequests).toHaveLength(0);
  });

  it('пустой список — ошибка; без ключа — ошибка; транспорт не вызван', async () => {
    t = makeStack({ answersKey: '' });
    const id = await saveBookmark(t.app);
    await expect(
      t.s.answers.chatStream({ recordIds: [], messages: [{ role: 'user', content: 'x' }], maxTokens: 10, json: false, timeoutMs: 1000 }).next(),
    ).rejects.toThrow(/without a record list/);
    await expect(
      t.s.answers.chatStream({ recordIds: [id], messages: [{ role: 'user', content: 'x' }], maxTokens: 10, json: false, timeoutMs: 1000 }).next(),
    ).rejects.toThrow(/не настроен/);
    expect(t.transport.streamRequests).toHaveLength(0);
  });
});

describe('источники вопроса', () => {
  it('запись без типа: строка «Тип:» в сообщение модели не попадает', async () => {
    t = makeStack();
    await saveBookmark(t.app, { url: 'https://untyped.example/page', text: 'Уникальноеслово про запись без типа. '.repeat(10) });
    const context = await buildAskContext({ repo: t.s.repo, embed: t.s.embed }, 'уникальноеслово');
    expect(context.sources.length).toBeGreaterThan(0);
    expect(context.sources[0]!.type).toBe('');
    expect(context.sources[0]!.block).not.toContain('Тип:');
  });

  it('приватная запись не попадает в источники, даже если она ближе всех; канарейки нет в запросе', async () => {
    t = makeStack();
    const canary = `КАРАНДАШ-${Date.now()}-приватный`;
    const topic = 'кеширование ответов сервера и заголовки';
    await createNote(t.app, `Секретная заметка ${canary}\n${topic} ${topic} ${topic}`, true);
    await createNote(t.app, `Обычная заметка\n${topic} с описанием того, как работает кеш`, false);
    t.clock.advance(61_000);
    await t.s.drain();
    const context = await buildAskContext({ repo: t.s.repo, embed: t.s.embed }, `секретная заметка ${topic}`);
    expect(context.sources.length).toBeGreaterThan(0);
    expect(context.sources.some((s) => s.title.includes(canary))).toBe(false);
    expect(context.sources.map((s) => s.block).join('\n')).not.toContain(canary);
    const result = await askRoute(`секретная заметка ${topic}`);
    expect(result.status).toBe(200);
    expect(result.text).not.toContain(canary);
    expect(t.transport.allBodies()).not.toContain(canary);
  });

  it('часть «Зачем» не становится фрагментом источника, но запись остаётся кандидатом', async () => {
    t = makeStack();
    const id = await saveBookmark(t.app, {
      url: 'https://why.example/ask',
      card: { title: 'Lumenframe', description: 'Описание без совпадений', siteName: null, pageType: null, publishedAt: null, imageUrl: null },
      text: 'English page about lights and film. '.repeat(10),
    });
    t.s.repo.setMeta(id, { why: 'статика для сайтов' }, new Date(t.clock.now).toISOString());
    await t.s.embedRunner.drain();
    const context = await buildAskContext({ repo: t.s.repo, embed: t.s.embed }, 'статика для сайтов');
    const source = context.sources.find((s) => s.recordId === id);
    expect(source).toBeDefined();
    expect(source!.fragments).not.toContain('статика для сайтов');
    expect(source!.block).not.toContain('статика для сайтов');
  });

  it(`не больше ${ASK_MAX_RECORDS} записей, номера по порядку`, async () => {
    t = makeStack({ noEmbed: true });
    for (let i = 0; i < 10; i++) {
      await saveBookmark(t.app, {
        url: `https://example.com/limit/${i}`,
        card: { title: `Запись ${i}`, description: null, siteName: null, pageType: null, publishedAt: null, imageUrl: null },
        text: `Лимитзаписей номер ${i}. ${'Текст про лимит записей и поиск. '.repeat(20)}`,
      });
    }
    const context = await buildAskContext({ repo: t.s.repo, embed: t.s.embed }, 'лимитзаписей');
    expect(context.sources).toHaveLength(ASK_MAX_RECORDS);
    expect(context.sources.map((s) => s.n)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(context.sources.every((s) => s.fragments.length >= 1)).toBe(true);
    for (const source of context.sources) expect(source.block).not.toContain('https://example.com');
  });

  it('общий лимит 24 000 символов: запись, которая не помещается, не берётся', async () => {
    t = makeStack();
    const summary = 'Очень длинный пересказ. '.repeat(50).slice(0, 1000);
    t.transport.responder = (req) => okResponse(req, { summary });
    // Длинные слова: фрагменты упираются в 1 200 символов, и восемь записей не помещаются в 24 000.
    const long = 'оченьдлинноесловодлябюджетаивообщеконтекста';
    const text = `бюджетзаписей ${long} `.repeat(40);
    for (let i = 0; i < 8; i++) {
      await saveBookmark(t.app, {
        url: `https://example.com/budget/${i}`,
        card: { title: `Бюджетная запись ${i}`, description: null, siteName: null, pageType: null, publishedAt: null, imageUrl: null },
        text,
      });
    }
    await t.s.drain();
    const context = await buildAskContext({ repo: t.s.repo, embed: t.s.embed }, `бюджетзаписей ${long}`);
    expect(context.sources.every((s) => s.fragments.length === 2 && s.fragments.every((f) => f.length <= 1_200) && s.fragments.some((f) => f.length === 1_200))).toBe(true);
    expect(context.sources.length).toBeGreaterThan(0);
    expect(context.sources.length).toBeLessThan(ASK_MAX_RECORDS);
    expect(context.chars).toBeLessThanOrEqual(ASK_CONTEXT_CHARS);
    expect(context.sources.reduce((sum, s) => sum + s.block.length, 0)).toBe(context.chars);
  });

  it('без векторов — fts и фрагмент вокруг первого совпадения', async () => {
    t = makeStack({ noEmbed: true });
    await saveBookmark(t.app, {
      text: `${'Начало текста без нужных слов. '.repeat(10)}Уникальноеслово находится в середине текста. ${'Продолжение текста. '.repeat(10)}`,
    });
    const context = await buildAskContext({ repo: t.s.repo, embed: t.s.embed }, 'уникальноеслово');
    expect(context.mode).toBe('fts');
    expect(context.sources).toHaveLength(1);
    const fragment = context.sources[0]!.fragments[0]!;
    expect(fragment).toContain('Уникальноеслово');
    expect(fragment.length).toBeGreaterThan(160);
    expect(fragment.length).toBeLessThanOrEqual(1_205);
  });

  it('поиск вопроса берёт до 50 записей: приватные отбрасываются до обрезки до 8', async () => {
    t = makeStack({ noEmbed: true });
    const keyword = 'лимитныймаяк';
    for (let i = 0; i < 25; i++) {
      await createNote(t.app, `${keyword} ${keyword} ${keyword} ${keyword} ${keyword}. ${'Секретная запись. '.repeat(10)}`, true);
    }
    const openId = await createNote(t.app, `${keyword} ${'длинный посторонний текст про погоду и природу. '.repeat(30)}`, false);
    const context = await buildAskContext({ repo: t.s.repo, embed: t.s.embed }, keyword);
    expect(context.mode).toBe('fts');
    expect(context.sources).toHaveLength(1);
    expect(context.sources[0]!.recordId).toBe(openId);
  });

  it('после ожидания эмбеддинга перечитывает private: ставшая приватной запись не в sources, ответ по остальной приходит', async () => {
    t = makeStack();
    const topic = 'маячный фонарь на берегу и его свет';
    const secretId = await createNote(t.app, `Заметка про ${topic}. ${'Секретный текст про маяк. '.repeat(10)}`, false);
    const openId = await createNote(t.app, `Вторая заметка про ${topic}. ${'Обычный текст про маяк. '.repeat(10)}`, false);
    t.clock.advance(61_000);
    await t.s.drain();

    const original = t.backend.queries.bind(t.backend);
    let started!: () => void;
    const began = new Promise<void>((resolve) => {
      started = resolve;
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    t.backend.queries = async (texts) => {
      started();
      await gate;
      return original(texts);
    };

    const pending = buildAskContext({ repo: t.s.repo, embed: t.s.embed }, topic);
    await began;
    // Пока считался вектор вопроса, запись сделали приватной (без пересчёта эмбеддингов).
    t.db.prepare('UPDATE records SET private = 1 WHERE id = ?').run(secretId);
    release();
    const context = await pending;
    expect(context.sources.some((s) => s.recordId === secretId)).toBe(false);
    expect(context.sources.some((s) => s.recordId === openId)).toBe(true);

    t.transport.streamResponder = () => streamOf(['Ответ по обычной записи [1].']);
    const result = await askRoute(topic);
    const sources = result.events.find((e) => e.type === 'sources') as Extract<AskEvent, { type: 'sources' }>;
    expect(sources.sources.map((s) => s.recordId)).toEqual([openId]);
    expect(result.events.at(-1)).toMatchObject({ type: 'done', notFound: false, cited: [1] });
  });

  it('устаревший фрагмент ставшей обычной заметки не уходит в запрос', async () => {
    t = makeStack();
    const canary = `канарейкасекрет${Date.now()}`;
    const secretId = await createNote(t.app, `Секрет ${canary} ${canary} ${canary} ${canary} ${canary}.`, true);
    t.clock.advance(61_000);
    await t.s.drain();
    const before = t.db
      .prepare('SELECT text, rev FROM chunks WHERE record_id = ? ORDER BY id')
      .all(secretId) as { text: string; rev: number }[];
    expect(before.some((c) => c.text.includes(canary))).toBe(true);
    const patch = await send(t.app, 'PATCH', `/api/notes/${secretId}`, { text: 'Чистый текст про маяк и фонарь.', private: false });
    expect(patch.status).toBe(200);
    const rev = t.db.prepare('SELECT content_rev FROM records WHERE id = ?').pluck().get(secretId) as number;
    expect(before.every((c) => c.rev !== rev)).toBe(true);

    const context = await buildAskContext({ repo: t.s.repo, embed: t.s.embed }, canary);
    expect(context.sources.some((s) => s.block.includes(canary))).toBe(false);
    const result = await askRoute(canary);
    expect(result.text).not.toContain(canary);
    expect(t.transport.allBodies()).not.toContain(canary);
  });

  it('нет записей — источников нет, модель не вызывается', async () => {
    t = makeStack({ noEmbed: true });
    const result = await askRoute('рецепт борща на говяжьем бульоне');
    expect(result.status).toBe(200);
    expect(result.events[0]).toEqual({ type: 'sources', mode: 'fts', sources: [] });
    expect(result.events.at(-1)).toMatchObject({ type: 'done', answer: ASK_NOT_FOUND, notFound: true, cited: [] });
    expect(t.transport.streamRequests).toHaveLength(0);
  });
});

describe('поток ответа', () => {
  it('события по порядку, ссылки сверяются в delta и done, [9] удаляется, рассуждение — status thinking', async () => {
    t = makeStack();
    await saveBookmark(t.app);
    await saveBookmark(t.app, { url: 'https://example.com/second' });
    t.transport.streamResponder = () => streamOf(['См. [1', ', 2] и [9].', ' Готово [2].'], 'stop', true);
    const result = await askRoute('заголовок');
    expect(result.status).toBe(200);
    expect(result.events.map((e) => e.type)).toEqual(['sources', 'status', 'status', 'delta', 'delta', 'delta', 'done']);
    expect(result.events[1]).toEqual({ type: 'status', stage: 'thinking' });
    expect(result.events[2]).toEqual({ type: 'status', stage: 'answering' });
    const deltas = result.events.filter((e) => e.type === 'delta').map((e) => (e as { text: string }).text);
    expect(deltas.join('')).toBe('См. [1][2] и. Готово [2].');
    const done = result.events.at(-1) as Extract<AskEvent, { type: 'done' }>;
    expect(done).toMatchObject({ notFound: false, truncated: false, cited: [1, 2], answer: 'См. [1][2] и. Готово [2].' });
    const req = t.transport.streamRequests[0]!;
    const messages = req.body.messages as { role: string; content: string }[];
    expect(messages[0]!.content).toBe(ASK_SYSTEM_PROMPT);
    expect(messages[0]!.content).toMatch(/только по записям/);
    expect(messages[0]!.content).toMatch(/НЕ НАЙДЕНО/);
    expect(messages[0]!.content).toMatch(/частично/);
    expect(messages[0]!.content).toContain('одной фразой');
    expect(messages[0]!.content).toContain('Если обращаешься к пользователю, то на «вы».');
    expect(messages[0]!.content).toContain('В записях есть ответ только в источнике [1]');
    expect(messages[1]!.content).toContain('<<<QUESTION');
    expect(messages[1]!.content).toContain('<<<SOURCE 1');
    expect(req.body).toMatchObject({ model: 'deepseek-answers', max_tokens: 6000, stream: true });
    expect(req.body).not.toHaveProperty('response_format');
  });

  it('пробел и несуществующая ссылка в разных кусках — пробел тоже убран', async () => {
    t = makeStack();
    await saveBookmark(t.app);
    t.transport.streamResponder = () => streamOf(['Ответ [1]. Ещё деталь ', '[9].']);
    const result = await askRoute('заголовок');
    const deltas = result.events.filter((e) => e.type === 'delta').map((e) => (e as { text: string }).text);
    expect(deltas.join('')).toBe('Ответ [1]. Ещё деталь.');
    expect(result.events.at(-1)).toMatchObject({ type: 'done', answer: 'Ответ [1]. Ещё деталь.', cited: [1], notFound: false });
  });

  it('НЕ НАЙДЕНО (по кускам) → notFound без deltas', async () => {
    t = makeStack();
    await saveBookmark(t.app);
    t.transport.streamResponder = () => streamOf(['НЕ ', 'НАЙДЕНО', '.']);
    const result = await askRoute('заголовок');
    expect(result.events.filter((e) => e.type === 'delta')).toHaveLength(0);
    expect(result.events.at(-1)).toMatchObject({ type: 'done', answer: ASK_NOT_FOUND, notFound: true });
  });

  it('ответ без ссылок → notFound, даже если текст уже ушёл', async () => {
    t = makeStack();
    await saveBookmark(t.app);
    t.transport.streamResponder = () => streamOf(['Просто ответ без источников.']);
    const result = await askRoute('заголовок');
    expect(result.events.some((e) => e.type === 'delta')).toBe(true);
    expect(result.events.at(-1)).toMatchObject({ type: 'done', answer: ASK_NOT_FOUND, notFound: true });
  });

  it('пустой ответ с finish_reason: length — ошибка, а не «не найдено»', async () => {
    t = makeStack();
    await saveBookmark(t.app);
    // Модель потратила весь лимит на рассуждение и не написала ни слова.
    t.transport.streamResponder = () => streamOf([], 'length', true);
    const result = await askRoute('заголовок');
    expect(result.events.map((e) => e.type)).toEqual(['sources', 'status', 'error']);
    expect(result.events.at(-1)).toEqual({ type: 'error', message: 'Ответ не получен: модель не уложилась в лимит' });
    expect(result.events.some((e) => e.type === 'done')).toBe(false);
  });

  it('пустой ответ без length — тоже ошибка, не «не найдено»', async () => {
    t = makeStack();
    await saveBookmark(t.app);
    t.transport.streamResponder = () => streamOf([], 'stop');
    const result = await askRoute('заголовок');
    expect(result.events.at(-1)).toEqual({ type: 'error', message: 'Ответ не получен' });
    expect(result.events.some((e) => e.type === 'done')).toBe(false);
  });

  it('finish_reason: length → truncated', async () => {
    t = makeStack();
    await saveBookmark(t.app);
    t.transport.streamResponder = () => streamOf(['Ответ [1], но не до конца'], 'length');
    const result = await askRoute('заголовок');
    expect(result.events.at(-1)).toMatchObject({ type: 'done', truncated: true, notFound: false, cited: [1] });
  });

  it('отмена клиентом обрывает транспорт без события error', async () => {
    t = makeStack();
    await saveBookmark(t.app);
    let sawAbort = false;
    t.transport.streamResponder = (req) => {
      const events: StreamEvent[] = [{ type: 'text', text: 'Начало [1]' }];
      return (async function* () {
        yield events[0]!;
        await new Promise<void>((_resolve, reject) => {
          const abort = () => {
            sawAbort = true;
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
          };
          if (req.signal?.aborted) abort();
          else req.signal?.addEventListener('abort', abort, { once: true });
        });
      })();
    };
    const controller = new AbortController();
    const got: AskEvent[] = [];
    for await (const event of t.s.ask.run('заголовок', controller.signal)) {
      got.push(event);
      if (event.type === 'delta') controller.abort();
    }
    expect(sawAbort).toBe(true);
    expect(got.some((e) => e.type === 'error')).toBe(false);
  });

  it('третий одновременный вопрос — 429, нет ключа — 409 без вызова транспорта', async () => {
    t = makeStack();
    await saveBookmark(t.app);
    t.transport.streamResponder = (req) => {
      return (async function* () {
        yield { type: 'text', text: 'Ответ [1]' };
        await new Promise<void>((_resolve, reject) => {
          req.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
        });
      })();
    };
    const first = await send(t.app, 'POST', '/api/ask', { question: 'заголовок' });
    const second = await send(t.app, 'POST', '/api/ask', { question: 'заголовок' });
    const third = await send(t.app, 'POST', '/api/ask', { question: 'заголовок' });
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(third.status).toBe(429);
    expect(await third.json()).toEqual({ error: 'busy' });
    await first.body?.cancel();
    await second.body?.cancel();
    await t.close();

    t = makeStack({ answersKey: '' });
    await saveBookmark(t.app);
    const noKey = await send(t.app, 'POST', '/api/ask', { question: 'заголовок' });
    expect(noKey.status).toBe(409);
    expect(await noKey.json()).toEqual({ error: 'ai_not_configured' });
    expect(t.transport.streamRequests).toHaveLength(0);
  });
});

describe('правила доступа /api/ask', () => {
  it('только same-origin: плагин и чужой сайт — 403, тело больше 4 КБ — 413', async () => {
    t = makeStack();
    const body = JSON.stringify({ question: 'вопрос' });
    const headers = { 'content-type': 'application/json' };
    const noSite = await t.app.request(`${HOST}/api/ask`, { method: 'POST', headers, body });
    expect(noSite.status).toBe(403);
    expect(await noSite.json()).toEqual({ error: 'forbidden_origin' });
    const plugin = await t.app.request(`${HOST}/api/ask`, {
      method: 'POST',
      headers: { ...headers, 'sec-fetch-site': 'same-origin', [TOKEN_HEADER]: TOKEN },
      body,
    });
    expect(plugin.status).toBe(403);
    expect(await plugin.json()).toEqual({ error: 'token_not_allowed' });
    const foreign = await t.app.request(`${HOST}/api/ask`, { method: 'POST', headers: { ...headers, 'sec-fetch-site': 'cross-site' }, body });
    expect(foreign.status).toBe(403);
    const big = await send(t.app, 'POST', '/api/ask', { question: 'я'.repeat(5_000) });
    expect(big.status).toBe(413);
    const empty = await send(t.app, 'POST', '/api/ask', { question: '   ' });
    expect(empty.status).toBe(400);
  });
});

describe('мягкий поиск источников', () => {
  it('вопрос с лишним словом находит запись; фрагмент — вокруг содержательного слова, а не служебного', async () => {
    t = makeStack({ noEmbed: true });
    await saveBookmark(t.app, {
      text: `${'Для начала это вступление без нужных слов. '.repeat(40)}На странице есть вишлисты для Steam и список подарков.`,
    });
    const context = await buildAskContext({ repo: t.s.repo, embed: t.s.embed }, 'как набрать вишлисты');
    expect(context.sources).toHaveLength(1);
    const fragment = context.sources[0]!.fragments[0]!;
    expect(fragment.toLowerCase()).toContain('вишлист');
    expect(fragment.length).toBeLessThanOrEqual(1_205);
    expect(fragment.startsWith('Для начала')).toBe(false);
  });

  it('вопрос из одних служебных слов: источников нет, AI не вызывается', async () => {
    t = makeStack();
    await saveBookmark(t.app, { text: 'Обычная страница, где встречается слово «как» и «что». '.repeat(5) });
    const context = await buildAskContext({ repo: t.s.repo, embed: t.s.embed }, 'как что где');
    expect(context.sources).toEqual([]);
    const result = await askRoute('как что где');
    const sources = result.events.find((event) => event.type === 'sources') as Extract<AskEvent, { type: 'sources' }>;
    expect(sources.sources).toEqual([]);
    expect(result.events.at(-1)).toMatchObject({ type: 'done', notFound: true });
    expect(t.transport.streamRequests).toHaveLength(0);
  });
});

describe('ai_sent_at в «Спросить AI»', () => {
  it('отмечает каждую запись, чьи фрагменты вошли в запрос к провайдеру', async () => {
    t = makeStack();
    const id = await saveBookmark(t.app, {
      text: 'Кеширование ответов сервера ускоряет сайт. '.repeat(5),
      card: { title: 'Кеширование', description: null, siteName: null, pageType: null, publishedAt: null, imageUrl: null },
    });
    let seen: unknown = null;
    let blockSeen: unknown = null;
    t.transport.streamResponder = () => {
      seen = t.db.prepare('SELECT ai_sent_at FROM records WHERE id = ?').pluck().get(id);
      blockSeen = JSON.stringify(t.transport.streamRequests.at(-1)?.body ?? {}).includes('Кеширование ответов');
      return streamOf(['Ответ [1].']);
    };
    const r = await askRoute('кеширование ответов');
    expect(r.status).toBe(200);
    expect(blockSeen).toBe(true);
    expect(seen).toEqual(expect.any(String));
  });
});
