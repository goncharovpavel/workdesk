import {
  LIMITS,
  clampChars,
  cleanUrl,
  normalizeCard,
  truncateBlocks,
  truncateUtf8,
  type CapturePayload,
} from '@workdesk/shared';
import type { PageSnapshot } from '../page/index';
import type { ErrorReason } from './badge';

export type TabInfo = { id: number; windowId: number; url?: string; title?: string };

export class CaptureError extends Error {
  constructor(readonly reason: ErrorReason) {
    super(reason);
    this.name = 'CaptureError';
  }
}

export type CaptureDeps = {
  /** `tabs.captureVisibleTab(windowId)` → data URL. */
  captureVisible(windowId: number): Promise<string>;
  /** id активной вкладки окна (`tabs.query({active: true, windowId})`). */
  activeTabId(windowId: number): Promise<number | undefined>;
  /** JPEG base64 в пределах лимита или null. */
  makeThumbnail(dataUrl: string): Promise<string | null>;
  /** `scripting.executeScript` скрипта `page` в `tabId`. */
  injectPage(tabId: number): Promise<PageSnapshot>;
  /** Адрес (если виден: после ухода со страницы activeTab снимается и адрес скрыт) и статус загрузки вкладки. */
  tabState(tabId: number): Promise<{ url?: string; status?: string }>;
  now(): Date;
  log?(message: string): void;
};

export type ThumbNote = 'ok' | 'tab_switched' | 'too_large' | 'failed';

export type Snapshot = {
  payload: CapturePayload;
  thumbNote: ThumbNote;
  thumbBytes: number;
};

const HTTP = /^https?:/i;

const withoutHash = (url: string): string => {
  const i = url.indexOf('#');
  return i < 0 ? url : url.slice(0, i);
};

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * Снимок вкладки по жесту → `CapturePayload`, без отправки. Строго по порядку:
 * 1. служебный адрес → ошибка без вызовов;
 * 2. скриншот — первым; сразу после него проверка, что вкладка всё ещё активна (иначе миниатюра отбрасывается);
 * 3. снимок страницы в `tab.id`; если страница сменилась — ошибка;
 * 4. тело запроса.
 */
export async function captureTab(tab: TabInfo, captureId: string, deps: CaptureDeps): Promise<Snapshot> {
  const url = tab.url ?? '';
  if (!HTTP.test(url)) throw new CaptureError('restricted');
  const capturedAt = deps.now().toISOString();

  let shot: string;
  try {
    shot = await deps.captureVisible(tab.windowId);
  } catch (err) {
    deps.log?.(`скриншот: ${message(err)}`);
    throw new CaptureError('restricted');
  }
  let switched = false;
  try {
    switched = (await deps.activeTabId(tab.windowId)) !== tab.id;
  } catch {
    switched = true;
  }

  let thumb: string | null = null;
  let thumbNote: ThumbNote = 'tab_switched';
  if (!switched) {
    try {
      thumb = await deps.makeThumbnail(shot);
      thumbNote = thumb ? 'ok' : 'too_large';
    } catch (err) {
      deps.log?.(`миниатюра: ${message(err)}`);
      thumbNote = 'failed';
    }
  }

  let snap: PageSnapshot;
  try {
    snap = await deps.injectPage(tab.id);
  } catch (err) {
    deps.log?.(`внедрение: ${message(err)}`);
    // Ушли со страницы — activeTab снят или документ выгружается: это «страница сменилась», а не запрет Firefox.
    const now = await deps.tabState(tab.id).catch(() => ({ url: undefined, status: undefined }));
    const same = now.url !== undefined && withoutHash(now.url) === withoutHash(url) && now.status !== 'loading';
    throw new CaptureError(same ? 'restricted' : 'page_changed');
  }
  if (withoutHash(snap.href) !== withoutHash(url)) throw new CaptureError('page_changed');
  if (snap.error) deps.log?.(`снимок: ${snap.error}`);

  let cleaned: string;
  try {
    cleaned = cleanUrl(url);
  } catch {
    throw new CaptureError('restricted');
  }
  if (cleaned.length > LIMITS.url) throw new CaptureError('too_large');
  const text = truncateUtf8(snap.text);
  const payload: CapturePayload = {
    captureId,
    capturedAt,
    url: cleaned,
    tabTitle: clampChars((tab.title ?? snap.title ?? '').trim(), LIMITS.tabTitle),
    card: normalizeCard(snap.card, cleaned),
    text: text.text,
    blocks: truncateBlocks(snap.blocks, text.text.length),
    textSource: snap.textSource,
    extractor: snap.extractor,
    textTruncated: snap.textTruncated || text.truncated,
    discussion: snap.discussion,
    thumb,
  };

  return { payload, thumbNote, thumbBytes: thumb ? Math.floor((thumb.length * 3) / 4) : 0 };
}

/** Пометка в подсказке кнопки, если миниатюры нет. */
export const THUMB_NOTES: Record<ThumbNote, string | undefined> = {
  ok: undefined,
  tab_switched: 'без миниатюры: вкладка сменилась',
  too_large: 'без миниатюры: слишком большая',
  failed: 'без миниатюры',
};
