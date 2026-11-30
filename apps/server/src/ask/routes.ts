import type { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { stream } from 'hono/streaming';
import { ASK_MAX_BODY_BYTES, validateAskRequest } from '@workdesk/shared';
import { logError } from '../log';
import { readJson } from '../records/routes';
import type { AskService } from './service';

/** POST /api/ask — API интерфейса (same-origin, токен плагина не пускает). Ответ — NDJSON. */
export function registerAsk(app: Hono, ask: AskService): void {
  app.post(
    '/api/ask',
    bodyLimit({ maxSize: ASK_MAX_BODY_BYTES, onError: (c) => c.json({ error: 'body_too_large' }, 413) }),
    async (c) => {
      const read = await readJson(c);
      if (!read.ok) return c.json({ error: 'bad_json' }, 400);
      const checked = validateAskRequest(read.body);
      if (!checked.ok) return c.json({ error: 'bad_question', field: checked.error }, 400);
      if (!ask.configured()) return c.json({ error: 'ai_not_configured' }, 409);
      if (!ask.tryAcquire()) return c.json({ error: 'busy' }, 429);

      let released = false;
      const release = () => {
        if (!released) {
          released = true;
          ask.release();
        }
      };
      // Клиент закрыл вкладку или нажал «Остановить»: обрываем и запрос к API.
      const controller = new AbortController();
      const onAbort = () => controller.abort();
      c.req.raw.signal.addEventListener('abort', onAbort, { once: true });
      if (c.req.raw.signal.aborted) controller.abort();

      c.header('content-type', 'application/x-ndjson; charset=utf-8');
      c.header('cache-control', 'no-store');
      return stream(
        c,
        async (s) => {
          s.onAbort(onAbort);
          try {
            for await (const event of ask.run(checked.value.question, controller.signal)) {
              if (s.aborted || controller.signal.aborted) break;
              await s.write(`${JSON.stringify(event)}\n`);
            }
          } finally {
            release();
            c.req.raw.signal.removeEventListener('abort', onAbort);
          }
        },
        async (err) => {
          release();
          c.req.raw.signal.removeEventListener('abort', onAbort);
          if (!controller.signal.aborted) logError(`[workdesk] /api/ask: ${err.message}`);
        },
      );
    },
  );
}
