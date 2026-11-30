import type { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { validateRetryRequest, type ProcessingResponse, type RetryResponse } from '@workdesk/shared';
import { toListItem } from '../records/routes';
import { builtExtensionVersion } from '../extension-version';
import type { Services } from '../services';
import { embedReasonText, en } from '../i18n';

/** `/api/processing`, `/api/processing/retry` — API интерфейса (same-origin, токен плагина — 403). */

export const ERRORS_LIMIT = 50;

export function processingStatus(s: Services): ProcessingResponse {
  const embedStatus = s.embed?.status() ?? { state: 'unavailable' as const, reason: en.embedNotConfigured };
  const seen = s.extension.get();
  const errors = s.jobs.errors(ERRORS_LIMIT).map((e) => {
    const row = s.repo.get(e.recordId);
    return { ...e, title: row ? toListItem(row).title : e.recordId };
  });
  return {
    // Ключ никогда не отдаётся.
    ai: { configured: s.gateway.configured(), model: s.gateway.model() },
    embeddings: { model: s.embed?.model ?? s.config.embeddings?.model ?? '', state: embedStatus.state, reason: embedReasonText(embedStatus.reason) },
    jobs: s.jobs.counts(),
    records: s.jobs.recordCounts(),
    errors,
    configFile: s.configFile,
    extension: { version: seen?.version ?? null, seenAt: seen?.seenAt ?? null, built: builtExtensionVersion() },
  };
}

export function registerProcessing(app: Hono, s: Services): void {
  app.get('/api/processing', (c) => c.json(processingStatus(s)));

  app.post('/api/processing/retry', bodyLimit({ maxSize: 4096, onError: (c) => c.json({ error: 'body_too_large' }, 413) }), async (c) => {
    const raw = await c.req.text();
    let body: unknown = undefined;
    if (raw.trim() !== '') {
      try {
        body = JSON.parse(raw);
      } catch {
        return c.json({ error: 'bad_json' }, 400);
      }
    }
    const checked = validateRetryRequest(body);
    if (!checked.ok) return c.json({ error: 'bad_payload', field: checked.error }, 400);
    const res: RetryResponse = { queued: s.jobs.retry(checked.value) };
    return c.json(res);
  });
}
