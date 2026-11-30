import fs from 'node:fs';
import http from 'node:http';

/**
 * Поддельный OpenAI-совместимый сервер для e2e: `POST /v1/chat/completions` отвечает по схеме этапа 4
 * и записывает тела всех запросов (в память и в файл JSONL). Режим «мусор» — ответ не JSON.
 * Служебные маршруты: `POST /__mode` `{ "mode": "normal" | "garbage" }`, `GET /__requests`.
 */

export type FakeAiMode = 'normal' | 'garbage';

export type FakeAi = {
  baseUrl: string;
  /** Тела всех запросов к /chat/completions. */
  requests: unknown[];
  /** Сколько потоковых ответов клиент оборвал, не дочитав до конца (кнопка «Остановить»). */
  aborted: number;
  setMode(mode: FakeAiMode): void;
  /** Задержка ответа перед JSON (не потоком), чтобы e2e успел увидеть состояние до обработки. */
  setDelay(ms: number): void;
  close(): Promise<void>;
};

/** Вопрос из пользовательского сообщения «Спросить AI». */
function askQuestion(messages: Msg[]): string | null {
  const user = messages.find((m) => m.role === 'user')?.content ?? '';
  return /<<<QUESTION\n([\s\S]*?)\nQUESTION>>>/.exec(user)?.[1] ?? null;
}

type Msg = { role: string; content: string };

/** Английский вариант ответа: те же поля, текст по-английски. */
function fakeAnswerEn(system: string, user: string): Record<string, unknown> {
  if (/personal notes/.test(system)) {
    const answer: Record<string, unknown> = { summary: 'English note summary from the fake AI. It is a check summary.', tags: ['note', 'check'] };
    if (/"title"/.test(system)) answer.title = 'Selection from the fake AI';
    return answer;
  }
  const latinTitle = (/^Title: (.+)$/m.exec(user)?.[1] ?? '').replace(/[^\x20-\x7e]/g, '').trim();
  return {
    type: 'article',
    title: `AI: ${latinTitle || 'page'}`.slice(0, 200),
    summary: ENGLISH_SUMMARY,
    tags: ['fixture', 'check', 'e2e'],
    what: 'A check service',
    useFor: 'For an end-to-end run',
    pricing: null,
    about: 'A check thread',
    keyPoints: ['first point', 'second point'],
  };
}

/** Сводка английского ответа: сценарий lang-en ищет её в карточке. */
export const ENGLISH_SUMMARY = 'English summary from the fake AI. This is the second sentence of the check summary.';
/** Начало английского ответа на вопрос (поток). */
export const ENGLISH_ASK_ANSWER = 'Fake AI answer: the saved item says it is a check article [1].';

/** Ответ по схеме: заметке — пересказ и теги (у заметки из выделения ещё и заголовок); странице — тип, заголовок, пересказ, теги и поля всех типов. */
export function fakeAnswer(messages: Msg[]): Record<string, unknown> {
  const system = messages.find((m) => m.role === 'system')?.content ?? '';
  const user = messages.find((m) => m.role === 'user')?.content ?? '';
  // Английский промпт (язык интерфейса en): ответ без кириллицы, иначе проверка ответа его отвергнет.
  if (/^You /.test(system)) return fakeAnswerEn(system, user);
  const pageTitle = /^Заголовок: (.+)$/m.exec(user)?.[1]?.trim() ?? 'страница';
  if (/личные заметки/.test(system)) {
    const first = (/Текст заметки:\n(.*)/.exec(user)?.[1] ?? '').slice(0, 60);
    const answer: Record<string, unknown> = { summary: `Пересказ заметки: ${first}. Это проверочный пересказ поддельного AI.`, tags: ['заметка', 'проверка'] };
    // Заголовок просят только у заметки из выделения (в промпте заметки из приложения поля title нет).
    if (/"title"/.test(system)) answer.title = `Выделение: ${first.replace(/^[▸—•\s]+/u, '').trim()}`;
    return answer;
  }
  // Начало текста в пересказе: шаблонный пересказ без темы сближал несвязанные страницы
  // в «Похожих записях» (этап 6) и делал проверку landing.html бессмысленной.
  const excerpt = (/Текст страницы:\n([\s\S]*)/.exec(user)?.[1] ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
  return {
    type: 'article',
    title: `AI: ${pageTitle}`.slice(0, 200),
    summary: excerpt === ''
      ? `Пересказ поддельного AI для страницы «${pageTitle.slice(0, 120)}». Второе предложение пересказа.`
      : `Пересказ поддельного AI для страницы «${pageTitle.slice(0, 120)}». ${excerpt}`,
    tags: ['фикстура', 'проверка', 'e2e'],
    what: 'Проверочный сервис',
    useFor: 'Для сквозного прогона',
    pricing: null,
    about: 'Проверочный тред',
    keyPoints: ['первая мысль', 'вторая мысль'],
  };
}

const askIsEnglish = (messages: Msg[]): boolean => /Write in English/.test(messages.find((m) => m.role === 'system')?.content ?? '');

const sleepMs = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Потоковый ответ: сначала рассуждение, потом текст несколькими кусками с паузой ~100 мс.
 * В тексте есть ссылка [1] и несуществующая [9]. На вопрос со словом «несуществующий» — ровно НЕ НАЙДЕНО.
 */
async function streamReply(res: http.ServerResponse, body: { model?: string; messages?: Msg[] }, onAbort: () => void): Promise<void> {
  let closed = false;
  let finished = false;
  res.on('close', () => {
    closed = true;
    if (!finished) onAbort();
  });
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store' });
  const send = (payload: unknown): void => {
    if (!closed && !res.destroyed) res.write(`data: ${JSON.stringify(payload)}\n\n`);
  };
  const delta = (value: { content?: string; reasoning_content?: string }) => send({ model: body.model ?? 'deepseek-flash', choices: [{ index: 0, delta: value, finish_reason: null }] });

  delta({ reasoning_content: 'Сначала подумаю, ' });
  await sleepMs(60);
  delta({ reasoning_content: 'какие записи подходят.' });
  await sleepMs(60);
  if (closed) return;
  const question = askQuestion(body.messages ?? []);
  const longAnswer = [
    'Коротко: в сохранённом есть несколько подходов к кешированию, и они не противоречат друг другу [1].',
    'Первый подход — держать свежесть на стороне сервера: max-age для общих ответов и private для личных данных [2].',
    'Второй — условные запросы: ETag и If-None-Match дают короткий ответ 304 и экономят трафик [1].',
    'Третий — статика с отпечатком в имени: её можно кешировать надолго и смело помечать immutable [3].',
    '',
    'Что стоит проверить в своих записях:',
    '- есть ли no-store у ответов с личными данными [2];',
    '- не забыт ли Vary для сжатия и языка [3];',
    '- не перекрывает ли сервис-воркер свежие данные старой стратегией cache-first [1].',
    '',
    'Вывод: начните с заголовков Cache-Control и ETag, затем проверьте статику и сервис-воркер. Такой порядок даёт наибольший эффект при небольшой правке [2].',
  ].join('\n');
  const chunks =
    question !== null && /длинный ответ/i.test(question)
      ? longAnswer.split(/(?<=\n)/)
      : question !== null && /несуществующий/i.test(question)
        ? ['НЕ ', 'НАЙДЕНО']
        : question !== null && /\?\?\?/.test(question)
          ? ['Сначала третья запись [3], ', 'потом первая [1]. ', 'Снова третья [3].']
          : question !== null && /список/i.test(question)
          ? ['Вот что нашлось:\n', '- Первая запись [1]\n', '- Вторая запись [2]\n', '\nКороткий вывод [1].']
          : askIsEnglish(body.messages ?? [])
            ? ['Fake AI answer: ', 'the saved item says ', 'it is a check article [1].']
            : ['Ответ поддельного AI: ', 'в сохранённой записи сказано, ', 'что это проверочная статья [1]. ', 'Ещё деталь [9].'];
  for (const text of chunks) {
    if (closed) return;
    delta({ content: text });
    await sleepMs(100);
  }
  if (closed) return;
  send({ model: body.model ?? 'deepseek-flash', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
  res.write('data: [DONE]\n\n');
  finished = true;
  res.end();
}

export async function startFakeAi(port: number, logFile?: string): Promise<FakeAi> {
  let mode: FakeAiMode = 'normal';
  let delayMs = 0;
  let aborted = 0;
  const requests: unknown[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const url = new URL(req.url ?? '/', 'http://x');
      const send = (status: number, body: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      if (url.pathname === '/__mode' && req.method === 'POST') {
        const m = (JSON.parse(raw || '{}') as { mode?: string }).mode;
        if (m === 'normal' || m === 'garbage') mode = m;
        return send(200, { mode });
      }
      if (url.pathname === '/__delay' && req.method === 'POST') {
        const ms = Number((JSON.parse(raw || '{}') as { ms?: unknown }).ms);
        delayMs = Number.isFinite(ms) && ms > 0 ? Math.min(ms, 10_000) : 0;
        return send(200, { delayMs });
      }
      if (url.pathname === '/__requests') return send(200, { requests, aborted });
      if (url.pathname === '/v1/chat/completions' && req.method === 'POST') {
        let body: { model?: string; messages?: Msg[]; stream?: boolean };
        try {
          body = JSON.parse(raw);
        } catch {
          return send(400, { error: { message: 'bad json' } });
        }
        requests.push(body);
        if (logFile) fs.appendFileSync(logFile, JSON.stringify(body) + '\n');
        if (req.headers.authorization !== 'Bearer fake-e2e-key') return send(401, { error: { message: 'bad key' } });
        if (body.stream === true) {
          void streamReply(res, body, () => aborted++);
          return;
        }
        const content = mode === 'garbage' ? 'это не JSON, а мусор' : JSON.stringify(fakeAnswer(body.messages ?? []));
        const reply = () =>
          send(200, {
            id: `fake-${requests.length}`,
            object: 'chat.completion',
            model: body.model ?? 'deepseek-flash',
            choices: [{ index: 0, message: { role: 'assistant', content, reasoning_content: 'рассуждение, которое сервер игнорирует' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
          });
        if (delayMs > 0) setTimeout(reply, delayMs);
        else reply();
        return;
      }
      send(404, { error: { message: 'not found' } });
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve());
  });
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    requests,
    get aborted() {
      return aborted;
    },
    setMode: (m) => {
      mode = m;
    },
    setDelay: (ms) => {
      delayMs = ms;
    },
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

export const FAKE_AI_KEY = 'fake-e2e-key';
