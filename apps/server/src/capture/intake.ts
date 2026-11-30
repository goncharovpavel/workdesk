import crypto from 'node:crypto';
import type { Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import {
  CAPTURE_PATH,
  CAPTURE_PING_PATH,
  LIMITS,
  UnsupportedPageError,
  cleanUrl,
  urlKey,
  validateBlocks,
  validateCapturePayload,
  type CapturePayload,
  type CaptureResponse,
  type TextBlock,
} from '@workdesk/shared';
import { logWarn } from '../log';
import type { RecordsRepo } from '../records/repo';
import { decodeThumb, removeThumb, writeThumb } from '../thumbs';

/**
 * Блоки перед сохранением: проверяются против текста. Ошибка не ломает сохранение — пишем `blocks = NULL`
 * и одну строку в лог без текста страницы.
 */
export function checkedBlocks(payload: CapturePayload): TextBlock[] | null {
  if (payload.blocks === null) return null;
  const checked = validateBlocks(payload.blocks, payload.text);
  if (!checked.ok) {
    logWarn(`blocks dropped: ${checked.error}`);
    return null;
  }
  return checked.value;
}

export function newRecordId(): string {
  return crypto.randomBytes(16).toString('base64url');
}

export type IntakeResult = { status: 200; body: CaptureResponse } | { status: 400 | 413; body: { error: string } };

/**
 * Приём закладки. Порядок:
 * повтор captureId → прежний ответ; url_key уже есть → `exists` без изменений;
 * иначе миниатюра в файл и одна транзакция; если транзакция упала — файл удаляется,
 * при гонке возвращается результат победившего запроса.
 */
export function intake(repo: RecordsRepo, dataDir: string, payload: CapturePayload, now: () => Date = () => new Date()): IntakeResult {
  const previous = repo.findCapture(payload.captureId);
  if (previous) return { status: 200, body: repo.response(previous.status, previous.recordId) };

  let url: string;
  let key: string;
  try {
    url = cleanUrl(payload.url);
    key = urlKey(url);
  } catch (err) {
    if (err instanceof UnsupportedPageError) return { status: 400, body: { error: 'unsupported_url' } };
    throw err;
  }

  const existsAs = (recordId: string): IntakeResult => {
    try {
      repo.recordCapture(payload.captureId, recordId, 'exists', now().toISOString());
    } catch {
      // Тот же captureId успел записаться параллельно — отдаём его ответ.
      const again = repo.findCapture(payload.captureId);
      if (again) return { status: 200, body: repo.response(again.status, again.recordId) };
    }
    return { status: 200, body: repo.response('exists', recordId) };
  };

  const existing = repo.findBookmarkByKey(key);
  if (existing) return existsAs(existing);

  let thumbBytes: Buffer | null = null;
  if (payload.thumb !== null) {
    const thumb = decodeThumb(payload.thumb);
    if (!thumb.ok) return { status: 400, body: { error: thumb.error } };
    thumbBytes = thumb.bytes;
  }

  const thumbName = thumbBytes ? writeThumb(dataDir, thumbBytes) : null;
  const id = newRecordId();
  const createdAt = now().toISOString();
  try {
    repo.insertBookmark(
      {
        id,
        url,
        urlKey: key,
        host: new URL(url).hostname,
        tabTitle: payload.tabTitle,
        capturedAt: payload.capturedAt,
        createdAt,
        textSource: payload.text === '' ? 'none' : payload.textSource,
        extractor: payload.extractor,
        textTruncated: payload.textTruncated,
        thumbName,
        discussion: payload.discussion,
        card: payload.card,
        text: payload.text,
        blocks: checkedBlocks(payload),
      },
      payload.captureId,
    );
  } catch (err) {
    removeThumb(dataDir, thumbName);
    const winnerCapture = repo.findCapture(payload.captureId);
    if (winnerCapture) return { status: 200, body: repo.response(winnerCapture.status, winnerCapture.recordId) };
    const winner = repo.findBookmarkByKey(key);
    if (winner) return existsAs(winner);
    throw err;
  }
  return { status: 200, body: repo.response('saved', id) };
}

/** Тело запроса плагина: JSON и `validateCapturePayload` (общие для `/api/capture` и `/api/capture/replace`). */
export async function readCapturePayload(c: Context): Promise<{ ok: true; value: CapturePayload } | { ok: false; res: Response }> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return { ok: false, res: c.json({ error: 'bad_json' }, 400) };
  }
  const checked = validateCapturePayload(body);
  if (!checked.ok) {
    if (checked.error === 'text_too_large') return { ok: false, res: c.json({ error: 'text_too_large' }, 413) };
    return { ok: false, res: c.json({ error: 'bad_payload', field: checked.error }, 400) };
  }
  return { ok: true, value: checked.value };
}

export const captureBodyLimit = () => bodyLimit({ maxSize: LIMITS.bodyBytes, onError: (c) => c.json({ error: 'body_too_large' }, 413) });

/** Поддельная задержка приёма для e2e-снимка «Сохраняю…»; на поведение продукта не влияет. */
const CAPTURE_DELAY_MS = Math.max(0, Number.parseInt(process.env.WORKDESK_CAPTURE_DELAY_MS ?? '0', 10) || 0);
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export function registerIntake(app: Hono, { repo, dataDir }: { repo: RecordsRepo; dataDir: string }): void {
  // Токен проверяет accessControl; сюда доходят только запросы плагина с верным токеном.
  app.get(CAPTURE_PING_PATH, (c) => c.json({ ok: true }));

  app.post(CAPTURE_PATH, captureBodyLimit(), async (c) => {
    const read = await readCapturePayload(c);
    if (!read.ok) return read.res;
    if (CAPTURE_DELAY_MS > 0) await sleep(CAPTURE_DELAY_MS);
    const result = intake(repo, dataDir, read.value);
    return c.json(result.body, result.status);
  });
}
