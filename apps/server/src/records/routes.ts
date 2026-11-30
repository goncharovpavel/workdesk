import type { Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { noteParts, parseRecordFilter, ruleSuggestion, selectionNoteDescription, selectionNoteTitle, validateRecordPatch, validateTypeChange, type AiFields, type AiInfo, type FeedResponse, type FullRecord, type ListItem, type ProcessingState, type RecordFilter, type RecordPatchResponse, type SimilarResponse, type TextBlock, type TypeChangeResponse } from '@workdesk/shared';
import type { EmbedService } from '../embed/service';
import { similarRecords } from '../similar/similar';
import { removeThumb, thumbUrl } from '../thumbs';
import { parseTags, type RecordRow, type RecordsRepo } from './repo';
import { t } from '../i18n';

/** Заголовок закладки — как на странице: карточка → вкладка; AI-заголовок — только если у страницы его нет; затем хост. */
export function displayTitle(row: Pick<RecordRow, 'title' | 'tab_title' | 'ai_title' | 'host'>): string {
  return row.title || row.tab_title || row.ai_title || row.host || t().untitled;
}

export type ViewOptions = { aiConfigured?: boolean };

/** Состояние AI-обработки по задаче `ai`: без ключа ждущая задача — `off` (AI выключен). */
export function processingState(row: Pick<RecordRow, 'ai_status'>, aiConfigured = true): ProcessingState {
  switch (row.ai_status) {
    case 'pending':
    case 'running':
      return aiConfigured ? 'pending' : 'off';
    case 'done':
      return 'done';
    case 'error':
      return 'error';
    default:
      return 'off';
  }
}

function parseFields(json: string | null): AiFields {
  if (!json) return {};
  try {
    const v: unknown = JSON.parse(json);
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as AiFields) : {};
  } catch {
    return {};
  }
}

export function aiInfo(row: RecordRow): AiInfo | null {
  if (row.ai_summary === null) return null;
  return {
    title: row.ai_title,
    summary: row.ai_summary,
    tags: parseTags(row.ai_tags),
    fields: parseFields(row.ai_fields),
    model: row.ai_model ?? '',
    processedAt: row.ai_processed_at ?? '',
  };
}

export function toListItem(row: RecordRow, { aiConfigured = true }: ViewOptions = {}): ListItem {
  // Старый AI-заголовок не относится к отредактированному тексту выделения — ждём новую обработку.
  const freshAiTitle = row.ai_content_rev === row.content_rev ? row.ai_title : null;
  const note =
    row.kind === 'note'
      ? row.note_source === 'selection'
        ? {
            title: selectionNoteTitle({ aiTitle: freshAiTitle, tabTitle: row.tab_title, text: row.note_head ?? '', fallback: t().noteFallback }),
            description: selectionNoteDescription(row.note_head ?? ''),
          }
        : noteParts(row.note_head ?? '', t().noteFallback)
      : null;
  return {
    id: row.id,
    kind: row.kind,
    private: row.private === 1,
    noteSource: row.note_source,
    url: row.url,
    host: row.host,
    type: row.type,
    // У заметки из приложения заголовок — первая строка, у заметки из выделения — AI-заголовок или вкладка.
    title: note ? note.title : displayTitle(row),
    siteName: row.site_name,
    description: row.ai_summary ?? (note ? note.description : row.description),
    summary: row.ai_summary,
    tags: parseTags(row.ai_tags),
    processing: processingState(row, aiConfigured),
    createdAt: row.created_at,
    capturedAt: row.captured_at,
    thumbUrl: thumbUrl(row.thumb_name),
    cardOnly: row.card_only === 1,
    textTruncated: row.text_truncated === 1,
    discussion: row.discussion_saved === null ? null : { savedComments: row.discussion_saved, totalComments: row.discussion_total },
    why: row.why,
    readLater: row.read_later_at !== null,
  };
}

export function toFullRecord(row: RecordRow, text: string, blocks: TextBlock[] | null = null, { aiConfigured = true }: ViewOptions = {}): FullRecord {
  return {
    ...toListItem(row, { aiConfigured }),
    kind: row.kind,
    tabTitle: row.tab_title,
    card: {
      title: row.title,
      description: row.description,
      siteName: row.site_name,
      pageType: row.page_type,
      publishedAt: row.published_at,
      imageUrl: row.image_url,
    },
    textSource: row.text_source,
    extractor: row.extractor,
    updatedAt: row.updated_at,
    refreshedAt: row.refreshed_at,
    text,
    blocks: row.kind === 'note' ? null : blocks,
    typeSource: row.type_source,
    ai: aiInfo(row),
    aiSentAt: row.ai_sent_at,
    processingError: row.ai_status === 'error' ? row.ai_error : null,
    aiConfigured,
  };
}

export const RECORD_ID = /^[A-Za-z0-9_-]{8,64}$/;

/** `filter=notes`, `filter=readLater`, `filter=article`…; иначе все записи. Неизвестное значение — null (400). */
export function filterParam(c: Context): RecordFilter | null {
  return parseRecordFilter(c.req.query('filter'));
}

/** JSON-тело запроса интерфейса; не JSON → null. */
export async function readJson(c: Context): Promise<{ ok: true; body: unknown } | { ok: false }> {
  try {
    return { ok: true, body: await c.req.json() };
  } catch {
    return { ok: false };
  }
}

function intParam(value: string | undefined, def: number, min: number, max: number): number {
  const n = value === undefined ? def : Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, n));
}

export function registerRecords(
  app: Hono,
  { repo, dataDir, embed = null, aiConfigured = () => true }: { repo: RecordsRepo; dataDir: string; embed?: EmbedService | null; aiConfigured?: () => boolean },
): void {
  app.get('/api/records', (c) => {
    const limit = intParam(c.req.query('limit'), 30, 1, 100);
    const beforeRaw = c.req.query('before');
    const before = beforeRaw !== undefined && /^\d+$/.test(beforeRaw) ? Number(beforeRaw) : null;
    if (beforeRaw !== undefined && before === null) return c.json({ error: 'bad_cursor' }, 400);
    const filter = filterParam(c);
    if (filter === null) return c.json({ error: 'bad_filter' }, 400);
    const rows = repo.feed(limit + 1, before, filter);
    const page = rows.slice(0, limit);
    const nextCursor = rows.length > limit ? String(page[page.length - 1]!.seq) : null;
    const view = { aiConfigured: aiConfigured() };
    const body: FeedResponse = { items: page.map((r) => toListItem(r, view)), nextCursor };
    return c.json(body);
  });

  app.get('/api/records/:id', (c) => {
    const id = c.req.param('id');
    const row = RECORD_ID.test(id) ? repo.get(id) : null;
    if (!row) return c.json({ error: 'not_found' }, 404);
    return c.json(toFullRecord(row, repo.text(id), repo.blocks(id), { aiConfigured: aiConfigured() }));
  });

  // Ручная смена типа закладки: главнее правил и AI; запись заново проходит AI-обработку.
  app.put('/api/records/:id/type', bodyLimit({ maxSize: 4096, onError: (c) => c.json({ error: 'body_too_large' }, 413) }), async (c) => {
    const id = c.req.param('id');
    const row = RECORD_ID.test(id) ? repo.get(id) : null;
    if (!row) return c.json({ error: 'not_found' }, 404);
    if (row.kind === 'note') return c.json({ error: 'note_type' }, 400);
    const read = await readJson(c);
    if (!read.ok) return c.json({ error: 'bad_json' }, 400);
    const checked = validateTypeChange(read.body);
    if (!checked.ok) return c.json({ error: 'bad_payload', field: checked.error }, 400);
    const updated = repo.changeType(id, checked.value.type);
    if (!updated) return c.json({ error: 'not_found' }, 404);
    const body: TypeChangeResponse = {
      id,
      type: checked.value.type,
      typeSource: 'manual',
      processing: processingState(updated, aiConfigured()),
      suggestion: ruleSuggestion({ host: updated.host, type: checked.value.type, rules: repo.rules.list(), dismissed: repo.rules.listDismissed() }),
    };
    return c.json(body);
  });

  // Похожие записи по уже посчитанным локальным векторам: без вызова AI и модели эмбеддингов.
  app.get('/api/records/:id/similar', (c) => {
    const id = c.req.param('id');
    const row = RECORD_ID.test(id) ? repo.get(id) : null;
    if (!row) return c.json({ error: 'not_found' }, 404);
    const result = similarRecords(repo, embed, id);
    const body: SimilarResponse = { state: result.state, items: result.hits.map((h) => h.item) };
    return c.json(body);
  });

  // «Зачем» (только закладки) и «прочитать позже» (любые записи) из карточки: правила те же, что у /api/capture/meta.
  app.patch('/api/records/:id', bodyLimit({ maxSize: 16_384, onError: (c) => c.json({ error: 'body_too_large' }, 413) }), async (c) => {
    const id = c.req.param('id');
    const row = RECORD_ID.test(id) ? repo.get(id) : null;
    if (!row) return c.json({ error: 'not_found' }, 404);
    const read = await readJson(c);
    if (!read.ok) return c.json({ error: 'bad_json' }, 400);
    const checked = validateRecordPatch(read.body);
    if (!checked.ok) return c.json({ error: 'bad_payload', field: checked.error }, 400);
    if (checked.value.why !== undefined && row.kind !== 'bookmark') return c.json({ error: 'bad_payload', field: 'why' }, 400);
    const updated = repo.setMeta(id, checked.value, new Date().toISOString());
    if (!updated) return c.json({ error: 'not_found' }, 404);
    const body: RecordPatchResponse = { id, why: updated.why, readLater: updated.read_later_at !== null };
    return c.json(body);
  });

  app.delete('/api/records/:id', (c) => {
    const id = c.req.param('id');
    const result = RECORD_ID.test(id) ? repo.delete(id) : { deleted: false, thumbName: null };
    if (!result.deleted) return c.json({ error: 'not_found' }, 404);
    // Файл — только после коммита.
    removeThumb(dataDir, result.thumbName);
    return c.json({ deleted: true });
  });
}
