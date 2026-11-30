import { CAPTURE_ID, LIMITS, UnsupportedPageError, clampChars, cleanUrl, isRecord, utf8Length, type ValidationResult } from './capture';

/** Заметки: заголовок и описание из текста, «Запомнить выделенное», тела запросов интерфейса. */

export const CAPTURE_SELECTION_PATH = '/api/capture/selection';

export const NOTE_TITLE_MAX = 120;
/** Заголовок по умолчанию (русский); интерфейс и сервер подставляют свой, по языку. */
export const NOTE_FALLBACK_TITLE = 'Заметка';
export const NOTE_DESCRIPTION_MAX = 300;

/** Откуда заметка: написана в приложении или «Запомнить выделенное». */
export type NoteSource = 'app' | 'selection';

const squashSpaces = (value: string): string => value.replace(/\s+/g, ' ').trim();

/** Первая непустая строка (пробелы схлопнуты) и всё, что после неё. */
export function noteFirstLine(text: string): { line: string; rest: string } {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const i = lines.findIndex((l) => l.trim() !== '');
  if (i < 0) return { line: '', rest: '' };
  return { line: squashSpaces(lines[i]!), rest: lines.slice(i + 1).join('\n') };
}

/**
 * Заголовок и описание заметки для списка.
 * Заголовок — первая непустая строка; длиннее 120 символов — обрезана по слову с «…»; пустой текст — «Заметка».
 * Описание — начало текста после заголовка (остаток длинной первой строки, затем следующие строки).
 */
export function noteParts(text: string, fallback: string = NOTE_FALLBACK_TITLE): { title: string; description: string | null } {
  const { line, rest } = noteFirstLine(text);
  if (line === '') return { title: fallback, description: null };
  let title = line;
  let overflow = '';
  if (line.length > NOTE_TITLE_MAX) {
    let cut = clampChars(line, NOTE_TITLE_MAX);
    const space = cut.lastIndexOf(' ');
    if (space >= NOTE_TITLE_MAX / 2) cut = cut.slice(0, space);
    title = `${cut.trimEnd()}…`;
    overflow = line.slice(cut.length);
  }
  const description = squashSpaces(`${overflow} ${rest}`);
  return { title, description: description === '' ? null : clampChars(description, NOTE_DESCRIPTION_MAX) };
}

export function noteTitle(text: string, fallback: string = NOTE_FALLBACK_TITLE): string {
  return noteParts(text, fallback).title;
}

/** Заголовок в 120 символов: длинный — обрезка по слову с «…» (как у `noteParts`). */
function clampNoteTitle(line: string): string {
  const value = squashSpaces(line);
  if (value.length <= NOTE_TITLE_MAX) return value;
  let cut = clampChars(value, NOTE_TITLE_MAX);
  const space = cut.lastIndexOf(' ');
  if (space >= NOTE_TITLE_MAX / 2) cut = cut.slice(0, space);
  return `${cut.trimEnd()}…`;
}

/**
 * Заголовок заметки из выделения: AI-заголовок → заголовок вкладки → первая содержательная строка
 * (хотя бы 3 буквы или цифры; «▸», «—», «•» и пустые строки пропускаются) → «Заметка».
 */
export function selectionNoteTitle({ aiTitle, tabTitle, text, fallback = NOTE_FALLBACK_TITLE }: { aiTitle: string | null; tabTitle: string | null; text: string; fallback?: string }): string {
  for (const candidate of [aiTitle, tabTitle]) {
    const title = clampNoteTitle(candidate ?? '');
    if (title !== '') return title;
  }
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    if ((line.match(/[\p{L}\p{N}]/gu)?.length ?? 0) < 3) continue;
    const title = clampNoteTitle(line);
    if (title !== '') return title;
  }
  return fallback;
}

/** Описание заметки из выделения до появления пересказа AI — начало всего выделения, 300 символов. */
export function selectionNoteDescription(text: string): string | null {
  const description = squashSpaces(text);
  return description === '' ? null : clampChars(description, NOTE_DESCRIPTION_MAX);
}

/** «Запомнить выделенное»: тело `POST /api/capture/selection`. */
export type SelectionPayload = {
  captureId: string;
  /** Время выделения. */
  capturedAt: string;
  url: string;
  tabTitle: string;
  text: string;
  textTruncated: boolean;
};

/**
 * Проверка тела `/api/capture/selection`. Текст не пустой и не больше `LIMITS.noteBytes`
 * (больше — `text_too_large`, сервер отвечает 413). Адрес проходит `cleanUrl` и возвращается очищенным.
 */
export function validateSelectionPayload(body: unknown): ValidationResult<SelectionPayload> | { ok: false; error: 'text_too_large' } {
  if (!isRecord(body)) return { ok: false, error: 'body is not an object' };
  const b = body;
  if (typeof b.captureId !== 'string' || !CAPTURE_ID.test(b.captureId)) return { ok: false, error: 'captureId' };
  if (typeof b.capturedAt !== 'string' || b.capturedAt.length > 64 || Number.isNaN(Date.parse(b.capturedAt))) return { ok: false, error: 'capturedAt' };
  if (typeof b.url !== 'string' || b.url.length === 0 || b.url.length > LIMITS.url) return { ok: false, error: 'url' };
  let url: string;
  try {
    url = cleanUrl(b.url);
  } catch (err) {
    if (err instanceof UnsupportedPageError) return { ok: false, error: 'url' };
    throw err;
  }
  if (typeof b.tabTitle !== 'string' || b.tabTitle.length > LIMITS.tabTitle) return { ok: false, error: 'tabTitle' };
  if (typeof b.text !== 'string' || b.text.trim() === '') return { ok: false, error: 'text' };
  if (utf8Length(b.text) > LIMITS.noteBytes) return { ok: false, error: 'text_too_large' };
  if (typeof b.textTruncated !== 'boolean') return { ok: false, error: 'textTruncated' };
  return {
    ok: true,
    value: { captureId: b.captureId.toLowerCase(), capturedAt: b.capturedAt, url, tabTitle: b.tabTitle, text: b.text, textTruncated: b.textTruncated },
  };
}

/** Тело `POST /api/notes` и `PATCH /api/notes/:id`. */
export type NoteInput = { text?: string; private?: boolean };

/**
 * Проверка тела заметки. `create`: текст обязателен. Пустой (из пробелов) текст — `text`,
 * больше `LIMITS.noteBytes` — `text_too_large`. Лишние поля — ошибка.
 */
export function validateNoteInput(body: unknown, mode: 'create' | 'patch'): ValidationResult<NoteInput> | { ok: false; error: 'text_too_large' } {
  if (!isRecord(body)) return { ok: false, error: 'body is not an object' };
  const extra = Object.keys(body).find((k) => k !== 'text' && k !== 'private');
  if (extra !== undefined) return { ok: false, error: `extra field ${extra}` };
  const value: NoteInput = {};
  if ('text' in body || mode === 'create') {
    if (typeof body.text !== 'string' || body.text.trim() === '') return { ok: false, error: 'text' };
    if (utf8Length(body.text) > LIMITS.noteBytes) return { ok: false, error: 'text_too_large' };
    value.text = body.text;
  }
  if ('private' in body) {
    if (typeof body.private !== 'boolean') return { ok: false, error: 'private' };
    value.private = body.private;
  }
  return { ok: true, value };
}

/** Ответ `POST /api/notes` — `{ id }`, `PATCH /api/notes/:id` — этот. */
export type NoteResponse = { id: string; private: boolean; updatedAt: string; aiSentAt: string | null };
/** Ответ `PATCH /api/records/:id`. */
export type RecordPatchResponse = { id: string; why: string | null; readLater: boolean };
