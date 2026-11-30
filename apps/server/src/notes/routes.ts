import type { Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { LIMITS, validateNoteInput, type NoteResponse } from '@workdesk/shared';
import { newRecordId } from '../capture/intake';
import { RECORD_ID, readJson } from '../records/routes';
import type { NotesRepo } from './repo';

/** Заметки из интерфейса (same-origin, как остальное API интерфейса). */

const noteBodyLimit = () => bodyLimit({ maxSize: LIMITS.bodyBytes, onError: (c) => c.json({ error: 'body_too_large' }, 413) });

async function readNote(c: Context, mode: 'create' | 'patch') {
  const read = await readJson(c);
  if (!read.ok) return { ok: false as const, res: c.json({ error: 'bad_json' }, 400) };
  const checked = validateNoteInput(read.body, mode);
  if (checked.ok) return { ok: true as const, value: checked.value };
  if (checked.error === 'text_too_large') return { ok: false as const, res: c.json({ error: 'text_too_large' }, 413) };
  return { ok: false as const, res: c.json({ error: 'bad_payload', field: checked.error }, 400) };
}

export function registerNotes(app: Hono, { notes }: { notes: NotesRepo }): void {
  app.post('/api/notes', noteBodyLimit(), async (c) => {
    const read = await readNote(c, 'create');
    if (!read.ok) return read.res;
    const id = newRecordId();
    notes.insert({
      id,
      text: read.value.text!,
      private: read.value.private ?? false,
      source: 'app',
      createdAt: new Date().toISOString(),
      url: null,
      host: null,
      tabTitle: null,
      capturedAt: null,
      textTruncated: false,
    });
    return c.json({ id }, 201);
  });

  app.patch('/api/notes/:id', noteBodyLimit(), async (c) => {
    const id = c.req.param('id');
    if (!RECORD_ID.test(id)) return c.json({ error: 'not_found' }, 404);
    const read = await readNote(c, 'patch');
    if (!read.ok) return read.res;
    const row = notes.update(id, read.value, new Date().toISOString());
    if (!row) return c.json({ error: 'not_found' }, 404);
    const body: NoteResponse = { id, private: row.private === 1, updatedAt: row.updated_at, aiSentAt: row.ai_sent_at };
    return c.json(body);
  });
}
