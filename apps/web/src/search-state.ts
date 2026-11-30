import type { FeedResponse, ListItem, RecordFilter } from '@workdesk/shared';

/** Что сбрасывает клик по логотипу на главной: пустой запрос, фильтр «Все», без выбранной записи. */
export function homeReset(): { query: string; filter: RecordFilter; selected: null } {
  return { query: '', filter: 'all', selected: null };
}

/** Ключ запроса ленты: ответ «Показать ещё» принимается, только если запрос и фильтр не сменились. */
export type FeedKey = { query: string; filter: RecordFilter; generation: number };

export type FeedState = { items: ListItem[]; nextCursor: string | null };

/** Дописать подгрузку в ту же выдачу; устаревший ответ возвращает состояние без изменений. */
export function appendMore(state: FeedState, response: FeedResponse, requested: FeedKey, current: FeedKey): FeedState {
  if (requested.generation !== current.generation || requested.query !== current.query || requested.filter !== current.filter) return state;
  return { ...state, items: [...state.items, ...response.items], nextCursor: response.nextCursor };
}
