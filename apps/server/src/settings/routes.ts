import type { Hono, MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { LANGUAGE_HEADER, parseLang } from '@workdesk/shared';
import { logError } from '../log';
import { readJson } from '../records/routes';
import type { Services } from '../services';
import { checkAi, getAiSettings, saveAiSettings, validateAiInput } from './ai';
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

const AI_BODY_LIMIT = 4096;

/** `/api/settings/ai*` и токен плагина — API интерфейса (same-origin; токен плагина — 403). Ключ AI наружу не отдаётся. */
export function registerAiSettings(app: Hono, s: Services): void {
  const limit = bodyLimit({ maxSize: AI_BODY_LIMIT, onError: (c) => c.json({ error: 'body_too_large' }, 413) });

  app.get('/api/settings/ai', (c) => {
    c.header('Cache-Control', 'no-store');
    return c.json(getAiSettings(s.config));
  });

  app.put('/api/settings/ai', limit, async (c) => {
    const read = await readJson(c);
    if (!read.ok) return c.json({ error: 'bad_json' }, 400);
    const input = validateAiInput(read.body, { answersToo: true });
    if (!input.ok) return c.json({ error: 'bad_payload', field: input.field }, 400);
    c.header('Cache-Control', 'no-store');
    if (s.configFile === null) return c.json({ error: 'no_config_file' }, 409);
    try {
      const saved = saveAiSettings(s, input.value);
      if (!saved.ok) return c.json({ error: saved.error }, 400);
    } catch (err) {
      logError(`AI settings not saved: ${(err as Error).message}`);
      return c.json({ error: 'internal' }, 500);
    }
    return c.json(getAiSettings(s.config));
  });

  app.post('/api/settings/ai/check', limit, async (c) => {
    const read = await readJson(c);
    if (!read.ok) return c.json({ error: 'bad_json' }, 400);
    const input = validateAiInput(read.body, { answersToo: false });
    if (!input.ok) return c.json({ error: 'bad_payload', field: input.field }, 400);
    c.header('Cache-Control', 'no-store');
    const result = await checkAi(s, input.value);
    if (!result.ok && result.reason === 'key_required') return c.json({ error: 'key_required' }, 400);
    return c.json(result);
  });

  app.get('/api/settings/extension-token', (c) => {
    c.header('Cache-Control', 'no-store');
    return c.json({ token: s.config.token });
  });
}
