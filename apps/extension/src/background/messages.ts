import type { Discussion, StoredInfo } from '@workdesk/shared';
import type { ErrorReason } from './badge';
import type { ThumbNote } from './capture';
import type { QueueStatus } from './queue';

/** Сообщения окошка (и страницы настроек) фону через `runtime.sendMessage`. */

/**
 * Сохранить активную вкладку. `captureId` создаёт окошко, чтобы поля можно было отправлять сразу,
 * ещё во время «Сохраняю…»: фон придержит их, пока сама закладка не дойдёт.
 */
export type SaveMessage = { type: 'save'; tabId: number; windowId: number; captureId: string };
/** Только тронутые поля. */
export type MetaMessage = { type: 'meta'; captureId: string; why?: string | null; readLater?: boolean };
/** «Обновить закладку» снимком, отложенным при «Уже в памяти». */
export type ReplaceMessage = { type: 'replace'; captureId: string };
export type QueueStatusMessage = { type: 'queue-status' };
export type FlushMessage = { type: 'flush' };

export type BackgroundMessage = SaveMessage | MetaMessage | ReplaceMessage | QueueStatusMessage | FlushMessage;

export type SaveOutcome = 'saved' | 'exists' | 'updated' | 'queued' | 'error' | 'setup';

/** Ответ на `save` и `replace`. */
export type SaveResult = {
  outcome: SaveOutcome;
  captureId: string;
  recordId: string | null;
  /** Адрес сервера для ссылки «Открыть в Workdesk». */
  serverUrl: string | null;
  reason?: ErrorReason;
  /** Текущие значения записи (при ответе сервера). */
  why?: string | null;
  readLater?: boolean;
  /** Что уже в памяти — при `exists`. */
  stored?: StoredInfo;
  /** Обсуждение на странице сейчас (снимок этого нажатия). */
  current?: Discussion | null;
  thumbNote?: ThumbNote;
};

export type MetaAck = { ok: boolean };
export type QueueStatusReply = QueueStatus;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Проверка входящего сообщения: фон не доверяет форме вслепую. */
export function parseMessage(value: unknown): BackgroundMessage | null {
  if (typeof value !== 'object' || value === null) return null;
  const m = value as Record<string, unknown>;
  const id = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);
  switch (m.type) {
    case 'save':
      return Number.isInteger(m.tabId) && Number.isInteger(m.windowId) && id(m.captureId)
        ? { type: 'save', tabId: m.tabId as number, windowId: m.windowId as number, captureId: (m.captureId as string).toLowerCase() }
        : null;
    case 'meta': {
      if (!id(m.captureId)) return null;
      const out: MetaMessage = { type: 'meta', captureId: m.captureId.toLowerCase() };
      if ('why' in m) {
        if (m.why !== null && typeof m.why !== 'string') return null;
        out.why = m.why as string | null;
      }
      if ('readLater' in m) {
        if (typeof m.readLater !== 'boolean') return null;
        out.readLater = m.readLater;
      }
      return out;
    }
    case 'replace':
      return id(m.captureId) ? { type: 'replace', captureId: m.captureId.toLowerCase() } : null;
    case 'queue-status':
    case 'flush':
      return { type: m.type };
    default:
      return null;
  }
}
