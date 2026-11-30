import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createStreamTransport, fetchTransport, redactKey } from '../src/ai/transport';
import { AiHttpError, AiNetworkError, type StreamEvent } from '../src/ai/types';
import { bindTestLanguage } from './stack';

beforeAll(() => bindTestLanguage('ru'));

/** HTTP-транспорт против локального сервера: перенаправления не выполняются, ключ не попадает в текст ошибки. */

const KEY = 'sk-test0123456789abcdef';
const servers: http.Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
});

async function serve(handler: http.RequestListener): Promise<string> {
  const server = http.createServer(handler);
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const request = (baseUrl: string) => ({ baseUrl, apiKey: KEY, body: { model: 'm', messages: [] }, timeoutMs: 5_000 });

describe('транспорт AI', () => {
  it('перенаправление не выполняется: тело не уходит на другой адрес', async () => {
    let hits = 0;
    const target = await serve((_req, res) => {
      hits += 1;
      res.end('{}');
    });
    const base = await serve((_req, res) => {
      res.writeHead(307, { location: `${target}/chat/completions` });
      res.end();
    });
    await expect(fetchTransport(request(base))).rejects.toBeInstanceOf(AiNetworkError);
    expect(hits).toBe(0);
  });

  it('ключ из ответа провайдера вырезается из текста ошибки', async () => {
    const base = await serve((_req, res) => {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: `Incorrect API key provided: ${KEY}` } }));
    });
    const err = await fetchTransport(request(base)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AiHttpError);
    expect((err as Error).message).not.toContain(KEY);
    expect((err as Error).message).toContain('***');
  });

  it('redactKey: сам ключ и строки вида sk-…', () => {
    expect(redactKey(`key ${KEY} end`, KEY)).toBe('key *** end');
    expect(redactKey('other sk-abcdefgh12345678 key', KEY)).toBe('other sk-*** key');
    expect(redactKey('нет ключа', '')).toBe('нет ключа');
  });
});

const SSE = (obj: unknown): string => `data: ${JSON.stringify(obj)}\n\n`;

async function collect(stream: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> {
  const out: StreamEvent[] = [];
  for await (const event of stream) out.push(event);
  return out;
}

describe('потоковый транспорт AI', () => {
  const request = (baseUrl: string) => ({ baseUrl, apiKey: KEY, body: { model: 'm', messages: [], stream: true }, timeoutMs: 5_000 });

  it('куски текста, рассуждение не в тексте, разрезанная SSE-строка, [DONE], finish_reason: length', async () => {
    const base = await serve((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(SSE({ model: 'deepseek-answers', choices: [{ delta: { reasoning_content: 'думаю' }, finish_reason: null }] }));
      const line = SSE({ choices: [{ delta: { content: 'Привет, ' }, finish_reason: null }] });
      res.write(line.slice(0, 20));
      setTimeout(() => {
        res.write(line.slice(20));
        res.write(SSE({ choices: [{ delta: { content: '[1].' }, finish_reason: null }] }));
        res.write(SSE({ choices: [{ delta: {}, finish_reason: 'length' }] }));
        res.end('data: [DONE]\n\n');
      }, 20);
    });
    const events = await collect(createStreamTransport({ idleMs: 2_000 })(request(base)));
    expect(events).toEqual([
      { type: 'thinking' },
      { type: 'text', text: 'Привет, ' },
      { type: 'text', text: '[1].' },
      { type: 'done', finishReason: 'length', model: 'deepseek-answers' },
    ]);
    expect(JSON.stringify(events)).not.toContain('думаю');
  });

  it('HTTP-ошибка до начала потока — AiHttpError без ключа в тексте', async () => {
    const base = await serve((_req, res) => {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: `Incorrect API key provided: ${KEY}` } }));
    });
    const err = await collect(createStreamTransport()(request(base))).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AiHttpError);
    expect((err as Error).message).not.toContain(KEY);
    expect((err as Error).message).toContain('***');
  });

  it('перенаправление не выполняется', async () => {
    let hits = 0;
    const target = await serve((_req, res) => {
      hits += 1;
      res.end();
    });
    const base = await serve((_req, res) => {
      res.writeHead(307, { location: `${target}/chat/completions` });
      res.end();
    });
    await expect(collect(createStreamTransport()(request(base)))).rejects.toBeInstanceOf(AiNetworkError);
    expect(hits).toBe(0);
  });

  it('поток кончился без [DONE] и finish_reason — «AI: ответ оборван»', async () => {
    const base = await serve((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(SSE({ choices: [{ delta: { content: 'Начало' }, finish_reason: null }] }));
      res.end();
    });
    const err = await collect(createStreamTransport({ idleMs: 2_000 })(request(base))).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AiNetworkError);
    expect((err as Error).message).toBe('AI: ответ оборван');
  });

  it('SSE-кадр с ошибкой — исключение без ключа в тексте', async () => {
    const base = await serve((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(SSE({ error: { message: `провайдер упал: ${KEY}` } }));
      res.end();
    });
    const err = await collect(createStreamTransport()(request(base))).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AiNetworkError);
    expect((err as Error).message).toMatch(/ошибка потока/);
    expect((err as Error).message).not.toContain(KEY);
    expect((err as Error).message).toContain('***');
  });

  it('ответ 200 не text/event-stream — ошибка', async () => {
    const base = await serve((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [] }));
    });
    const err = await collect(createStreamTransport()(request(base))).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AiNetworkError);
    expect((err as Error).message).toMatch(/не потоковый/);
  });

  it('ранний выход потребителя закрывает соединение', async () => {
    let closedResolve!: () => void;
    const closed = new Promise<void>((resolve) => {
      closedResolve = resolve;
    });
    const base = await serve((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(SSE({ choices: [{ delta: { content: 'первый' }, finish_reason: null }] }));
      res.write(SSE({ choices: [{ delta: { content: 'второй' }, finish_reason: null }] }));
      res.on('close', () => closedResolve());
    });
    const stream = createStreamTransport({ idleMs: 5_000 })(request(base));
    for await (const event of stream) {
      if (event.type === 'text') break;
    }
    const timer = new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 1_000));
    expect(await Promise.race([closed.then(() => true), timer])).toBe(true);
  });

  it('тишина дольше срока — «AI не отвечает»', async () => {
    const base = await serve((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(': ping\n\n');
      setTimeout(() => res.end('data: [DONE]\n\n'), 1_000);
    });
    const err = await collect(createStreamTransport({ idleMs: 100 })(request(base))).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AiNetworkError);
    expect((err as Error).message).toMatch(/не отвечает/);
  });

  it('отмена сигналом обрывает запрос к API', async () => {
    let closed = false;
    const base = await serve((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(SSE({ choices: [{ delta: { content: 'начало' }, finish_reason: null }] }));
      res.on('close', () => {
        closed = true;
      });
    });
    const controller = new AbortController();
    const it = createStreamTransport({ idleMs: 5_000 })({ ...request(base), signal: controller.signal })[Symbol.asyncIterator]();
    expect((await it.next()).value).toEqual({ type: 'text', text: 'начало' });
    controller.abort();
    await expect(it.next()).rejects.toMatchObject({ name: 'AbortError' });
    for (let i = 0; i < 20 && !closed; i++) await new Promise((r) => setTimeout(r, 10));
    expect(closed).toBe(true);
  });
});
