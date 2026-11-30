import type { Discussion, StoredInfo } from '@workdesk/shared';
import { errorText } from '../background/badge';
import { getLang, locale, m, plural } from '../i18n';
import type { SaveResult } from '../background/messages';

/** Текст окошка по итогу: чистые функции. */

export type Phase = 'saving' | 'updating' | 'done';

export type PopupTone = 'busy' | 'ok' | 'queued' | 'danger';

export type PopupView = {
  status: string;
  /** Символ статуса: `✓`, `◷`, `!` или ничего (идёт сохранение). */
  icon: '✓' | '◷' | '!' | null;
  /** Цвет текста статуса: чернила, карандаш или опасность. */
  tone: PopupTone;
  /** Строка-пояснение под статусом (очередь, неверный токен). */
  note: string | null;
  /** Поля «Зачем?» и «Прочитать позже»: доступны и во время «Сохраняю…»; при ошибке и настройке — нет. */
  fieldsEnabled: boolean;
  /** Показывать ли поля вообще: при ошибке и «Настройте Workdesk» они скрыты, а не только выключены. */
  showFields: boolean;
  showSettings: boolean;
  showUpdate: boolean;
  /** Ссылка «Открыть в Workdesk». */
  openUrl: string | null;
  /** «В памяти с <дата>». */
  since: string | null;
  /** «В записи 24 из 141 комментария…». */
  comments: string | null;
  /** Строка страницы скрыта при ошибке и «Настройте Workdesk». */
  hidePage: boolean;
};

export const queuedText = (): string => m().popup.queued;
export const queuedNote = (): string => m().popup.queuedNote;
export const badTokenText = (): string => m().popup.badToken;
export const badTokenNote = (): string => m().popup.badTokenNote;
export const badTokenQueuedText = (): string => m().popup.badTokenQueued;
export const badTokenQueuedNote = (): string => m().popup.badTokenQueuedNote;

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return '';
  return m().date.stripYear(new Intl.DateTimeFormat(locale(getLang()), { day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(ms)));
}

const commentsNoun = (n: number): string => plural(getLang(), n, m().plural.comments);
const commentsNounOf = (n: number): string => plural(getLang(), n, m().plural.commentsOf);

/**
 * «В записи 24 из 141 комментария.» / «Сохранено 31 из 141 комментария.».
 * У «Уже в памяти» с новой страницы больше комментариев — подсказка про «Обновить закладку».
 */
export function commentsLine(
  stored: Discussion | null | undefined,
  current: Discussion | null | undefined,
  mode: 'exists' | 'saved' = 'exists',
): string | null {
  if (!stored) return null;
  const t = m().popup;
  if (mode === 'saved') {
    return stored.totalComments === null
      ? t.commentsSaved(stored.savedComments, commentsNoun(stored.savedComments))
      : t.commentsSavedOf(stored.savedComments, stored.totalComments, commentsNounOf(stored.totalComments));
  }
  const head =
    stored.totalComments === null
      ? t.commentsIn(stored.savedComments, commentsNoun(stored.savedComments))
      : t.commentsInOf(stored.savedComments, stored.totalComments, commentsNounOf(stored.totalComments));
  if (current && current.savedComments > stored.savedComments) {
    return t.commentsNow(head, current.savedComments);
  }
  return head;
}

/**
 * Строка «заголовок вкладки · хост»: заголовок обрезается CSS, хост — без `www.`.
 * Только http/https дают хост; `about:` и битый адрес — без хоста. Ничего нет — строки нет.
 */
export function pageLine(title: string | null | undefined, url: string | null | undefined): string | null {
  const cleanTitle = (title ?? '').trim();
  let host = '';
  if (url) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') host = parsed.hostname.replace(/^www\./i, '');
    } catch {
      host = '';
    }
  }
  if (host === '' && cleanTitle === '') return null;
  if (host === '') return cleanTitle;
  if (cleanTitle === '') return host;
  return `${cleanTitle} · ${host}`;
}

export function statusText(result: SaveResult | null, phase: Phase = 'done'): string {
  const t = m().popup;
  if (phase === 'saving' || !result) return t.saving;
  if (phase === 'updating') return t.updating;
  switch (result.outcome) {
    case 'saved':
      return t.saved;
    case 'exists':
      return t.exists;
    case 'updated':
      return t.updated;
    case 'queued':
      return queuedText();
    case 'setup':
      return t.setup;
    case 'error':
      if (result.reason === 'bad_token') return badTokenText();
      if (result.reason === 'bad_token_queued') return badTokenQueuedText();
      return t.notSaved(errorText(result.reason ?? 'failed'));
  }
}

function statusIcon(result: SaveResult | null, phase: Phase): PopupView['icon'] {
  if (phase !== 'done' || !result) return null;
  switch (result.outcome) {
    case 'saved':
    case 'updated':
    case 'exists':
      return '✓';
    case 'queued':
      return '◷';
    case 'setup':
    case 'error':
      return '!';
  }
}

function statusTone(result: SaveResult | null, phase: Phase): PopupTone {
  if (phase !== 'done' || !result) return 'busy';
  if (result.outcome === 'queued') return 'queued';
  if (result.outcome === 'setup' || result.outcome === 'error') return 'danger';
  return 'ok';
}

function noteText(result: SaveResult | null, phase: Phase): string | null {
  if (phase !== 'done' || !result) return null;
  if (result.outcome === 'queued') return queuedNote();
  if (result.outcome === 'error') {
    if (result.reason === 'bad_token') return badTokenNote();
    if (result.reason === 'bad_token_queued') return badTokenQueuedNote();
  }
  return null;
}

function sinceLine(stored: StoredInfo | undefined): string | null {
  const date = formatDate(stored?.createdAt);
  return date ? m().popup.since(date) : null;
}

export function popupView(result: SaveResult | null, phase: Phase = 'done'): PopupView {
  const status = statusText(result, phase);
  const busy = phase !== 'done' || !result;
  const outcome = result?.outcome;
  const openUrl = result?.serverUrl && result.recordId ? `${result.serverUrl}/r/${encodeURIComponent(result.recordId)}` : null;
  const exists = outcome === 'exists';
  const showFields = busy || (outcome !== 'error' && outcome !== 'setup');
  return {
    status,
    icon: statusIcon(result, phase),
    tone: statusTone(result, phase),
    note: noteText(result, phase),
    fieldsEnabled: showFields,
    showFields,
    // При ошибке и «Настройте Workdesk» — одна кнопка «Открыть настройки».
    showSettings: !busy && (outcome === 'setup' || outcome === 'error'),
    showUpdate: exists && phase === 'done',
    openUrl: busy && phase !== 'updating' ? null : openUrl,
    since: exists ? sinceLine(result?.stored) : null,
    // Сохранено или обновлено: сколько комментариев попало в запись с этой страницы.
    comments: exists
      ? commentsLine(result?.stored?.discussion, result?.current, 'exists')
      : !busy && (outcome === 'saved' || outcome === 'updated')
        ? commentsLine(result?.current, null, 'saved')
        : null,
    hidePage: !busy && (outcome === 'error' || outcome === 'setup'),
  };
}
