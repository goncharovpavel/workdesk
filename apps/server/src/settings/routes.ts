import type { Hono, MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { LANGUAGE_HEADER, parseLang } from '@workdesk/shared';
import { readJson } from '../records/routes';
import { ensureLanguage, setLanguage } from './language';

/** `/api/settings/language` — API интерфейса (same-origin; токен плагина — 403). */

const MAX_BODY = 1024;

export function registerLanguage(app: Hono): void {
  app.get('/api/settings/language', (c) => c.json({ language: ensureLanguage(c.req.header('accept-language')) }));

  app.put('/api/settings/language', bodyLimit({ maxSize: MAX_BODY, onError: (c) => c.json({ error: 'body_too_large' }, 413) }), async (c) => {
    const read = await readJson(c);
    if (!read.ok) return c.json({ error: 'bad_json' }, 400);
    const body = read.body;
    const language = typeof body === 'object' && body !== null ? parseLang((body as { language?: unknown }).language) : null;
    if (language === null) return c.json({ error: 'bad_payload', field: 'language' }, 400);
    setLanguage(language);
    return c.json({ language });
  });
}

/**
 * Запросы плагина к `/api/capture*`: первый из них фиксирует язык по `Accept-Language`, а каждый ответ
 * несёт текущий язык в `x-workdesk-language`. Ставится после `accessControl`.
 */
export function captureLanguage(): MiddlewareHandler {
  return async (c, next) => {
    const capture = c.req.path === '/api/capture' || c.req.path.startsWith('/api/capture/');
    const lang = capture ? ensureLanguage(c.req.header('accept-language')) : null;
    await next();
    if (lang !== null) c.res.headers.set(LANGUAGE_HEADER, lang);
  };
}
