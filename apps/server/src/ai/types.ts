/** Общие типы AI-запросов. Сам транспорт импортирует только шлюз (ai/gateway.ts). */

export type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: string };

export type ChatRequest = {
  baseUrl: string;
  apiKey: string;
  body: Record<string, unknown>;
  timeoutMs: number;
  signal?: AbortSignal;
};

/** Ответ модели: `content` первого варианта и `finish_reason`. Рассуждение (`reasoning_content`) не нужно. */
export type ChatResponse = { content: string | null; finishReason: string | null; model: string | null };

export type Transport = (req: ChatRequest) => Promise<ChatResponse>;

/** Кусок потокового ответа: модель думает, часть текста или конец с причиной. */
export type StreamEvent =
  | { type: 'thinking' }
  | { type: 'text'; text: string }
  | { type: 'done'; finishReason: string | null; model: string | null };

export type StreamTransport = (req: ChatRequest) => AsyncIterable<StreamEvent>;

/** Весь потоковый ответ — не дольше 120 с; тишина дольше 45 с — ошибка. */
export const STREAM_TOTAL_MS = 120_000;
export const STREAM_IDLE_MS = 45_000;

/** HTTP-ошибка API: 429 и 5xx — временные, 400/401/403 и прочие 4xx — сразу ошибка. */
export class AiHttpError extends Error {
  readonly retryable: boolean;
  constructor(
    readonly status: number,
    detail: string,
  ) {
    super(httpReason(status, detail));
    this.name = 'AiHttpError';
    this.retryable = status === 429 || status >= 500;
  }
}

function httpReason(status: number, detail: string): string {
  const tail = detail ? `: ${detail}` : '';
  if (status === 401) return `AI: ключ не принят (401)${tail}`;
  if (status === 403) return `AI: доступ запрещён (403)${tail}`;
  if (status === 400) return `AI: запрос отклонён (400)${tail}`;
  if (status === 402) return `AI: недостаточно средств на счёте (402)${tail}`;
  if (status === 429) return `AI: слишком много запросов (429)${tail}`;
  if (status >= 500) return `AI: ошибка сервера (${status})${tail}`;
  return `AI: HTTP ${status}${tail}`;
}

/** Сеть, таймаут, разорванный ответ — временная ошибка. */
export class AiNetworkError extends Error {
  readonly retryable = true;
  constructor(message: string) {
    super(message);
    this.name = 'AiNetworkError';
  }
}
