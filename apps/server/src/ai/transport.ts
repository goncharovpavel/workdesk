import {
  AiHttpError,
  AiNetworkError,
  STREAM_IDLE_MS,
  STREAM_TOTAL_MS,
  type ChatRequest,
  type ChatResponse,
  type StreamEvent,
  type StreamTransport,
} from './types';

import { redactKey } from './redact';

export { redactKey };

/**
 * HTTP к OpenAI-совместимому `POST {baseUrl}/chat/completions` через fetch, без SDK.
 * Транспорт ничего не знает о записях: проверку приватности делает шлюз, и только он импортирует этот модуль.
 */
export async function fetchTransport(req: ChatRequest): Promise<ChatResponse> {
  const url = `${req.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${req.apiKey}` },
      body: JSON.stringify(req.body),
      // Перенаправление отправило бы то же тело на другой адрес мимо проверки шлюза.
      redirect: 'error',
      signal: AbortSignal.timeout(req.timeoutMs),
    });
  } catch (err) {
    const e = err as Error;
    if (e.name === 'TimeoutError' || e.name === 'AbortError') throw new AiNetworkError(`AI: нет ответа за ${Math.round(req.timeoutMs / 1000)} с`);
    throw new AiNetworkError(`AI: сеть недоступна (${e.message})`);
  }
  let text: string;
  try {
    text = await res.text();
  } catch (err) {
    throw new AiNetworkError(`AI: ответ оборвался (${(err as Error).message})`);
  }
  if (!res.ok) {
    let detail = '';
    try {
      const body = JSON.parse(text) as { error?: { message?: unknown } };
      if (typeof body.error?.message === 'string') detail = body.error.message;
    } catch {
      /* не JSON */
    }
    throw new AiHttpError(res.status, redactKey(detail, req.apiKey).slice(0, 300));
  }
  let body: { model?: unknown; choices?: { message?: { content?: unknown }; finish_reason?: unknown }[] };
  try {
    body = JSON.parse(text);
  } catch {
    throw new AiNetworkError('AI: ответ API не JSON');
  }
  const choice = Array.isArray(body.choices) ? body.choices[0] : undefined;
  const content = typeof choice?.message?.content === 'string' ? choice.message.content : null;
  return {
    content,
    finishReason: typeof choice?.finish_reason === 'string' ? choice.finish_reason : null,
    model: typeof body.model === 'string' ? body.model : null,
  };
}

function abortError(): Error {
  const err = new Error('AI: запрос отменён');
  err.name = 'AbortError';
  return err;
}

/**
 * Потоковый вызов: тот же `POST {baseUrl}/chat/completions`, но `stream: true`, ответ — SSE.
 * Рассуждение (`delta.reasoning_content`) отдаётся только признаком «думает», текст — кусками.
 * Строки SSE собираются по `\n`: сеть может разрезать их между кусками.
 */
export function createStreamTransport(options: { idleMs?: number; totalMs?: number } = {}): StreamTransport {
  const idleMs = options.idleMs ?? STREAM_IDLE_MS;
  const fixedTotalMs = options.totalMs;

  return async function* stream(req: ChatRequest): AsyncGenerator<StreamEvent> {
    const url = `${req.baseUrl.replace(/\/+$/, '')}/chat/completions`;
    const totalMs = fixedTotalMs ?? req.timeoutMs ?? STREAM_TOTAL_MS;
    const controller = new AbortController();
    let abortKind: 'external' | 'idle' | 'total' | null = null;
    const stop = (kind: 'external' | 'idle' | 'total') => {
      if (abortKind === null) abortKind = kind;
      controller.abort();
    };
    let idle: NodeJS.Timeout | undefined;
    const resetIdle = () => {
      if (idle) clearTimeout(idle);
      idle = setTimeout(() => stop('idle'), idleMs);
    };
    const total = setTimeout(() => stop('total'), totalMs);
    const onExternal = () => stop('external');
    req.signal?.addEventListener('abort', onExternal, { once: true });
    if (req.signal?.aborted) stop('external');
    resetIdle();

    const classify = (err: unknown): Error => {
      if (abortKind === 'external' || req.signal?.aborted) return abortError();
      if (abortKind === 'idle') return new AiNetworkError('AI: не отвечает');
      if (abortKind === 'total') return new AiNetworkError(`AI: ответ дольше ${Math.round(totalMs / 1000)} с`);
      const e = err as Error;
      if (e.name === 'TimeoutError' || e.name === 'AbortError') return new AiNetworkError(`AI: нет ответа за ${Math.round(totalMs / 1000)} с`);
      return new AiNetworkError(`AI: сеть недоступна (${e.message})`);
    };

    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    /** Поток дошёл до [DONE] или finish_reason. Иначе при выходе (в том числе раннем) запрос обрывается. */
    let finished = false;

    try {
      let res: Response;
      try {
        res = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${req.apiKey}` },
          body: JSON.stringify({ ...req.body, stream: true }),
          redirect: 'error',
          signal: controller.signal,
        });
      } catch (err) {
        throw classify(err);
      }
      resetIdle();

      if (!res.ok) {
        let text = '';
        try {
          text = await res.text();
        } catch {
          /* тело ошибки не обязательно */
        }
        let detail = '';
        try {
          const body = JSON.parse(text) as { error?: { message?: unknown } };
          if (typeof body.error?.message === 'string') detail = body.error.message;
        } catch {
          /* не JSON */
        }
        throw new AiHttpError(res.status, redactKey(detail, req.apiKey).slice(0, 300));
      }
      const contentType = res.headers.get('content-type')?.toLowerCase() ?? '';
      if (!contentType.includes('text/event-stream')) throw new AiNetworkError('AI: ответ не потоковый');
      if (!res.body) throw new AiNetworkError('AI: ответ без тела');

      reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let finishReason: string | null = null;
      let model: string | null = null;
      let done = false;

      const handleLine = (raw: string): StreamEvent[] => {
        const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
        if (!line.startsWith('data:')) return [];
        const data = line.slice(5).trim();
        if (data === '[DONE]') {
          done = true;
          return [];
        }
        let parsed: {
          model?: unknown;
          error?: unknown;
          choices?: { delta?: { content?: unknown; reasoning_content?: unknown }; finish_reason?: unknown }[];
        };
        try {
          parsed = JSON.parse(data);
        } catch {
          return [];
        }
        if (parsed.error !== undefined && parsed.error !== null) {
          let detail = '';
          if (typeof parsed.error === 'string') detail = parsed.error;
          else if (typeof parsed.error === 'object' && typeof (parsed.error as { message?: unknown }).message === 'string') {
            detail = (parsed.error as { message: string }).message;
          }
          throw new AiNetworkError(`AI: ошибка потока${detail ? `: ${redactKey(detail, req.apiKey).slice(0, 300)}` : ''}`);
        }
        const events: StreamEvent[] = [];
        const choice = Array.isArray(parsed.choices) ? parsed.choices[0] : undefined;
        if (typeof parsed.model === 'string') model = parsed.model;
        if (typeof choice?.delta?.reasoning_content === 'string' && choice.delta.reasoning_content !== '') events.push({ type: 'thinking' });
        if (typeof choice?.delta?.content === 'string' && choice.delta.content !== '') events.push({ type: 'text', text: choice.delta.content });
        if (typeof choice?.finish_reason === 'string') finishReason = choice.finish_reason;
        return events;
      };

      while (!done) {
        let chunk: ReadableStreamReadResult<Uint8Array>;
        try {
          chunk = await reader.read();
        } catch (err) {
          throw classify(err);
        }
        if (chunk.done) break;
        resetIdle();
        buffer += decoder.decode(chunk.value, { stream: true });
        let nl = buffer.indexOf('\n');
        while (nl >= 0) {
          const line = buffer.slice(0, nl);
          buffer = buffer.slice(nl + 1);
          for (const event of handleLine(line)) yield event;
          if (done) break;
          nl = buffer.indexOf('\n');
        }
      }
      buffer += decoder.decode();
      if (!done && buffer.trim() !== '') {
        for (const event of handleLine(buffer)) yield event;
      }
      if (!done && finishReason === null) throw new AiNetworkError('AI: ответ оборван');
      finished = true;
      yield { type: 'done', finishReason, model };
    } finally {
      clearTimeout(total);
      if (idle) clearTimeout(idle);
      req.signal?.removeEventListener('abort', onExternal);
      // Потребитель мог выйти из цикла раньше: закрываем соединение и тело ответа.
      if (!finished) controller.abort();
      if (reader) {
        try {
          await reader.cancel();
        } catch {
          /* тело уже закрыто */
        }
      }
    }
  };
}

/** Потоковый транспорт по умолчанию. */
export const streamTransport: StreamTransport = createStreamTransport();
