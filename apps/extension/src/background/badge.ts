/** Статусы на значке для вкладки. Причина ошибки — в подсказке кнопки для этой вкладки. */

export type ErrorReason =
  | 'server_unreachable'
  | 'bad_token'
  | 'bad_token_queued'
  | 'too_large'
  | 'page_changed'
  | 'restricted'
  | 'queue_full'
  | 'held_expired'
  | 'empty_selection'
  | 'failed';

export const ERROR_TEXT: Record<ErrorReason, string> = {
  server_unreachable: 'сервер Workdesk недоступен',
  bad_token: 'неверный токен',
  bad_token_queued: 'неверный токен, сохранение ждёт в очереди',
  too_large: 'страница слишком большая',
  page_changed: 'страница сменилась, сохраните ещё раз',
  restricted: 'Firefox не пускает расширения на эту страницу',
  queue_full: 'очередь переполнена',
  held_expired: 'снимок страницы устарел, сохраните ещё раз',
  empty_selection: 'выделение пустое или его не удалось прочитать',
  failed: 'не удалось сохранить',
};

export type BadgeState =
  | { kind: 'saving' }
  | { kind: 'saved' | 'exists' | 'updated' | 'queued' | 'noted'; note?: string }
  | { kind: 'error'; reason: ErrorReason };

export const DEFAULT_TITLE = 'Сохранить страницу в Workdesk';
/** Символ «в очереди»: отличим от «…» (идёт сохранение). */
export const QUEUED_BADGE = '⇡';

/** `null` с `tabId` сбрасывает значение вкладки к общему (число в очереди). */
export type BadgeApi = {
  setBadgeText(details: { text: string | null; tabId?: number }): Promise<void>;
  setTitle(details: { title: string | null; tabId?: number }): Promise<void>;
  setBadgeBackgroundColor(details: { color: string | null; tabId?: number }): Promise<void>;
};

/**
 * Итог на значке вкладки живёт недолго: на сайтах-приложениях (Reddit) переход внутри вкладки не сбрасывает
 * значок, и «✓» остался бы на другой странице. Ошибка и «…» не сбрасываются.
 */
export const RESULT_BADGE_MS = 10_000;

export type BadgeTimer = (fn: () => void, ms: number) => unknown;

const generation = new Map<number, number>();

const withNote = (title: string, note: string | undefined): string => (note ? `${title} · ${note}` : title);

export function badgeView(state: BadgeState): { text: string; title: string; color: string } {
  switch (state.kind) {
    case 'saving':
      return { text: '…', title: 'Сохраняю в Workdesk…', color: '#6b7280' };
    case 'saved':
      return { text: '✓', title: withNote('Сохранено в Workdesk', state.note), color: '#15803d' };
    case 'updated':
      return { text: '✓', title: withNote('Закладка обновлена', state.note), color: '#15803d' };
    case 'noted':
      return { text: '✓', title: 'Выделенное сохранено заметкой', color: '#15803d' };
    case 'exists':
      return { text: '=', title: withNote('Уже в памяти', state.note), color: '#2563eb' };
    case 'queued':
      return { text: QUEUED_BADGE, title: withNote('В очереди на этом Mac', state.note), color: '#a16207' };
    case 'error':
      return { text: '!', title: `Не сохранено: ${ERROR_TEXT[state.reason]}`, color: '#b91c1c' };
  }
}

export async function showBadge(api: BadgeApi, tabId: number, state: BadgeState, timer: BadgeTimer = setTimeout): Promise<void> {
  const view = badgeView(state);
  const gen = (generation.get(tabId) ?? 0) + 1;
  generation.set(tabId, gen);
  if (state.kind !== 'saving' && state.kind !== 'error') {
    timer(() => {
      // Сбрасываем, только если за это время на вкладке не появилось нового состояния.
      if (generation.get(tabId) !== gen) return;
      generation.delete(tabId);
      void Promise.all([
        api.setBadgeText({ text: null, tabId }),
        api.setTitle({ title: null, tabId }),
        api.setBadgeBackgroundColor({ color: null, tabId }),
      ]).catch(() => undefined);
    }, RESULT_BADGE_MS);
  }
  await Promise.all([
    api.setBadgeText({ text: view.text, tabId }),
    api.setTitle({ title: view.title, tabId }),
    api.setBadgeBackgroundColor({ color: view.color, tabId }),
  ]);
}

/** Без вкладки (глобально): число сохранений в очереди, если оно больше 0. Значок вкладки его перекрывает. */
export async function showQueueCount(api: BadgeApi, count: number): Promise<void> {
  await Promise.all([
    api.setBadgeText({ text: count > 0 ? String(count) : '' }),
    api.setTitle({ title: count > 0 ? `${DEFAULT_TITLE} · в очереди: ${count}` : DEFAULT_TITLE }),
    api.setBadgeBackgroundColor({ color: '#a16207' }),
  ]);
}
