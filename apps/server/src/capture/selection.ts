import type { Hono } from 'hono';
import { CAPTURE_SELECTION_PATH, validateSelectionPayload, type SelectionPayload } from '@workdesk/shared';
import type { NotesRepo } from '../notes/repo';
import type { RecordsRepo } from '../records/repo';
import { captureBodyLimit, newRecordId, type IntakeResult } from './intake';

/**
 * «Запомнить выделенное»: каждое выделение — новая заметка (дубли не ищутся), не приватная.
 * Повтор captureId → прежний ответ; при гонке двух одинаковых запросов — ответ победителя.
 */
export function intakeSelection(repo: RecordsRepo, notes: NotesRepo, payload: SelectionPayload, now: () => Date = () => new Date()): IntakeResult {
  const previous = repo.findCapture(payload.captureId);
  if (previous) return { status: 200, body: repo.response(previous.status, previous.recordId) };
  const id = newRecordId();
  try {
    notes.insert(
      {
        id,
        text: payload.text,
        private: false,
        source: 'selection',
        createdAt: now().toISOString(),
        url: payload.url,
        host: new URL(payload.url).hostname,
        tabTitle: payload.tabTitle,
        capturedAt: payload.capturedAt,
        textTruncated: payload.textTruncated,
      },
      payload.captureId,
    );
  } catch (err) {
    const winner = repo.findCapture(payload.captureId);
    if (winner) return { status: 200, body: repo.response(winner.status, winner.recordId) };
    throw err;
  }
  return { status: 200, body: repo.response('saved', id) };
}

export function registerSelection(app: Hono, { repo, notes }: { repo: RecordsRepo; notes: NotesRepo }): void {
  // Токен проверяет accessControl (путь под /api/capture/).
  app.post(CAPTURE_SELECTION_PATH, captureBodyLimit(), async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'bad_json' }, 400);
    }
    const checked = validateSelectionPayload(body);
    if (!checked.ok) {
      if (checked.error === 'text_too_large') return c.json({ error: 'text_too_large' }, 413);
      return c.json({ error: checked.error === 'url' ? 'unsupported_url' : 'bad_payload', field: checked.error }, 400);
    }
    const result = intakeSelection(repo, notes, checked.value);
    return c.json(result.body, result.status);
  });
}
