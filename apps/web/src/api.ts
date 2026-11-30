import type { Lang, BackupInfo, DismissResponse, FeedResponse, FullRecord, NoteResponse, ProcessingResponse, RecordFilter, RecordPatchResponse, RetryRequest, RetryResponse, RuleApplyResponse, RuleChangeResponse, RuleType, RulesResponse, SearchResponse, SimilarResponse, StorageResponse, TypeChangeResponse } from '@workdesk/shared';

/** Запросы к API своего сервера (same-origin). */

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly payload?: unknown,
  ) {
    super(`HTTP ${status}`);
    this.name = 'HttpError';
  }
}

async function failure(res: Response): Promise<HttpError> {
  let payload: unknown;
  try {
    payload = await res.json();
  } catch {
    payload = undefined;
  }
  return new HttpError(res.status, payload);
}

async function getJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, { signal, headers: { accept: 'application/json' } });
  if (!res.ok) throw await failure(res);
  return (await res.json()) as T;
}

async function sendJson<T>(method: 'POST' | 'PATCH' | 'PUT', url: string, body: unknown, init: RequestInit = {}): Promise<T> {
  const res = await fetch(url, { ...init, method, headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) throw await failure(res);
  return (await res.json()) as T;
}

function withFilter(params: URLSearchParams, filter: RecordFilter): URLSearchParams {
  if (filter !== 'all') params.set('filter', filter);
  return params;
}

export function fetchFeed(before: string | null, filter: RecordFilter = 'all', signal?: AbortSignal): Promise<FeedResponse> {
  const params = new URLSearchParams({ limit: '30' });
  if (before) params.set('before', before);
  return getJson(`/api/records?${withFilter(params, filter)}`, signal);
}

/** До 100 записей с отметкой «прочитать позже»: список для правой колонки и счётчик фильтра. */
export function fetchReadLater(signal?: AbortSignal): Promise<FeedResponse> {
  return getJson('/api/records?filter=readLater&limit=100', signal);
}

export function fetchSearch(q: string, filter: RecordFilter = 'all', signal?: AbortSignal): Promise<SearchResponse> {
  return getJson(`/api/search?${withFilter(new URLSearchParams({ q, limit: '20' }), filter)}`, signal);
}

/** Прогрев смысловой модели при открытии главной: ответ не ждём, ошибку молча пропускаем. */
export function warmSearch(): Promise<{ state?: string }> {
  return sendJson('POST', '/api/search/warm', {});
}

export function fetchRecord(id: string, signal?: AbortSignal): Promise<FullRecord> {
  return getJson(`/api/records/${encodeURIComponent(id)}`, signal);
}

export async function deleteRecord(id: string): Promise<void> {
  const res = await fetch(`/api/records/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!res.ok) throw new HttpError(res.status);
}

/** «Зачем» (закладки) и «прочитать позже». */
export function patchRecord(id: string, change: { why?: string | null; readLater?: boolean }): Promise<RecordPatchResponse> {
  return sendJson('PATCH', `/api/records/${encodeURIComponent(id)}`, change);
}

export function createNote(text: string, isPrivate: boolean, init?: RequestInit): Promise<{ id: string }> {
  return sendJson('POST', '/api/notes', { text, private: isPrivate }, init);
}

export function patchNote(id: string, change: { text?: string; private?: boolean }, init?: RequestInit): Promise<NoteResponse> {
  return sendJson('PATCH', `/api/notes/${encodeURIComponent(id)}`, change, init);
}

/** Firefox и Chrome не отправляют с `keepalive` тело больше 64 КБ. */
export const KEEPALIVE_MAX_BYTES = 60_000;

export function fetchProcessing(signal?: AbortSignal): Promise<ProcessingResponse> {
  return getJson('/api/processing', signal);
}

export function retryProcessing(req: RetryRequest = {}): Promise<RetryResponse> {
  return sendJson('POST', '/api/processing/retry', req);
}

export function fetchStorage(signal?: AbortSignal): Promise<StorageResponse> {
  return getJson('/api/storage', signal);
}

export function createBackup(): Promise<BackupInfo> {
  return sendJson('POST', '/api/backups', {});
}

export function fetchRules(signal?: AbortSignal): Promise<RulesResponse> {
  return getJson('/api/rules', signal);
}

/** Ручная смена типа закладки; в ответе — состояние обработки и предложение правила. */
export function changeType(id: string, type: RuleType): Promise<TypeChangeResponse> {
  return sendJson('PUT', `/api/records/${encodeURIComponent(id)}/type`, { type });
}

export function fetchSimilar(id: string, signal?: AbortSignal): Promise<SimilarResponse> {
  return getJson(`/api/records/${encodeURIComponent(id)}/similar`, signal);
}

export function addRule(domain: string, type: RuleType, move = false): Promise<RuleChangeResponse> {
  return sendJson('POST', '/api/rules', { domain, type, move });
}

export async function deleteRule(domain: string): Promise<void> {
  const res = await fetch(`/api/rules/${encodeURIComponent(domain)}`, { method: 'DELETE' });
  if (!res.ok) throw new HttpError(res.status);
}

export function applyRule(domain: string): Promise<RuleApplyResponse> {
  return sendJson('POST', `/api/rules/${encodeURIComponent(domain)}/apply`, {});
}

export function dismissRule(domain: string): Promise<DismissResponse> {
  return sendJson('POST', '/api/rules/dismissed', { domain });
}

export async function undismissRule(domain: string): Promise<void> {
  const res = await fetch(`/api/rules/dismissed/${encodeURIComponent(domain)}`, { method: 'DELETE' });
  if (!res.ok) throw new HttpError(res.status);
}

export function fetchLanguage(): Promise<{ language: Lang }> {
  return getJson('/api/settings/language');
}

export function saveLanguage(language: Lang): Promise<{ language: Lang }> {
  return sendJson('PUT', '/api/settings/language', { language });
}

export type AiSettings = { baseUrl: string; model: string; keySet: boolean; answersSame: boolean };
export type AiCheckResult = { ok: true } | { ok: false; reason: string };

export function fetchAiSettings(signal?: AbortSignal): Promise<AiSettings> {
  return getJson('/api/settings/ai', signal);
}

export function saveAiSettings(body: unknown): Promise<AiSettings> {
  return sendJson('PUT', '/api/settings/ai', body);
}

export function checkAiSettings(body: unknown): Promise<AiCheckResult> {
  return sendJson('POST', '/api/settings/ai/check', body);
}

/** Токен плагина: грузится только по «Показать» или «Скопировать». */
export function fetchExtensionToken(): Promise<{ token: string }> {
  return getJson('/api/settings/extension-token');
}
