import { useSyncExternalStore } from 'react';

/** Маршруты приложения на History API: `/` и `/r/:id`. */

const EVENT = 'workdesk:navigate';

type WorkdeskState = { workdesk: { depth: number } };

/** Глубина перехода внутри Workdesk из `history.state`; 0 — запись открыта напрямую. */
function workdeskDepth(state: unknown): number {
  if (typeof state !== 'object' || state === null) return 0;
  const mark = (state as { workdesk?: unknown }).workdesk;
  if (typeof mark !== 'object' || mark === null) return 0;
  const depth = (mark as { depth?: unknown }).depth;
  return typeof depth === 'number' && Number.isInteger(depth) && depth > 0 ? depth : 0;
}

/** Куда ведёт «← Назад»: в историю Workdesk или на поиск с заменой текущей записи. */
export type BackAction = { type: 'back' } | { type: 'search'; replace: true };

export function backAction(state: unknown): BackAction {
  return workdeskDepth(state) > 0 ? { type: 'back' } : { type: 'search', replace: true };
}

/** Состояние записи истории: копия прежней, если она была объектом. */
function stateObject(state: unknown): Record<string, unknown> {
  return typeof state === 'object' && state !== null ? { ...(state as Record<string, unknown>) } : {};
}

export function navigate(to: string, { replace = false }: { replace?: boolean } = {}): void {
  const depth = workdeskDepth(history.state);
  if (replace) {
    // Адрес в той же записи истории: метка Workdesk у неё уже есть или её не было вовсе.
    const base = stateObject(history.state);
    history.replaceState(depth > 0 ? { ...base, workdesk: { depth } } : base, '', to);
  } else {
    const mark: WorkdeskState = { workdesk: { depth: depth + 1 } };
    history.pushState(mark, '', to);
  }
  window.dispatchEvent(new Event(EVENT));
}

/** «← Назад»: к прежней странице Workdesk или к тому же поиску, если открыли напрямую. */
export function goBack(): void {
  const action = backAction(history.state);
  if (action.type === 'back') history.back();
  else navigate(searchPath(), { replace: true });
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener('popstate', onChange);
  window.addEventListener(EVENT, onChange);
  return () => {
    window.removeEventListener('popstate', onChange);
    window.removeEventListener(EVENT, onChange);
  };
}

export function useLocation(): string {
  return useSyncExternalStore(subscribe, () => location.pathname + location.search);
}

/** Последний адрес поиска: «к поиску» из карточки возвращает к тем же результатам. */
let lastSearch = '/';
export const rememberSearch = (path: string): void => {
  lastSearch = path;
};
export const searchPath = (): string => lastSearch;
