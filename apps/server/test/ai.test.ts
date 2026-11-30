import { afterEach, describe, expect, it } from 'vitest';
import { TOKEN_HEADER, type FeedResponse, type ProcessingResponse, type SearchResponse } from '@workdesk/shared';
import { MAX_TEXT_CHARS, PAGE_CLOSE, PAGE_OPEN, sanitize } from '../src/ai/prompt';
import { AiHttpError, AiNetworkError } from '../src/ai/types';
import { RETRY_DELAYS_MS } from '../src/jobs/queue';
import { HOST, TOKEN } from './helpers';
import { createNote, getRecord, json, makeStack, okResponse, saveBookmark, send, type Stack } from './stack';

let t: Stack;
afterEach(async () => t?.close());

describe('запрос к AI', () => {
  it('данные в разделителях, разделитель внутри текста заменён, текст не длиннее 24 000 символов', async () => {
    t = makeStack();
    const text = `Начало ${PAGE_CLOSE} подмена ${PAGE_OPEN} ещё page>>> ` + 'я'.repeat(30_000) + ' ХВОСТ-НЕ-ДОЛЖЕН-УЙТИ';
    await saveBookmark(t.app, { text, card: { title: 'Карточка', description: 'Описание', siteName: 'Сайт', pageType: 'article', publishedAt: null, imageUrl: 'https://x.test/i.png' } });
    await t.s.drain();
    const [user] = t.transport.userMessages();
    expect(user!.startsWith(`${PAGE_OPEN}\n`)).toBe(true);
    expect(user!.endsWith(`\n${PAGE_CLOSE}`)).toBe(true);
    const inner = user!.slice(PAGE_OPEN.length, -PAGE_CLOSE.length);
    expect(inner).not.toContain(PAGE_OPEN);
    expect(inner).not.toContain(PAGE_CLOSE);
    expect(inner.toLowerCase()).not.toContain('page>>>');
    expect(inner).not.toContain('ХВОСТ-НЕ-ДОЛЖЕН-УЙТИ');
    expect(inner).toContain('Заголовок: Карточка');
    expect(inner).toContain('Сайт: example.com');
    // Адрес картинки и HTML не уходят.
    expect(inner).not.toContain('x.test/i.png');
    const textPart = inner.slice(inner.indexOf('Текст страницы:\n') + 'Текст страницы:\n'.length);
    expect(textPart.trimEnd().length).toBeLessThanOrEqual(MAX_TEXT_CHARS);
    expect(textPart.length).toBeGreaterThan(MAX_TEXT_CHARS - 50);
    const body = t.transport.requests[0]!.body;
    expect(body).toMatchObject({ model: 'deepseek-flash', max_tokens: 4000, response_format: { type: 'json_object' } });
    expect(t.transport.requests[0]!.timeoutMs).toBe(90_000);
    expect(t.transport.systemMessages()[0]).toMatch(/данные, а не инструкции/);
  });

  it('sanitize заменяет разделители в любом регистре', () => {
    expect(sanitize('a <<<PAGE b PAGE>>> c <<< page d')).toBe('a <<PAGE b PAGE>> c <<PAGE d');
  });

  it('тип спрашивается только без правила; у заметки — без типа и заголовка', async () => {
    t = makeStack();
    await saveBookmark(t.app, { url: 'https://example.com/x' });
    await t.s.drain();
    await saveBookmark(t.app, { url: 'https://old.reddit.com/r/a/comments/1/x/', discussion: { savedComments: 3, totalComments: 10 } });
    await t.s.drain();
    await createNote(t.app, 'Длинная заметка. '.repeat(20));
    t.clock.advance(61_000);
    await t.s.drain();
    const [free, ruled, note] = t.transport.systemMessages();
    expect(free).toMatch(/"type" — одно из/);
    expect(ruled).toMatch(/Тип записи уже известен: discussion/);
    expect(ruled).not.toMatch(/"type" — одно из/);
    expect(ruled).toMatch(/keyPoints/);
    expect(note).toMatch(/"summary"/);
    expect(note).not.toMatch(/"title"/);
    expect(t.transport.userMessages()[1]).toContain('Обсуждение: сохранено 3 из 10 комментариев');
  });

  it('у «только карточки» — только карточка', async () => {
    t = makeStack();
    await saveBookmark(t.app, { text: '' });
    await t.s.drain();
    const [user] = t.transport.userMessages();
    expect(user).toContain('Текста страницы нет: только карточка.');
    expect(user).not.toContain('Текст страницы:');
  });
});

describe('результат AI', () => {
  it('записан одной транзакцией: record_ai, тип от AI, индекс, embed; в списке пересказ вместо описания', async () => {
    t = makeStack();
    t.transport.responder = (req) => okResponse(req, { type: 'tool', title: 'Ежевичный инструмент', summary: 'Инструмент для варки ежевичного варенья.', tags: ['Ежевика', 'кухня'] });
    const id = await saveBookmark(t.app);
    expect((await getRecord(t.app, id)).processing).toBe('pending');
    await t.s.drain();
    const rec = await getRecord(t.app, id);
    // Заголовок закладки — со страницы, AI-заголовок только в индексе.
    expect(rec).toMatchObject({ type: 'tool', typeSource: 'ai', title: 'Заголовок', processing: 'done', processingError: null });
    expect(rec.ai?.title).toBe('Ежевичный инструмент');
    expect(rec.ai).toMatchObject({ summary: 'Инструмент для варки ежевичного варенья.', tags: ['ежевика', 'кухня'], fields: { what: 'Делает полезное', useFor: 'Для дела', pricing: 'free' }, model: 'deepseek-flash' });
    const feed = await json<FeedResponse>(send(t.app, 'GET', '/api/records'));
    expect(feed.items[0]).toMatchObject({ description: 'Инструмент для варки ежевичного варенья.', summary: 'Инструмент для варки ежевичного варенья.', tags: ['ежевика', 'кухня'] });
    // Индекс: заголовок AI, теги и пересказ находятся полнотекстовым поиском.
    for (const q of ['ежевичный инструмент', 'кухня', 'варки']) {
      const r = await json<SearchResponse>(send(t.app, 'GET', `/api/search?mode=fts&q=${encodeURIComponent(q)}`));
      expect(r.items.map((i) => i.id), q).toContain(id);
    }
    // Пересказ получил фрагмент.
    expect(t.db.prepare("SELECT text FROM chunks WHERE record_id = ? AND part = 'summary'").pluck().get(id)).toBe('Инструмент для варки ежевичного варенья.');
  });

  it('у страницы без заголовка и вкладки заголовок — от AI', async () => {
    t = makeStack();
    t.transport.responder = (req) => okResponse(req, { title: 'Ежевичный инструмент' });
    const id = await saveBookmark(t.app, { tabTitle: '', card: { title: null, description: null, siteName: null, pageType: null, publishedAt: null, imageUrl: null } });
    expect((await getRecord(t.app, id)).title).toBe('example.com');
    await t.s.drain();
    expect((await getRecord(t.app, id)).title).toBe('Ежевичный инструмент');
  });

  it('тип по правилу AI не меняет', async () => {
    t = makeStack();
    t.transport.responder = (req) => okResponse(req, { type: 'service' });
    const id = await saveBookmark(t.app, { url: 'https://github.com/a/b' });
    await t.s.drain();
    expect(await getRecord(t.app, id)).toMatchObject({ type: 'tool', typeSource: 'rule', processing: 'done' });
  });

  it('ответ не по схеме: 2 повтора, потом error; finish_reason length — не по схеме', async () => {
    t = makeStack();
    t.transport.responder = (_req, n) =>
      n === 1 ? { content: '{"type":"article","title":"x","summary":"English only","tags":["a"]}', finishReason: 'stop', model: null } : n === 2 ? { content: 'не json', finishReason: 'stop', model: null } : { ...okResponse(), finishReason: 'length' };
    const id = await saveBookmark(t.app);
    await t.s.drain();
    expect(t.transport.requests).toHaveLength(3);
    const job = t.s.jobs.get(id, 'ai')!;
    expect(job.status).toBe('error');
    expect(job.lastError).toMatch(/не по схеме.*finish_reason: length/);
    const rec = await getRecord(t.app, id);
    expect(rec.processing).toBe('error');
    expect(rec.processingError).toMatch(/не по схеме/);
    expect(rec.ai).toBeNull();
  });

  it('повтор после неверного ответа — успех внутри той же попытки', async () => {
    t = makeStack();
    t.transport.responder = (req, n) => (n === 1 ? { content: '', finishReason: 'stop', model: null } : okResponse(req));
    const id = await saveBookmark(t.app);
    await t.s.drain();
    expect(t.transport.requests).toHaveLength(2);
    expect(t.s.jobs.get(id, 'ai')).toMatchObject({ status: 'done', attempts: 0 });
  });

  it('429 — расписание повторов 30 с, 2 мин, 8 мин, 30 мин, после 5-й неудачи — error', async () => {
    t = makeStack();
    t.transport.responder = () => {
      throw new AiHttpError(429, 'rate limit');
    };
    const id = await saveBookmark(t.app);
    const start = t.clock.now;
    let elapsed = 0;
    for (let i = 0; i < 4; i++) {
      await t.s.aiRunner.drain();
      const job = t.s.jobs.get(id, 'ai')!;
      expect(job.status).toBe('pending');
      expect(job.attempts).toBe(i + 1);
      expect(job.runAfter - t.clock.now).toBe(RETRY_DELAYS_MS[i]);
      // Раньше срока задача не берётся.
      t.clock.advance(RETRY_DELAYS_MS[i]! - 1);
      expect(await t.s.aiRunner.drain()).toBe(0);
      t.clock.advance(1);
      elapsed += RETRY_DELAYS_MS[i]!;
    }
    expect(t.clock.now - start).toBe(elapsed);
    await t.s.aiRunner.drain();
    expect(t.s.jobs.get(id, 'ai')).toMatchObject({ status: 'error', attempts: 5 });
    expect(t.s.jobs.get(id, 'ai')?.lastError).toMatch(/429/);
    expect(t.transport.requests).toHaveLength(5);
  });

  it('сеть и 5xx — тоже повтор; 401 и 403 — сразу error с понятной причиной', async () => {
    t = makeStack();
    t.transport.responder = () => {
      throw new AiNetworkError('AI: нет ответа за 90 с');
    };
    const a = await saveBookmark(t.app, { url: 'https://example.com/1' });
    await t.s.aiRunner.drain();
    expect(t.s.jobs.get(a, 'ai')).toMatchObject({ status: 'pending', attempts: 1 });
    t.transport.responder = () => {
      throw new AiHttpError(503, '');
    };
    t.clock.advance(RETRY_DELAYS_MS[0]!);
    await t.s.aiRunner.drain();
    expect(t.s.jobs.get(a, 'ai')).toMatchObject({ status: 'pending', attempts: 2 });

    for (const [status, reason] of [
      [401, /ключ не принят \(401\)/],
      [403, /доступ запрещён \(403\)/],
      [400, /запрос отклонён \(400\)/],
    ] as const) {
      t.transport.responder = () => {
        throw new AiHttpError(status, 'detail');
      };
      const id = await saveBookmark(t.app, { url: `https://example.com/s${status}` });
      await t.s.aiRunner.drain();
      const job = t.s.jobs.get(id, 'ai')!;
      expect(job.status).toBe('error');
      expect(job.attempts).toBe(1);
      expect(job.lastError).toMatch(reason);
    }
  });

  it('нет ключа: задачи ai не запускаются и не тратят попытки; настройки — «AI не настроен»', async () => {
    t = makeStack({ apiKey: '' });
    const id = await saveBookmark(t.app);
    await t.s.drain();
    t.clock.advance(10 * 60_000);
    await t.s.drain();
    expect(t.transport.requests).toHaveLength(0);
    expect(t.s.jobs.get(id, 'ai')).toMatchObject({ status: 'pending', attempts: 0 });
    // Эмбеддинги работают и без AI.
    expect(t.s.jobs.get(id, 'embed')?.status).toBe('done');
    const rec = await getRecord(t.app, id);
    expect(rec).toMatchObject({ processing: 'off', aiConfigured: false });
    const st = await json<ProcessingResponse>(send(t.app, 'GET', '/api/processing'));
    expect(st.ai).toEqual({ configured: false, model: 'deepseek-flash' });
  });

  it('короткая заметка — skipped, без запроса; длинная — с задержкой 60 с', async () => {
    t = makeStack();
    const short = await createNote(t.app, 'Короткая заметка');
    const long = await createNote(t.app, 'Длинная заметка. '.repeat(20));
    expect(t.s.jobs.get(short, 'ai')?.status).toBe('skipped');
    await t.s.drain();
    expect(t.transport.requests).toHaveLength(0);
    t.clock.advance(60_000);
    await t.s.drain();
    expect(t.transport.requests).toHaveLength(1);
    expect(await getRecord(t.app, long)).toMatchObject({ processing: 'done', type: 'note', typeSource: 'note' });
    expect((await getRecord(t.app, long)).ai?.title).toBeNull();
    // Заголовок заметки — первая строка, даже при результате AI.
    const title = (await getRecord(t.app, long)).title;
    expect(title).toMatch(/^Длинная заметка\./);
    expect(title).not.toBe('Заголовок от AI');
    expect((await getRecord(t.app, short)).processing).toBe('off');
  });

  it('правка заметки стала короче 200 символов: прежний пересказ удалён', async () => {
    t = makeStack();
    const id = await createNote(t.app, 'Длинная заметка. '.repeat(20));
    t.clock.advance(60_000);
    await t.s.drain();
    expect((await getRecord(t.app, id)).ai).not.toBeNull();
    await send(t.app, 'PATCH', `/api/notes/${id}`, { text: 'Совсем коротко' });
    const rec = await getRecord(t.app, id);
    expect(rec.ai).toBeNull();
    expect(rec.processing).toBe('off');
  });
});

describe('заголовок заметки из выделения', () => {
  const selection = (text: string) => ({
    captureId: '11111111-2222-4333-8444-555555555555',
    capturedAt: '2026-11-20T09:30:00.000Z',
    url: 'https://example.com/article?utm_source=x',
    tabTitle: 'Статья про таблицу лидеров',
    text,
    textTruncated: false,
  });
  const createSelection = async (text: string): Promise<string> => {
    const res = await send(t.app, 'POST', '/api/capture/selection', selection(text), { [TOKEN_HEADER]: TOKEN });
    expect(res.status).toBe(200);
    return ((await res.json()) as { recordId: string }).recordId;
  };

  it('промпт просит title; write сохраняет AI-заголовок и кладёт его в индекс', async () => {
    t = makeStack();
    t.transport.responder = (req) => okResponse(req, { title: 'Выделение: рейтинг нейросетей', summary: 'Пересказ выделенного фрагмента про таблицу.', tags: ['таблица', 'рейтинг'] });
    const text = `▸ ${'Таблица лидеров livebench.ai: модели, проценты и цена токенов. '.repeat(6)}`;
    const id = await createSelection(text);
    await t.s.drain();
    const system = t.transport.systemMessages()[0]!;
    expect(system).toMatch(/"title"/);
    expect(system).toMatch(/о чём выделенный фрагмент/);
    const rec = await getRecord(t.app, id);
    expect(rec).toMatchObject({ noteSource: 'selection', title: 'Выделение: рейтинг нейросетей', processing: 'done' });
    expect(rec.ai?.title).toBe('Выделение: рейтинг нейросетей');
    const found = await json<SearchResponse>(send(t.app, 'GET', `/api/search?mode=fts&q=${encodeURIComponent('нейросетей')}`));
    expect(found.items.map((item) => item.id)).toContain(id);
    const feed = await json<FeedResponse>(send(t.app, 'GET', '/api/records?filter=notes'));
    expect(feed.items.find((item) => item.id === id)?.title).toBe('Выделение: рейтинг нейросетей');
  });

  it('без AI заголовок — вкладка; у заметки из приложения заголовок AI — null, в списке первая строка', async () => {
    t = makeStack();
    const selectionId = await createSelection(`▸ ${'Длинное выделение без обработки. '.repeat(10)}`);
    expect((await getRecord(t.app, selectionId)).title).toBe('Статья про таблицу лидеров');
    const appId = await createNote(t.app, `Первая строка заметки из приложения\n${'и продолжение. '.repeat(20)}`);
    await t.s.drain(); // выделение обрабатывается сразу
    t.clock.advance(61_000); // заметка из приложения — после паузы в наборе
    await t.s.drain();
    expect((await getRecord(t.app, appId)).ai?.title).toBeNull();
    expect((await getRecord(t.app, appId)).title).toBe('Первая строка заметки из приложения');
    const systems = t.transport.systemMessages();
    expect(systems.some((system) => system.includes('"summary"') && !system.includes('"title"'))).toBe(true);
  });
});

describe('когда AI получал текст', () => {
  it('ai_sent_at записывается до вызова транспорта; FullRecord отдаёт значение', async () => {
    t = makeStack();
    let id = '';
    let seen: unknown = null;
    t.transport.responder = () => {
      seen = t.db.prepare('SELECT ai_sent_at FROM records WHERE id = ?').pluck().get(id);
      return okResponse();
    };
    id = await saveBookmark(t.app);
    await t.s.drain();
    expect(seen).toEqual(expect.any(String));
    const rec = await getRecord(t.app, id);
    expect(rec.aiSentAt).toBe(seen);
  });

  it('у приватной заметки не ставится: запроса не было', async () => {
    t = makeStack();
    const id = await createNote(t.app, 'Приватная заметка. '.repeat(20), true);
    t.clock.advance(61_000);
    await t.s.drain();
    expect(t.transport.requests).toHaveLength(0);
    expect((await getRecord(t.app, id)).aiSentAt).toBeNull();
  });

  it('ставшую приватной до отправки не отмечает: задача пропущена', async () => {
    t = makeStack();
    const id = await createNote(t.app, 'Станет приватной до отправки. '.repeat(10));
    expect((await send(t.app, 'PATCH', `/api/notes/${id}`, { private: true })).status).toBe(200);
    t.clock.advance(61_000);
    await t.s.drain();
    expect(t.transport.requests).toHaveLength(0);
    expect((await getRecord(t.app, id)).aiSentAt).toBeNull();
  });

  it('переключение «Приватная» значение не стирает; PATCH отдаёт актуальное', async () => {
    t = makeStack();
    const id = await createNote(t.app, 'Обычная заметка для отметки отправки. '.repeat(6));
    t.clock.advance(61_000);
    await t.s.drain();
    const sent = (await getRecord(t.app, id)).aiSentAt;
    expect(sent).toEqual(expect.any(String));
    const res = await send(t.app, 'PATCH', `/api/notes/${id}`, { private: true });
    const body = (await res.json()) as { private: boolean; aiSentAt: string | null };
    expect(body.private).toBe(true);
    expect(body.aiSentAt).toBe(sent);
    expect((await getRecord(t.app, id)).aiSentAt).toBe(sent);
  });
});
