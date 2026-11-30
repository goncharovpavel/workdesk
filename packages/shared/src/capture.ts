/**
 * Контракт захвата: общий для плагина и сервера.
 * Плагину достаточно типов и обрезки по лимитам; сервер обязательно проверяет тело `validateCapturePayload`.
 */

import type { TextBlock } from './blocks';

export const LIMITS = {
  /** Текст страницы, байт UTF-8. */
  textBytes: 1_000_000,
  /**
   * Тело запроса `/api/capture`, байт. 1 МБ текста в JSON (с экранированием до 2 МБ) +
   * 8000 блоков (около 0,6 МБ) + миниатюра 300 КБ в base64 (0,4 МБ) + карточка.
   */
  bodyBytes: 4_000_000,
  /** Блоков разметки в тексте. */
  blocks: 8000,
  /** Отрезков кода в одном блоке. */
  blockCode: 64,
  /** Отрезков кода во всей записи: ограничивает и тело, и число `<code>` в карточке. */
  codeSpans: 20_000,
  /** Миниатюра JPEG, байт (после декодирования base64). */
  thumbBytes: 300_000,
  thumbWidth: 640,
  url: 4096,
  tabTitle: 500,
  /** «Зачем», символов. */
  why: 1000,
  /** Текст заметки (в том числе из выделения), байт UTF-8. */
  noteBytes: 200_000,
  card: {
    title: 500,
    description: 2000,
    siteName: 200,
    pageType: 100,
    publishedAt: 64,
    imageUrl: 2048,
  },
} as const;

export type PageCard = {
  title: string | null;
  description: string | null;
  siteName: string | null;
  pageType: string | null;
  publishedAt: string | null;
  imageUrl: string | null;
};

export const CARD_FIELDS = ['title', 'description', 'siteName', 'pageType', 'publishedAt', 'imageUrl'] as const satisfies readonly (keyof PageCard)[];

export type RawCard = Partial<Record<keyof PageCard, unknown>>;

export type TextSource = 'extractor' | 'readability' | 'visible' | 'none';
export const TEXT_SOURCES: readonly TextSource[] = ['extractor', 'readability', 'visible', 'none'];

export type Discussion = { savedComments: number; totalComments: number | null };

export type CapturePayload = {
  captureId: string;
  capturedAt: string;
  url: string;
  tabTitle: string;
  card: PageCard;
  text: string;
  /** Разметка поверх `text`; null — обычный текст (старый плагин, экстрактор, битые блоки). */
  blocks: TextBlock[] | null;
  textSource: TextSource;
  extractor: string | null;
  textTruncated: boolean;
  discussion: Discussion | null;
  /** JPEG в base64 (без префикса data:). */
  thumb: string | null;
};

export type CaptureStatus = 'saved' | 'exists' | 'updated';
export const CAPTURE_STATUSES: readonly CaptureStatus[] = ['saved', 'exists', 'updated'];

/** Что уже лежит в памяти: приходит только при `exists`. */
export type StoredInfo = {
  /** Когда запись появилась в памяти; «Обновить» его не меняет. */
  createdAt: string;
  capturedAt: string | null;
  updatedAt: string;
  textChars: number;
  cardOnly: boolean;
  discussion: Discussion | null;
};

/**
 * Ответ `/api/capture` и `/api/capture/replace`. Повтор captureId возвращает прежний `status`,
 * а `why`, `readLater` и `stored` — текущие.
 */
export type CaptureResponse = {
  status: CaptureStatus;
  recordId: string;
  why: string | null;
  readLater: boolean;
  stored?: StoredInfo;
};

export const CAPTURE_PATH = '/api/capture';
export const CAPTURE_PING_PATH = '/api/capture/ping';
export const CAPTURE_REPLACE_PATH = '/api/capture/replace';
export const CAPTURE_META_PATH = '/api/capture/meta';

/** Поля окошка: передаются только тронутые. `why: null` стирает текст. */
export type MetaPayload = { captureId: string; why?: string | null; readLater?: boolean };
export type MetaResponse = { recordId: string; why: string | null; readLater: boolean };

const utf8 = new TextEncoder();

export function utf8Length(value: string): number {
  return utf8.encode(value).length;
}

/** Обрезка по байтам UTF-8: по границе абзаца, если она недалеко, иначе по границе символа. */
export function truncateUtf8(text: string, maxBytes: number = LIMITS.textBytes): { text: string; truncated: boolean } {
  const buffer = new Uint8Array(maxBytes);
  const { read } = new TextEncoder().encodeInto(text, buffer);
  if (read >= text.length) return { text, truncated: false };
  let cut = text.slice(0, read);
  const paragraph = cut.lastIndexOf('\n\n');
  if (paragraph > cut.length * 0.8) cut = cut.slice(0, paragraph);
  return { text: cut.trimEnd(), truncated: true };
}

/** Обрезка по числу символов (кодовых точек), без разрыва суррогатной пары. */
export function clampChars(value: string, max: number): string {
  if (value.length <= max) return value;
  let cut = value.slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
  return cut;
}

function squash(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const s = value.replace(/\s+/g, ' ').trim();
  return s === '' ? null : s;
}

/** http/https без логина и пароля; иначе null. */
export function safeHttpUrl(value: string, base?: string): string | null {
  let parsed: URL;
  try {
    parsed = base === undefined ? new URL(value) : new URL(value, base);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (parsed.username !== '' || parsed.password !== '') return null;
  return parsed.toString();
}

/** Карточка: пробелы схлопнуты, пустое → null, обрезка по лимитам, проверка адреса картинки и даты. */
export function normalizeCard(raw: RawCard | null | undefined, pageUrl: string): PageCard {
  const r = raw ?? {};
  const field = (key: keyof PageCard): string | null => {
    const s = squash(r[key]);
    return s === null ? null : clampChars(s, LIMITS.card[key]);
  };
  const card: PageCard = {
    title: field('title'),
    description: field('description'),
    siteName: field('siteName'),
    pageType: field('pageType'),
    publishedAt: null,
    imageUrl: null,
  };
  const published = squash(r.publishedAt);
  if (published !== null) {
    const ms = Date.parse(published);
    card.publishedAt = Number.isNaN(ms) ? null : new Date(ms).toISOString();
  }
  const image = squash(r.imageUrl);
  if (image !== null) {
    const resolved = safeHttpUrl(image, pageUrl);
    card.imageUrl = resolved !== null && resolved.length <= LIMITS.card.imageUrl ? resolved : null;
  }
  return card;
}

export class UnsupportedPageError extends Error {
  constructor() {
    super('this page cannot be saved');
    this.name = 'UnsupportedPageError';
  }
}

const REDDIT_HOST = /(^|\.)reddit\.com$/i;
const REDDIT_CHALLENGE_PARAMS = ['js_challenge', 'jsc_token', 'solution'];

/** Сохраняемый адрес: только http/https, без логина и пароля, на Reddit — без параметров JS-проверки. */
export function cleanUrl(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new UnsupportedPageError();
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new UnsupportedPageError();
  parsed.username = '';
  parsed.password = '';
  if (REDDIT_HOST.test(parsed.hostname)) {
    for (const name of REDDIT_CHALLENGE_PARAMS) parsed.searchParams.delete(name);
  }
  return parsed.toString();
}

const TRACKING_PARAM = /^(utm_.*|fbclid|gclid)$/i;

function redditPostId(parsed: URL): string | null {
  const host = parsed.hostname.toLowerCase();
  if (host === 'redd.it' || host.endsWith('.redd.it')) {
    const m = /^\/([a-z0-9]+)\/?$/i.exec(parsed.pathname);
    return m?.[1] ? m[1].toLowerCase() : null;
  }
  if (REDDIT_HOST.test(host)) {
    const m = /\/comments\/([a-z0-9]+)(\/|$)/i.exec(parsed.pathname);
    return m?.[1] ? m[1].toLowerCase() : null;
  }
  return null;
}

/** Ключ дублей (раздел 3 плана). Бросает UnsupportedPageError на не-http(s). */
export function urlKey(url: string): string {
  const parsed = new URL(cleanUrl(url));
  const postId = redditPostId(parsed);
  if (postId) return `reddit:${postId}`;

  // URL уже убирает порт по умолчанию и приводит хост к нижнему регистру.
  const keep = [...parsed.searchParams].filter(([name]) => !TRACKING_PARAM.test(name));
  const query = keep.length > 0 ? `?${new URLSearchParams(keep).toString()}` : '';
  const hash = parsed.hash.startsWith('#/') || parsed.hash.startsWith('#!') ? parsed.hash : '';
  const path = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.protocol}//${parsed.host}${path}${query}${hash}`;
}

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; error: string };

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export const CAPTURE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

function optionalString(value: unknown, max: number): value is string | null {
  return value === null || (typeof value === 'string' && value.length <= max);
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 10_000_000;
}

/**
 * Проверка тела `/api/capture`. Текст больше лимита — отдельная ошибка `text_too_large` (сервер отвечает 413).
 */
export function validateCapturePayload(body: unknown): ValidationResult<CapturePayload> | { ok: false; error: 'text_too_large' } {
  if (!isRecord(body)) return { ok: false, error: 'body is not an object' };
  const b = body;
  if (typeof b.captureId !== 'string' || !CAPTURE_ID.test(b.captureId)) return { ok: false, error: 'captureId' };
  if (typeof b.capturedAt !== 'string' || b.capturedAt.length > 64 || Number.isNaN(Date.parse(b.capturedAt))) return { ok: false, error: 'capturedAt' };
  if (typeof b.url !== 'string' || b.url.length === 0 || b.url.length > LIMITS.url) return { ok: false, error: 'url' };
  if (typeof b.tabTitle !== 'string' || b.tabTitle.length > LIMITS.tabTitle) return { ok: false, error: 'tabTitle' };
  if (!isRecord(b.card)) return { ok: false, error: 'card' };
  for (const key of CARD_FIELDS) {
    if (!optionalString(b.card[key] ?? null, LIMITS.card[key])) return { ok: false, error: `card.${key}` };
  }
  if (typeof b.text !== 'string') return { ok: false, error: 'text' };
  if (utf8Length(b.text) > LIMITS.textBytes) return { ok: false, error: 'text_too_large' };
  // Содержимое блоков проверяется отдельно против текста: ошибка не ломает сохранение (blocks = null).
  if (b.blocks !== undefined && b.blocks !== null && !Array.isArray(b.blocks)) return { ok: false, error: 'blocks' };
  if (typeof b.textSource !== 'string' || !TEXT_SOURCES.includes(b.textSource as TextSource)) return { ok: false, error: 'textSource' };
  if (!optionalString(b.extractor, 64)) return { ok: false, error: 'extractor' };
  if (typeof b.textTruncated !== 'boolean') return { ok: false, error: 'textTruncated' };
  let discussion: Discussion | null = null;
  if (b.discussion !== null) {
    if (!isRecord(b.discussion)) return { ok: false, error: 'discussion' };
    const { savedComments, totalComments } = b.discussion;
    if (!isCount(savedComments)) return { ok: false, error: 'discussion.savedComments' };
    if (totalComments !== null && !isCount(totalComments)) return { ok: false, error: 'discussion.totalComments' };
    discussion = { savedComments, totalComments };
  }
  if (b.thumb !== null && (typeof b.thumb !== 'string' || b.thumb.length === 0 || !BASE64.test(b.thumb))) return { ok: false, error: 'thumb' };

  const card = Object.fromEntries(CARD_FIELDS.map((k) => [k, (b.card as Record<string, unknown>)[k] ?? null])) as PageCard;
  return {
    ok: true,
    value: {
      captureId: b.captureId.toLowerCase(),
      capturedAt: b.capturedAt,
      url: b.url,
      tabTitle: b.tabTitle,
      card,
      text: b.text,
      blocks: Array.isArray(b.blocks) ? (b.blocks as TextBlock[]) : null,
      textSource: b.textSource as TextSource,
      extractor: b.extractor,
      textTruncated: b.textTruncated,
      discussion,
      thumb: b.thumb as string | null,
    },
  };
}

/** «Зачем»: обрезка по краям, пустое → null. */
export function normalizeWhy(value: string | null): string | null {
  if (value === null) return null;
  const s = value.trim();
  return s === '' ? null : s;
}

/** Поля «зачем» и «прочитать позже» из тела: общая часть `/api/capture/meta` и `PATCH /api/records/:id`. */
function readMetaFields(body: Record<string, unknown>): ValidationResult<MetaFieldsInput> {
  const value: MetaFieldsInput = {};
  if ('why' in body) {
    if (body.why !== null && typeof body.why !== 'string') return { ok: false, error: 'why' };
    const why = normalizeWhy(body.why as string | null);
    if (why !== null && why.length > LIMITS.why) return { ok: false, error: 'why' };
    value.why = why;
  }
  if ('readLater' in body) {
    if (typeof body.readLater !== 'boolean') return { ok: false, error: 'readLater' };
    value.readLater = body.readLater;
  }
  return { ok: true, value };
}

export type MetaFieldsInput = { why?: string | null; readLater?: boolean };

function extraKey(body: Record<string, unknown>, allowed: readonly string[]): string | null {
  return Object.keys(body).find((key) => !allowed.includes(key)) ?? null;
}

/** Проверка тела `/api/capture/meta`: только `captureId`, `why`, `readLater`; лишние поля — ошибка. */
export function validateMetaPayload(body: unknown): ValidationResult<MetaPayload> {
  if (!isRecord(body)) return { ok: false, error: 'body is not an object' };
  const extra = extraKey(body, ['captureId', 'why', 'readLater']);
  if (extra !== null) return { ok: false, error: `extra field ${extra}` };
  if (typeof body.captureId !== 'string' || !CAPTURE_ID.test(body.captureId)) return { ok: false, error: 'captureId' };
  const fields = readMetaFields(body);
  if (!fields.ok) return fields;
  return { ok: true, value: { captureId: body.captureId.toLowerCase(), ...fields.value } };
}

/** Проверка тела `PATCH /api/records/:id`: те же правила, что у `/api/capture/meta`, без captureId. */
export function validateRecordPatch(body: unknown): ValidationResult<MetaFieldsInput> {
  if (!isRecord(body)) return { ok: false, error: 'body is not an object' };
  const extra = extraKey(body, ['why', 'readLater']);
  if (extra !== null) return { ok: false, error: `extra field ${extra}` };
  return readMetaFields(body);
}

/** Ответ сервера на захват: проверка формы (плагин не доверяет телу вслепую). */
export function isCaptureResponse(value: unknown): value is CaptureResponse {
  if (!isRecord(value)) return false;
  if (typeof value.status !== 'string' || !CAPTURE_STATUSES.includes(value.status as CaptureStatus)) return false;
  if (typeof value.recordId !== 'string') return false;
  if (value.why !== null && typeof value.why !== 'string') return false;
  if (typeof value.readLater !== 'boolean') return false;
  if (value.stored !== undefined) {
    const s = value.stored;
    if (!isRecord(s) || typeof s.createdAt !== 'string' || typeof s.updatedAt !== 'string' || typeof s.textChars !== 'number' || typeof s.cardOnly !== 'boolean') return false;
    if (s.capturedAt !== null && typeof s.capturedAt !== 'string') return false;
    if (s.discussion !== null && !isRecord(s.discussion)) return false;
  }
  return true;
}
