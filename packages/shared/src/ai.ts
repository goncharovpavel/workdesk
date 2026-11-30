import { isRecord } from './capture';
import type { Lang } from './lang';

/** Типы записей, результат AI-обработки, его проверка и ответы API обработки. */

export const RECORD_TYPES = ['article', 'discussion', 'service', 'tool', 'note', 'other'] as const;
export type RecordType = (typeof RECORD_TYPES)[number];

/** Типы, которые задают правила и AI: всё, кроме заметки. */
export const RULE_TYPES = ['article', 'discussion', 'service', 'tool', 'other'] as const;
export type RuleType = (typeof RULE_TYPES)[number];

/** Откуда тип: правило домена, AI, ручной выбор (этап 6), вид «заметка». */
export type TypeSource = 'rule' | 'ai' | 'manual' | 'note';

export const PRICING = ['free', 'paid', 'freemium', 'open-source'] as const;
export type Pricing = (typeof PRICING)[number];

/** Поля по типу: сервис и инструмент — what, useFor, pricing; обсуждение — about, keyPoints. */
export type AiFields = {
  what?: string;
  useFor?: string;
  pricing?: Pricing | null;
  about?: string;
  keyPoints?: string[];
};

/** Результат AI у записи (FullRecord.ai). У заметки нет заголовка. */
export type AiInfo = {
  title: string | null;
  summary: string;
  tags: string[];
  fields: AiFields;
  model: string;
  processedAt: string;
};

/** Состояние AI-обработки записи в списке: `off` — AI выключен или не нужен. */
export type ProcessingState = 'pending' | 'done' | 'error' | 'off';

export const AI_LIMITS = {
  title: 200,
  summary: 1000,
  tags: 8,
  tag: 40,
  field: 500,
  keyPoints: 5,
  keyPoint: 500,
  keywords: 16,
  keyword: 60,
} as const;

export type AiResult = {
  /** Только если тип спрашивали. */
  type?: RuleType;
  /** null у заметок из приложения; у закладок и заметок из выделения — заголовок AI. */
  title: string | null;
  summary: string;
  tags: string[];
  fields: AiFields;
  /** Слова и короткие фразы для поиска (RU/EN); в интерфейс не отдаются. */
  keywords: string[];
};

export type AiValidateOptions = {
  /** Спрашивали ли тип (нет правила, ручного выбора, это не заметка). */
  askType: boolean;
  /** Уже известный тип, если не спрашивали. */
  knownType: RecordType | null;
  /** Заметка: без типа. */
  note: boolean;
  /** Заметка из выделения: просим и сохраняем заголовок. */
  selectionNote?: boolean;
  /** Язык пересказа: `ru` (по умолчанию) или `en`. */
  lang?: Lang;
};

const CYRILLIC = /\p{Script=Cyrillic}/u;
const CYRILLIC_G = /\p{Script=Cyrillic}/gu;
const LATIN_G = /\p{Script=Latin}/gu;

/** Английский пересказ: кириллицы не больше, чем латиницы. */
function isEnglishText(text: string): boolean {
  return (text.match(CYRILLIC_G)?.length ?? 0) <= (text.match(LATIN_G)?.length ?? 0);
}

function cleanString(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const s = value.replace(/\s+/g, ' ').trim();
  if (s.length === 0 || s.length > max) return null;
  return s;
}

type Fail = { ok: false; error: string };
const fail = (error: string): Fail => ({ ok: false, error });

/** Ключевые слова: мусор отбрасывается, ответ из-за них не считается не по схеме. */
function cleanKeywords(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const s = item.replace(/\s+/g, ' ').trim().toLowerCase();
    if (s.length === 0 || s.length > AI_LIMITS.keyword) continue;
    if (out.includes(s)) continue;
    out.push(s);
    if (out.length >= AI_LIMITS.keywords) break;
  }
  return out;
}

/**
 * Проверка ответа AI по схеме. `raw` — текст ответа модели (JSON) или уже разобранный объект.
 * Лишние ключи игнорируются, поля чужого типа отбрасываются; пустой ответ или не JSON — не по схеме.
 */
export function validateAiResult(raw: unknown, opts: AiValidateOptions): { ok: true; value: AiResult } | Fail {
  let body: unknown = raw;
  if (typeof raw === 'string') {
    if (raw.trim() === '') return fail('empty response');
    try {
      body = JSON.parse(raw);
    } catch {
      return fail('response is not JSON');
    }
  }
  if (!isRecord(body)) return fail('response is not an object');

  let type: RecordType | null = opts.knownType;
  const result: AiResult = { title: null, summary: '', tags: [], fields: {}, keywords: [] };
  if (opts.askType && !opts.note) {
    if (typeof body.type !== 'string' || !(RULE_TYPES as readonly string[]).includes(body.type)) return fail('invalid type');
    type = body.type as RuleType;
    result.type = type as RuleType;
  }
  if (opts.note) type = 'note';

  if (!opts.note || opts.selectionNote === true) {
    const title = cleanString(body.title, AI_LIMITS.title);
    if (title === null) return fail('invalid title');
    result.title = title;
  }

  const summary = cleanString(body.summary, AI_LIMITS.summary);
  if (summary === null) return fail('invalid summary');
  if (opts.lang === 'en') {
    if (!isEnglishText(summary)) return fail('summary is not in English');
  } else if (!CYRILLIC.test(summary)) return fail('summary is not in Russian');
  result.summary = summary;

  if (!Array.isArray(body.tags)) return fail('invalid tags');
  const tags: string[] = [];
  for (const t of body.tags) {
    const tag = cleanString(t, AI_LIMITS.tag);
    if (tag === null) return fail('invalid tag');
    const lower = tag.toLowerCase();
    if (!tags.includes(lower)) tags.push(lower);
  }
  if (tags.length < 1 || tags.length > AI_LIMITS.tags) return fail(`${tags.length} tags, need 1–${AI_LIMITS.tags}`);
  result.tags = tags;

  if (type === 'service' || type === 'tool') {
    const what = cleanString(body.what, AI_LIMITS.field);
    const useFor = cleanString(body.useFor, AI_LIMITS.field);
    if (what === null) return fail('invalid what');
    if (useFor === null) return fail('invalid useFor');
    let pricing: Pricing | null = null;
    if (body.pricing !== undefined && body.pricing !== null) {
      if (typeof body.pricing !== 'string' || !(PRICING as readonly string[]).includes(body.pricing)) return fail('invalid pricing');
      pricing = body.pricing as Pricing;
    }
    result.fields = { what, useFor, pricing };
  } else if (type === 'discussion') {
    const about = cleanString(body.about, AI_LIMITS.field);
    if (about === null) return fail('invalid about');
    const rawPoints = body.keyPoints ?? [];
    if (!Array.isArray(rawPoints) || rawPoints.length > AI_LIMITS.keyPoints) return fail('invalid keyPoints');
    const keyPoints: string[] = [];
    for (const p of rawPoints) {
      const point = cleanString(p, AI_LIMITS.keyPoint);
      if (point === null) return fail('invalid keyPoints item');
      keyPoints.push(point);
    }
    result.fields = { about, keyPoints };
  }
  result.keywords = cleanKeywords(body.keywords);
  return { ok: true, value: result };
}

/**
 * Лёгкий ответ «только ключевые слова»: объект с непустым после чистки массивом `keywords`.
 * Пустой список — ошибка: повод повторить запрос по схеме.
 */
export function validateKeywordsResult(raw: unknown): { ok: true; value: string[] } | Fail {
  let body: unknown = raw;
  if (typeof raw === 'string') {
    if (raw.trim() === '') return fail('empty response');
    try {
      body = JSON.parse(raw);
    } catch {
      return fail('response is not JSON');
    }
  }
  if (!isRecord(body)) return fail('response is not an object');
  const keywords = cleanKeywords(body.keywords);
  if (keywords.length === 0) return fail('no keywords');
  return { ok: true, value: keywords };
}

// ---------- API обработки ----------

export type JobKind = 'embed' | 'ai';
export type JobStatus = 'pending' | 'running' | 'done' | 'error' | 'skipped';
export const JOB_STATUSES: readonly JobStatus[] = ['pending', 'running', 'done', 'error', 'skipped'];

export type EmbeddingsState = 'idle' | 'loading' | 'loaded' | 'unavailable';

export type ProcessingError = {
  recordId: string;
  title: string;
  kind: JobKind;
  error: string;
  attempts: number;
  at: string;
};

/** Записи по состоянию обработки: без задач в ошибке/очереди — готово. */
export type RecordsProcessingCounts = { total: number; ready: number; queued: number; failed: number };

/** `GET /api/processing`. Ключ AI не отдаётся никогда. */
export type ProcessingResponse = {
  ai: { configured: boolean; model: string };
  embeddings: { model: string; state: EmbeddingsState; reason: string | null };
  jobs: Record<JobKind, Record<JobStatus, number>>;
  /** Счётчики по записям (удалённые не считаются). */
  records: RecordsProcessingCounts;
  errors: ProcessingError[];
  /** Где лежит config.json — для подсказки «добавьте ключ». */
  configFile: string | null;
  /** Плагин: `version` — последняя версия, приславшая запрос с верным токеном (после запуска сервера), `built` — версия в `apps/extension/dist`. */
  extension: { version: string | null; seenAt: string | null; built: string | null };
};

export type RetryRequest = { recordId?: string; kind?: JobKind };
export type RetryResponse = { queued: number };

export type RuleItem = { domain: string; type: RuleType; createdAt: string };

export function validateRetryRequest(body: unknown): { ok: true; value: RetryRequest } | Fail {
  if (body === undefined || body === null) return { ok: true, value: {} };
  if (!isRecord(body)) return fail('body is not an object');
  const value: RetryRequest = {};
  if (body.recordId !== undefined) {
    if (typeof body.recordId !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(body.recordId)) return fail('recordId');
    value.recordId = body.recordId;
  }
  if (body.kind !== undefined) {
    if (body.kind !== 'embed' && body.kind !== 'ai') return fail('kind');
    value.kind = body.kind;
  }
  return { ok: true, value };
}
