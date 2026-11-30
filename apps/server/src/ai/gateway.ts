import type Database from 'better-sqlite3';
import { t } from '../i18n';
import { fetchTransport, streamTransport } from './transport';
import type { ChatMessage, ChatResponse, StreamEvent, StreamTransport, Transport } from './types';

/**
 * Шлюз к внешнему AI — единственный модуль, который импортирует транспорт.
 * Каждый вызов перечисляет записи, из которых собран запрос; прямо перед отправкой их `private`
 * перечитывается из базы. Хоть одна приватная (или исчезнувшая) — исключение, запроса нет.
 */

export type AiEndpoint = { baseUrl: string; apiKey: string; model: string };

export class PrivateRecordError extends Error {
  constructor(readonly recordIds: string[]) {
    super(t().aiPrivateCancelled(recordIds.length));
    this.name = 'PrivateRecordError';
  }
}

export type GatewayRequest = {
  /** ID записей, данные которых есть в запросе. */
  recordIds: string[];
  messages: ChatMessage[];
  maxTokens: number;
  json: boolean;
  timeoutMs: number;
  signal?: AbortSignal;
  /** Вызывается после последней проверки приватности, прямо перед отправкой; сюда пишется `ai_sent_at`. */
  beforeSend?: () => void;
};

export class AiGateway {
  private readonly transport: Transport;
  private readonly stream: StreamTransport;

  constructor(
    private readonly db: Database.Database,
    private readonly endpoint: () => AiEndpoint,
    transport?: Transport,
    stream?: StreamTransport,
  ) {
    this.transport = transport ?? fetchTransport;
    this.stream = stream ?? streamTransport;
  }

  /** Ключ задан — AI настроен. */
  configured(): boolean {
    return this.endpoint().apiKey.trim() !== '';
  }

  model(): string {
    return this.endpoint().model;
  }

  /** Записи, которые нельзя отправлять: приватные или которых нет. */
  blocked(recordIds: string[]): string[] {
    if (recordIds.length === 0) return [];
    const unique = [...new Set(recordIds)];
    const rows = this.db
      .prepare(`SELECT id, private FROM records WHERE id IN (${unique.map(() => '?').join(',')})`)
      .all(...unique) as { id: string; private: number }[];
    const open = new Set(rows.filter((r) => r.private === 0).map((r) => r.id));
    return unique.filter((id) => !open.has(id));
  }

  async chat(req: GatewayRequest): Promise<ChatResponse> {
    if (req.recordIds.length === 0) throw new Error('AI request without a record list');
    const ep = this.endpoint();
    if (ep.apiKey.trim() === '') throw new Error(t().aiNotConfigured);
    // Последняя проверка — синхронно, прямо перед вызовом транспорта: между ней и отправкой нет await.
    const blocked = this.blocked(req.recordIds);
    if (blocked.length > 0) throw new PrivateRecordError(blocked);
    req.beforeSend?.();
    const body: Record<string, unknown> = { model: ep.model, messages: req.messages, max_tokens: req.maxTokens };
    if (req.json) body.response_format = { type: 'json_object' };
    return this.transport({ baseUrl: ep.baseUrl, apiKey: ep.apiKey, body, timeoutMs: req.timeoutMs });
  }

  /**
   * Проверка настроек AI: один короткий запрос без данных пользователя (записей нет, поэтому и проверки приватности нет).
   * Транспорт — тот же, что у `chat`; шлюз остаётся единственным, кто им пользуется.
   */
  async probe(ep: AiEndpoint, timeoutMs: number): Promise<ChatResponse> {
    const body: Record<string, unknown> = {
      model: ep.model,
      messages: [
        { role: 'system', content: 'Reply with OK.' },
        { role: 'user', content: 'OK' },
      ],
      max_tokens: 5,
    };
    return this.transport({ baseUrl: ep.baseUrl, apiKey: ep.apiKey, body, timeoutMs });
  }

  /**
   * Потоковый запрос: те же правила, что у `chat`. Проверка `private` идёт в первом `next()`,
   * прямо перед созданием потока транспорта — между ними нет `await`.
   */
  async *chatStream(req: GatewayRequest): AsyncGenerator<StreamEvent> {
    if (req.recordIds.length === 0) throw new Error('AI request without a record list');
    const ep = this.endpoint();
    if (ep.apiKey.trim() === '') throw new Error(t().aiNotConfigured);
    const blocked = this.blocked(req.recordIds);
    if (blocked.length > 0) throw new PrivateRecordError(blocked);
    req.beforeSend?.();
    const body: Record<string, unknown> = { model: ep.model, messages: req.messages, max_tokens: req.maxTokens, stream: true };
    if (req.json) body.response_format = { type: 'json_object' };
    yield* this.stream({ baseUrl: ep.baseUrl, apiKey: ep.apiKey, body, timeoutMs: req.timeoutMs, signal: req.signal });
  }
}
