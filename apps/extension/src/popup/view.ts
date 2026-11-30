import type { Discussion, StoredInfo } from '@workdesk/shared';
import { ERROR_TEXT } from '../background/badge';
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

export const QUEUED_TEXT = 'Сохранено на этом Mac';
export const QUEUED_NOTE = 'Отправлю в Workdesk, когда сервер запустится.';
export const BAD_TOKEN_TEXT = 'Страница не сохранена: неверный токен';
export const BAD_TOKEN_NOTE = 'Исправьте токен в настройках и нажмите кнопку Workdesk ещё раз.';
export const BAD_TOKEN_QUEUED_TEXT = 'Ждёт в очереди: неверный токен';
export const BAD_TOKEN_QUEUED_NOTE = 'Исправьте токен в настройках — сохранение уйдёт само.';

const DATE = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? '' : DATE.format(new Date(ms)).replace(/\s*г\.$/, '');
}

function plural(n: number): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return 'комментарий';
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'комментария';
  return 'комментариев';
}

const genitive = (n: number): string => (n % 10 === 1 && n % 100 !== 11 ? 'комментария' : 'комментариев');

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
  if (mode === 'saved') {
    return stored.totalComments === null
      ? `Сохранено ${stored.savedComments} ${plural(stored.savedComments)}.`
      : `Сохранено ${stored.savedComments} из ${stored.totalComments} ${genitive(stored.totalComments)}.`;
  }
  const head =
    stored.totalComments === null
      ? `В записи ${stored.savedComments} ${plural(stored.savedComments)}.`
      : `В записи ${stored.savedComments} из ${stored.totalComments} ${genitive(stored.totalComments)}.`;
  if (current && current.savedComments > stored.savedComments) {
    return `${head} Сейчас на странице загружено ${current.savedComments} — «Обновить закладку», чтобы сохранить их.`;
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
  if (phase === 'saving' || !result) return 'Сохраняю…';
  if (phase === 'updating') return 'Обновляю…';
  switch (result.outcome) {
    case 'saved':
      return 'Сохранено';
    case 'exists':
      return 'Уже в памяти';
    case 'updated':
      return 'Обновлено';
    case 'queued':
      return QUEUED_TEXT;
    case 'setup':
      return 'Настройте Workdesk';
    case 'error':
      if (result.reason === 'bad_token') return BAD_TOKEN_TEXT;
      if (result.reason === 'bad_token_queued') return BAD_TOKEN_QUEUED_TEXT;
      return `Страница не сохранена: ${ERROR_TEXT[result.reason ?? 'failed']}`;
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
  if (result.outcome === 'queued') return QUEUED_NOTE;
  if (result.outcome === 'error') {
    if (result.reason === 'bad_token') return BAD_TOKEN_NOTE;
    if (result.reason === 'bad_token_queued') return BAD_TOKEN_QUEUED_NOTE;
  }
  return null;
}

function sinceLine(stored: StoredInfo | undefined): string | null {
  const date = formatDate(stored?.createdAt);
  return date ? `В памяти с ${date}` : null;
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
