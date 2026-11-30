import { LIMITS, UnsupportedPageError, clampChars, cleanUrl, truncateUtf8, type SelectionPayload } from '@workdesk/shared';
import type { BadgeState, ErrorReason } from './badge';
import { QueueFullError, type OpResult } from './queue';
import type { SaveEnv } from './save';

/** «Запомнить выделенное»: текст выделения → операция `selection` в очереди → заметка на сервере. */

export const MENU_REMEMBER_SELECTION = 'remember-selection';
export const MENU_REMEMBER_SELECTION_TITLE = 'Запомнить выделенное';

/**
 * Текст выделения в документе кадра. Внедряется в кадр через `scripting.executeScript({ func })`,
 * поэтому самодостаточна: ни импортов, ни внешних переменных. В поле ввода `getSelection()` пуст —
 * берётся `selectionStart`/`selectionEnd` активного элемента.
 */
export function readSelection(doc: Document = document): string {
  const el = doc.activeElement as (HTMLElement & { value?: unknown; selectionStart?: unknown; selectionEnd?: unknown }) | null;
  const tag = el?.tagName?.toLowerCase();
  if (el && (tag === 'textarea' || tag === 'input') && typeof el.value === 'string') {
    const start = el.selectionStart;
    const end = el.selectionEnd;
    if (typeof start === 'number' && typeof end === 'number' && end > start) return el.value.slice(start, end);
  }
  const selection = doc.defaultView?.getSelection();
  return selection ? selection.toString() : '';
}

/** `\r\n` → `\n`, края обрезаны, не больше одной пустой строки подряд; обрезка по `LIMITS.noteBytes` с флагом. */
export function normalizeSelection(raw: string, maxBytes: number = LIMITS.noteBytes): { text: string; truncated: boolean } {
  const text = raw
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return truncateUtf8(text, maxBytes);
}

export type SelectionSource = 'frame' | 'selectionText' | 'none';

/**
 * Firefox 160 отдаёт в `info.selectionText` не больше 16 384 символов (проверено в сквозном прогоне):
 * запасной путь такой длины считается обрезанным.
 */
export const SELECTION_TEXT_MAX = 16_384;

export type SelectionDeps = {
  /** Внедрение `readSelection` в кадр; null — не удалось (кадр чужого сайта, просмотрщик PDF, служебная страница). */
  injectSelection(tabId: number, frameId: number): Promise<string | null>;
  now(): Date;
};

export type SelectionClick = {
  tabId: number;
  frameId: number;
  /** `info.selectionText` меню: запасной путь. */
  selectionText: string | undefined;
  tabUrl: string | undefined;
  tabTitle: string | undefined;
};

/** Текст выделения: сначала из кадра, иначе `info.selectionText`. */
export async function selectionText(click: SelectionClick, deps: SelectionDeps): Promise<{ raw: string; source: SelectionSource }> {
  let injected: string | null = null;
  try {
    injected = await deps.injectSelection(click.tabId, click.frameId);
  } catch {
    injected = null;
  }
  if (injected !== null && injected.trim() !== '') return { raw: injected, source: 'frame' };
  if (click.selectionText && click.selectionText.trim() !== '') return { raw: click.selectionText, source: 'selectionText' };
  return { raw: '', source: 'none' };
}

export type SelectionResult =
  | { outcome: 'saved'; recordId: string; source: SelectionSource }
  | { outcome: 'queued'; source: SelectionSource }
  | { outcome: 'setup' }
  | { outcome: 'error'; reason: ErrorReason };

function deliveredState(result: OpResult): { state: BadgeState; out: 'saved' | 'queued' | 'error'; recordId?: string; reason?: ErrorReason } {
  switch (result.kind) {
    case 'delivered':
      return { state: { kind: 'noted' }, out: 'saved', recordId: result.response.recordId };
    case 'queued':
    case 'busy':
      return { state: { kind: 'queued' }, out: 'queued' };
    case 'bad_token':
      return { state: { kind: 'error', reason: 'bad_token_queued' }, out: 'error', reason: 'bad_token_queued' };
    case 'dropped': {
      const reason: ErrorReason = result.status === 413 ? 'too_large' : result.status === 400 ? 'restricted' : 'failed';
      return { state: { kind: 'error', reason }, out: 'error', reason };
    }
  }
}

/**
 * Пункт меню «Запомнить выделенное». Без скриншота и окошка, статус — на значке вкладки.
 * Без токена или доступа к localhost — открываются настройки. Заметка записывается в очередь до отправки.
 */
export async function rememberSelection(click: SelectionClick, env: SaveEnv, deps: SelectionDeps): Promise<SelectionResult> {
  const settings = await env.settings();
  if (!settings.token || !(await env.hasServerAccess())) {
    await env.openOptions();
    return { outcome: 'setup' };
  }
  const badge = (state: BadgeState) => env.badge(click.tabId, state).catch(() => undefined);
  const fail = async (reason: ErrorReason): Promise<SelectionResult> => {
    env.log?.(`выделение не сохранено: ${reason}`);
    await badge({ kind: 'error', reason });
    return { outcome: 'error', reason };
  };
  const capturedAt = deps.now().toISOString();
  void badge({ kind: 'saving' });

  let url: string;
  try {
    url = cleanUrl(click.tabUrl ?? '');
  } catch (err) {
    if (err instanceof UnsupportedPageError) return fail('restricted');
    throw err;
  }
  if (url.length > LIMITS.url) return fail('restricted');

  const { raw, source } = await selectionText(click, deps);
  const normalized = normalizeSelection(raw);
  const text = normalized.text;
  const truncated = normalized.truncated || (source === 'selectionText' && raw.length >= SELECTION_TEXT_MAX);
  // Только длины, без текста: по ним видно, обрезает ли Firefox `selectionText`.
  env.log?.(`выделение: источник ${source}, ${raw.length} симв., selectionText ${click.selectionText?.length ?? 0} симв.`);
  if (text === '') return fail('empty_selection');

  const payload: SelectionPayload = {
    captureId: env.randomId(),
    capturedAt,
    url,
    tabTitle: clampChars(click.tabTitle ?? '', LIMITS.tabTitle),
    text,
    textTruncated: truncated,
  };
  let op;
  try {
    op = await env.queue.add('selection', payload, { reserve: true });
  } catch (err) {
    return fail(err instanceof QueueFullError ? 'queue_full' : 'failed');
  }
  const d = deliveredState(await env.queue.deliverNow(op));
  await badge(d.state);
  if (d.out === 'saved') return { outcome: 'saved', recordId: d.recordId!, source };
  if (d.out === 'queued') return { outcome: 'queued', source };
  return { outcome: 'error', reason: d.reason! };
}
