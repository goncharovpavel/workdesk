import type { Discussion, PageCard } from './capture';
import type { TextBlock } from './blocks';
import type { NoteSource } from './notes';
import type { AiInfo, ProcessingState, RecordType, RuleType, TypeSource } from './ai';
import type { RuleSuggestion } from './rules';

/** Ответы API интерфейса. Все строки — данные с чужих страниц: интерфейс выводит их только как текст. */

/** Фрагмент текста; `ranges` — совпадения `[начало, конец)` в координатах `text`. */
export type Snippet = { text: string; ranges: [number, number][] };

export type RecordKind = 'bookmark' | 'note';

export type ListItem = {
  id: string;
  kind: RecordKind;
  /** Только у заметок может быть true: приватное не уходит внешнему AI (защита — этап 4). */
  private: boolean;
  /** У заметок — откуда она; у закладок null. */
  noteSource: NoteSource | null;
  url: string | null;
  host: string | null;
  /** Тип записи; null — ещё не определён. */
  type: RecordType | null;
  /**
   * Отображаемый заголовок: закладка — заголовок AI → карточка → вкладка → хост;
   * заметка — всегда первая строка или «Заметка».
   */
  title: string;
  siteName: string | null;
  /** Описание в списке: пересказ AI, иначе описание карточки (у заметки — начало текста). */
  description: string | null;
  /** Пересказ AI или null. */
  summary: string | null;
  tags: string[];
  /** AI-обработка: `pending`, `done`, `error` или `off` (AI выключен или не нужен). */
  processing: ProcessingState;
  createdAt: string;
  capturedAt: string | null;
  thumbUrl: string | null;
  cardOnly: boolean;
  textTruncated: boolean;
  discussion: Discussion | null;
  /** «Зачем» из окошка плагина. */
  why: string | null;
  readLater: boolean;
  snippet?: Snippet | null;
  /** Только в поиске: чем нашлась запись — словами, по смыслу или обоими способами. */
  match?: SearchMatch;
};

export type SearchMatch = 'text' | 'meaning' | 'both';
export type SearchMode = 'hybrid' | 'fts';

export type FullRecord = ListItem & {
  tabTitle: string | null;
  card: PageCard;
  textSource: string | null;
  extractor: string | null;
  updatedAt: string;
  /** Когда закладку последний раз обновили кнопкой «Обновить закладку»; null — не обновляли. */
  refreshedAt: string | null;
  text: string;
  /** Разметка поверх `text`; null — показывать абзацами (старые записи, заметки, битые блоки). */
  blocks: TextBlock[] | null;
  typeSource: TypeSource | null;
  ai: AiInfo | null;
  /** Когда текст последний раз уходил AI-провайдеру; null — не уходил. */
  aiSentAt: string | null;
  /** Причина ошибки AI-обработки (если `processing: 'error'`). */
  processingError: string | null;
  /** Настроен ли AI (есть ключ): «AI не настроен» в карточке. */
  aiConfigured: boolean;
};

/** Фильтр ленты и поиска: тип записи, заметки или «прочитать позже». */
export const RECORD_FILTERS = ['all', 'notes', 'readLater', 'article', 'discussion', 'service', 'tool', 'other'] as const;
export type RecordFilter = (typeof RECORD_FILTERS)[number];

/** Значение параметра `filter`: пусто — `all`, неизвестное — null (400). */
export function parseRecordFilter(value: string | null | undefined): RecordFilter | null {
  if (value === undefined || value === null || value === '') return 'all';
  return (RECORD_FILTERS as readonly string[]).includes(value) ? (value as RecordFilter) : null;
}

export type FeedResponse = { items: ListItem[]; nextCursor: string | null };

/** `PUT /api/records/:id/type`: новый тип, отметка ручного выбора и предложение правила. */
export type TypeChangeResponse = {
  id: string;
  type: RuleType;
  typeSource: 'manual';
  processing: ProcessingState;
  suggestion: RuleSuggestion | null;
};

/** `GET /api/records/:id/similar`: локальные векторы, без внешнего AI. */
export type SimilarState = 'ok' | 'pending' | 'unavailable';
export type SimilarResponse = { state: SimilarState; items: ListItem[] };
/** `semantic` — просили гибридный поиск по смыслу, но ответ получился полнотекстовым:
 * `loading` — модель доступна, но не успела; `unavailable` — эмбеддингов нет или модель недоступна. */
export type SearchResponse = { q: string; items: ListItem[]; mode: SearchMode; semantic?: 'loading' | 'unavailable' };
