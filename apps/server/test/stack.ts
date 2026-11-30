import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { Hono } from 'hono';
import type { CaptureResponse, FullRecord, Lang } from '@workdesk/shared';
import type { ChatRequest, ChatResponse, StreamEvent, StreamTransport, Transport } from '../src/ai/types';
import { createApp } from '../src/app';
import type { Config } from '../src/config';
import { openDb } from '../src/db';
import { bindLanguage, setLanguage } from '../src/settings/language';
import { fakeChunks, fakeVector } from '../src/embed/fake';
import { QueuedEmbedService, type EmbedBackend } from '../src/embed/service';
import { createServices, type Services, type ServicesOptions } from '../src/services';
import { HOST, PORT, TOKEN, payload, postCapture } from './helpers';

/** Стек этапа 4 для тестов: подменный транспорт AI (пишет тела всех запросов), подменный эмбеддер, свои часы. */

export const FAKE_DIM = 64;

export type Responder = (req: ChatRequest, n: number) => ChatResponse | Promise<ChatResponse>;

export type StreamResponder = (req: ChatRequest, n: number) => StreamEvent[] | AsyncIterable<StreamEvent>;

export class FakeTransport {
  readonly requests: ChatRequest[] = [];
  readonly streamRequests: ChatRequest[] = [];
  responder: Responder = (req) => okResponse(req);
  streamResponder: StreamResponder = () => [{ type: 'text', text: 'Ответ [1].' }, { type: 'done', finishReason: 'stop', model: 'deepseek-answers' }];
  readonly fn: Transport = async (req) => {
    this.requests.push(req);
    return this.responder(req, this.requests.length);
  };
  readonly streamFn: StreamTransport = async function* (this: FakeTransport, req: ChatRequest) {
    this.streamRequests.push(req);
    const events = this.streamResponder(req, this.streamRequests.length);
    if (Symbol.asyncIterator in events) yield* events as AsyncIterable<StreamEvent>;
    else yield* events;
  }.bind(this);
  /** Все тела запросов одной строкой — для поиска канарейки. */
  allBodies(): string {
    return [...this.requests, ...this.streamRequests].map((r) => JSON.stringify(r.body)).join('\n');
  }
  userMessages(): string[] {
    return this.requests.map((r) => ((r.body.messages as { role: string; content: string }[]).find((m) => m.role === 'user')?.content ?? ''));
  }
  systemMessages(): string[] {
    return this.requests.map((r) => ((r.body.messages as { role: string; content: string }[]).find((m) => m.role === 'system')?.content ?? ''));
  }
}

/** Верный ответ по схеме: все поля всех типов (лишние отбрасываются проверкой). */
export function okAnswer(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: 'article',
    title: 'Заголовок от AI',
    summary: 'Пересказ страницы про ежевичное варенье. Второе предложение.',
    tags: ['варенье', 'рецепты'],
    what: 'Делает полезное',
    useFor: 'Для дела',
    pricing: 'free',
    about: 'О чём тред',
    keyPoints: ['мысль'],
    ...over,
  };
}

export function okResponse(_req?: ChatRequest, over: Record<string, unknown> = {}): ChatResponse {
  return { content: JSON.stringify(okAnswer(over)), finishReason: 'stop', model: 'deepseek-flash' };
}

/** Подменный исполнитель эмбеддингов в процессе: считает вызовы, может тормозить пачки. */
export class FakeBackend implements EmbedBackend {
  calls = { load: 0, chunk: 0, passages: 0, queries: 0, passageTexts: 0 };
  log: string[] = [];
  batchDelayMs = 0;
  failLoad: string | null = null;
  constructor(
    readonly dim = FAKE_DIM,
    readonly vector: (text: string, dim: number) => Float32Array = fakeVector,
  ) {}
  async load() {
    this.calls.load++;
    if (this.failLoad) throw new Error(this.failLoad);
  }
  async chunk(text: string, max: number) {
    this.calls.chunk++;
    return fakeChunks(text, 50, 10).slice(0, max);
  }
  async passages(texts: string[]) {
    this.calls.passages++;
    this.calls.passageTexts += texts.length;
    this.log.push(`passages:${texts.length}`);
    if (this.batchDelayMs) await new Promise((r) => setTimeout(r, this.batchDelayMs));
    return texts.map((t) => this.vector(t, this.dim));
  }
  async queries(texts: string[]) {
    this.calls.queries++;
    this.log.push('query');
    return texts.map((t) => this.vector(t, this.dim));
  }
  async unload() {}
}

export type Stack = {
  app: Hono;
  db: Database.Database;
  s: Services;
  transport: FakeTransport;
  backend: FakeBackend;
  embed: QueuedEmbedService;
  config: Config;
  clock: { now: number; advance(ms: number): void };
  dataDir: string;
  close(): Promise<void>;
};

export type StackOptions = Partial<ServicesOptions> & { apiKey?: string; answersKey?: string; backend?: FakeBackend; noEmbed?: boolean; dbFile?: string; language?: Lang | null };

export function makeStack(o: StackOptions = {}): Stack {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'workdesk-s4-'));
  const dataDir = path.join(tmp, 'data');
  fs.mkdirSync(dataDir);
  const webDistDir = path.join(tmp, 'dist');
  fs.mkdirSync(webDistDir);
  fs.writeFileSync(path.join(webDistDir, 'index.html'), '<p>stub</p>');
  const db = openDb(o.dbFile ?? path.join(dataDir, 'workdesk.db'));
  // Существующие тесты идут по-русски; английский — в тестах языка.
  if (o.language !== null) setLanguage(o.language ?? 'ru', db);
  const config: Config = {
    port: PORT,
    dataDir,
    token: TOKEN,
    ai: {
      processing: { baseUrl: 'http://fake-ai.test', apiKey: o.apiKey ?? 'test-key', model: 'deepseek-flash' },
      answers: {
        baseUrl: 'http://fake-answers.test',
        apiKey: o.answersKey ?? o.apiKey ?? 'test-key',
        model: 'deepseek-answers',
      },
    },
  };
  const clock = {
    now: 1_800_000_000_000,
    advance(ms: number) {
      clock.now += ms;
    },
  };
  const transport = new FakeTransport();
  const backend = o.backend ?? new FakeBackend();
  const embed = new QueuedEmbedService({ model: `fake-${backend.dim}`, dim: backend.dim, backend, idleUnloadMs: 60_000 });
  const s = createServices(db, config, {
    transport: transport.fn,
    streamTransport: transport.streamFn,
    embed: o.noEmbed ? null : embed,
    now: () => clock.now,
    noteDelayMs: 60_000,
    ...o,
  });
  return {
    app: createApp({ config, db, webDistDir, services: s }),
    db,
    s,
    transport,
    backend,
    embed,
    config,
    clock,
    dataDir,
    close: async () => {
      await s.stop();
      db.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    },
  };
}

export const send = (app: Hono, method: string, urlPath: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> =>
  Promise.resolve(
    app.request(`${HOST}${urlPath}`, {
      method,
      headers: { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );

export async function json<T>(res: Response | Promise<Response>): Promise<T> {
  return (await (await res).json()) as T;
}

export async function saveBookmark(app: Hono, over: Parameters<typeof payload>[0] = {}): Promise<string> {
  const res = await postCapture(app, payload({ thumb: null, ...over }));
  const body = (await res.json()) as CaptureResponse;
  if (!body.recordId) throw new Error(`не сохранено: ${JSON.stringify(body)}`);
  return body.recordId;
}

export async function createNote(app: Hono, text: string, priv = false): Promise<string> {
  const res = await send(app, 'POST', '/api/notes', { text, private: priv });
  if (res.status !== 201) throw new Error(`заметка: HTTP ${res.status}`);
  return ((await res.json()) as { id: string }).id;
}

export async function getRecord(app: Hono, id: string): Promise<FullRecord> {
  return json<FullRecord>(send(app, 'GET', `/api/records/${id}`));
}

export const LONG_NOTE = 'Длинная заметка про планы на выходные и ежевичное варенье. '.repeat(6);

/** Привязывает к `getLanguage()` отдельную базу с заданным языком — для тестов модулей без своей базы. */
export function bindTestLanguage(lang: Lang = 'ru'): void {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  setLanguage(lang, db);
  bindLanguage(db);
}
