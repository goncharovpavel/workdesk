import {
  CAPTURE_META_PATH,
  CAPTURE_PATH,
  CAPTURE_REPLACE_PATH,
  CAPTURE_SELECTION_PATH,
  LANGUAGE_HEADER,
  LIMITS,
  TOKEN_HEADER,
  isCaptureResponse,
  utf8Length,
  type CapturePayload,
  type CaptureResponse,
  type MetaPayload,
  type MetaResponse,
  type SelectionPayload,
} from '@workdesk/shared';
import type { ErrorReason } from './badge';
import type { SendOutcome } from './queue';
import type { Settings } from './settings';
import { versionHeader } from './version';

export const DELIVER_TIMEOUT_MS = 20_000;
export const RETRY_DELAY_MS = 2_000;

export class DeliveryError extends Error {
  constructor(
    readonly reason: ErrorReason,
    /** HTTP-статус; null — сеть или таймаут. */
    readonly status: number | null,
  ) {
    super(reason);
    this.name = 'DeliveryError';
  }
}

export type DeliverDeps = {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  sleep: (ms: number) => Promise<void>;
  timeoutMs?: number;
  retryDelayMs?: number;
  /** Значение заголовка `x-workdesk-language` из любого ответа сервера. */
  onLanguage?: (value: string | null) => void;
};

export type DeliverOptions = {
  /** Один повтор через 2 с при сети, таймауте или 5xx (по умолчанию да). Очередь шлёт без повтора: её повторяет alarm. */
  retry?: boolean;
};

type Attempt<T> = { kind: 'ok'; body: T } | { kind: 'retryable'; status: number | null } | { kind: 'fatal'; status: number };

async function attempt<T>(url: string, init: RequestInit, deps: DeliverDeps, check: (body: unknown) => body is T): Promise<Attempt<T>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? DELIVER_TIMEOUT_MS);
  try {
    const res = await deps.fetch(url, { ...init, signal: controller.signal });
    deps.onLanguage?.(res.headers?.get(LANGUAGE_HEADER) ?? null);
    if (res.status >= 500) return { kind: 'retryable', status: res.status };
    if (!res.ok) return { kind: 'fatal', status: res.status };
    const body: unknown = await res.json();
    if (!check(body)) return { kind: 'fatal', status: res.status };
    return { kind: 'ok', body };
  } catch {
    // Сеть, таймаут, отказ redirect: 'error'.
    return { kind: 'retryable', status: null };
  } finally {
    clearTimeout(timer);
  }
}

function reasonFor(status: number | null): ErrorReason {
  if (status === 401) return 'bad_token';
  if (status === 413) return 'too_large';
  if (status === null || status >= 500) return 'server_unreachable';
  return 'failed';
}

async function post<T>(settings: Settings, path: string, payload: unknown, deps: DeliverDeps, check: (body: unknown) => body is T, options: DeliverOptions): Promise<T> {
  const body = JSON.stringify(payload);
  if (utf8Length(body) > LIMITS.bodyBytes) throw new DeliveryError('too_large', null);
  const init: RequestInit = {
    method: 'POST',
    headers: { 'content-type': 'application/json', [TOKEN_HEADER]: settings.token, ...versionHeader() },
    body,
    redirect: 'error',
    credentials: 'omit',
    cache: 'no-store',
  };
  const url = `${settings.serverUrl}${path}`;
  let result = await attempt(url, init, deps, check);
  if (result.kind === 'retryable' && options.retry !== false) {
    await deps.sleep(deps.retryDelayMs ?? RETRY_DELAY_MS);
    result = await attempt(url, init, deps, check);
  }
  if (result.kind === 'ok') return result.body;
  throw new DeliveryError(reasonFor(result.status), result.status);
}

/**
 * POST закладки на сервер (`/api/capture` или `/api/capture/replace`). Сетевая ошибка, таймаут или 5xx — один повтор
 * через 2 с с тем же телом (тем же captureId); на 4xx повтора нет. Токен не попадает в ошибки и сообщения.
 */
export function deliver(settings: Settings, payload: CapturePayload, deps: DeliverDeps, options: DeliverOptions & { replace?: boolean } = {}): Promise<CaptureResponse> {
  return post(settings, options.replace ? CAPTURE_REPLACE_PATH : CAPTURE_PATH, payload, deps, isCaptureResponse, options);
}

/** POST выделения (`/api/capture/selection`): те же повторы и проверка ответа, что у закладки. */
export function deliverSelection(settings: Settings, payload: SelectionPayload, deps: DeliverDeps, options: DeliverOptions = {}): Promise<CaptureResponse> {
  return post(settings, CAPTURE_SELECTION_PATH, payload, deps, isCaptureResponse, options);
}

function isMetaResponse(value: unknown): value is MetaResponse {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return typeof v.recordId === 'string' && (v.why === null || typeof v.why === 'string') && typeof v.readLater === 'boolean';
}

/** POST «зачем» и «прочитать позже». 404 — нажатия (или записи) на сервере нет. */
export function deliverMeta(settings: Settings, payload: MetaPayload, deps: DeliverDeps, options: DeliverOptions = {}): Promise<MetaResponse> {
  return post(settings, CAPTURE_META_PATH, payload, deps, isMetaResponse, options);
}

/**
 * Ошибка отправки → решение очереди: сеть, таймаут, 5xx — оставить; 401 — оставить (токен можно исправить);
 * остальное (400, 413, 404 на meta, слишком большое тело) — удалить.
 */
export function sendOutcomeOf(err: unknown): SendOutcome {
  if (!(err instanceof DeliveryError)) return { kind: 'retryable', error: err instanceof Error ? err.message : String(err) };
  if (err.status === 401) return { kind: 'bad_token' };
  if (err.reason === 'server_unreachable') return { kind: 'retryable', error: err.status === null ? 'code:server_unreachable' : `code:server_status:${err.status}` };
  return { kind: 'drop', error: err.status === null ? err.reason : `response ${err.status}`, status: err.status };
}
