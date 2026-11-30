import type { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { CAPTURE_META_PATH, validateMetaPayload, type MetaPayload, type MetaResponse } from '@workdesk/shared';
import type { RecordsRepo } from '../records/repo';

export type MetaResult = { status: 200; body: MetaResponse } | { status: 404; body: { error: 'unknown_capture' } };

/** «Зачем» и «прочитать позже» по captureId нажатия. Нет такого нажатия (или запись удалили) → 404. */
export function applyMeta(repo: RecordsRepo, payload: MetaPayload, now: () => Date = () => new Date()): MetaResult {
  const capture = repo.findCapture(payload.captureId);
  const row = capture ? repo.setMeta(capture.recordId, { why: payload.why, readLater: payload.readLater }, now().toISOString()) : null;
  if (!capture || !row) return { status: 404, body: { error: 'unknown_capture' } };
  return { status: 200, body: { recordId: row.id, why: row.why, readLater: row.read_later_at !== null } };
}

export function registerMeta(app: Hono, { repo }: { repo: RecordsRepo }): void {
  app.post(CAPTURE_META_PATH, bodyLimit({ maxSize: 16_384, onError: (c) => c.json({ error: 'body_too_large' }, 413) }), async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'bad_json' }, 400);
    }
    const checked = validateMetaPayload(body);
    if (!checked.ok) return c.json({ error: 'bad_payload', field: checked.error }, 400);
    const result = applyMeta(repo, checked.value);
    return c.json(result.body, result.status);
  });
}
