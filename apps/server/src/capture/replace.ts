import type { Hono } from 'hono';
import { CAPTURE_REPLACE_PATH, UnsupportedPageError, cleanUrl, urlKey, type CapturePayload } from '@workdesk/shared';
import type { RecordsRepo } from '../records/repo';
import { decodeThumb, removeThumb, writeThumb } from '../thumbs';
import { captureBodyLimit, checkedBlocks, intake, readCapturePayload, type IntakeResult } from './intake';

/**
 * «Обновить закладку»: тот же адрес, новый снимок с новым captureId.
 * Повтор captureId → прежний ответ; закладки уже нет → обычное сохранение (`saved`).
 * Иначе новая миниатюра пишется новым файлом, затем одна транзакция; старый файл удаляется только после коммита,
 * а при ошибке транзакции удаляется новый. Без новой миниатюры остаётся прежняя.
 */
export function replace(repo: RecordsRepo, dataDir: string, payload: CapturePayload, now: () => Date = () => new Date()): IntakeResult {
  const previous = repo.findCapture(payload.captureId);
  if (previous) return { status: 200, body: repo.response(previous.status, previous.recordId) };

  let key: string;
  try {
    key = urlKey(cleanUrl(payload.url));
  } catch (err) {
    if (err instanceof UnsupportedPageError) return { status: 400, body: { error: 'unsupported_url' } };
    throw err;
  }
  const recordId = repo.findBookmarkByKey(key);
  if (!recordId) return intake(repo, dataDir, payload, now);

  let thumbBytes: Buffer | null = null;
  if (payload.thumb !== null) {
    const thumb = decodeThumb(payload.thumb);
    if (!thumb.ok) return { status: 400, body: { error: thumb.error } };
    thumbBytes = thumb.bytes;
  }
  const thumbName = thumbBytes ? writeThumb(dataDir, thumbBytes) : null;
  let previousThumb: string | null;
  try {
    ({ previousThumb } = repo.updateBookmark(
      {
        id: recordId,
        tabTitle: payload.tabTitle,
        capturedAt: payload.capturedAt,
        updatedAt: now().toISOString(),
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
    ));
  } catch (err) {
    removeThumb(dataDir, thumbName);
    // Тот же captureId успел записаться параллельно — его ответ.
    const winner = repo.findCapture(payload.captureId);
    if (winner) return { status: 200, body: repo.response(winner.status, winner.recordId) };
    // Запись удалили между проверкой и транзакцией — обычное сохранение.
    if (!repo.get(recordId)) return intake(repo, dataDir, payload, now);
    throw err;
  }
  removeThumb(dataDir, previousThumb);
  return { status: 200, body: repo.response('updated', recordId) };
}

export function registerReplace(app: Hono, { repo, dataDir }: { repo: RecordsRepo; dataDir: string }): void {
  app.post(CAPTURE_REPLACE_PATH, captureBodyLimit(), async (c) => {
    const read = await readCapturePayload(c);
    if (!read.ok) return read.res;
    const result = replace(repo, dataDir, read.value);
    return c.json(result.body, result.status);
  });
}
