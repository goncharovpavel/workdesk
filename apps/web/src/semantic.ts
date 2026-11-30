import { SEMANTIC_READY_TEXT } from './format';

/**
 * Тихий повтор поиска после загрузки смысловой модели: раз в 1,5 с спрашиваем `/api/search/warm`,
 * пока не придёт `loaded` (не дольше 40 с) или `unavailable`. Таймер и запрос внедряются для тестов.
 */

export const SEMANTIC_POLL_MS = 1500;
export const SEMANTIC_MAX_MS = 40_000;

export type WarmReply = { state?: string } | null;

export type SemanticWaitOptions = {
  /** `POST /api/search/warm`; ошибка сети — как «ещё загружается». */
  warm: () => Promise<WarmReply>;
  /** Вызывается один раз при `loaded` — здесь делается повторный поиск. */
  onReady?: () => void;
  /** `loaded` или `unavailable`; при пределе 40 с не вызывается. */
  onStatus?: (status: 'loaded' | 'unavailable') => void;
  intervalMs?: number;
  maxMs?: number;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
};

export class SemanticWaiter {
  private readonly intervalMs: number;
  private readonly maxMs: number;
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (id: unknown) => void;
  private timer: unknown = null;
  private deadline = 0;
  private running = false;
  private inFlight = false;

  constructor(private readonly options: SemanticWaitOptions) {
    this.intervalMs = options.intervalMs ?? SEMANTIC_POLL_MS;
    this.maxMs = options.maxMs ?? SEMANTIC_MAX_MS;
    this.now = options.now ?? Date.now;
    this.setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = options.clearTimer ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>));
  }

  /** Начать опрос; повторный вызов во время работы ничего не меняет. */
  start(): void {
    if (this.running) return;
    this.running = true;
    this.deadline = this.now() + this.maxMs;
    // Первый запрос — через интервал: плашка «загружается» успевает появиться.
    this.timer = this.setTimer(() => {
      this.timer = null;
      void this.poll();
    }, this.intervalMs);
  }

  /** Смена запроса или фильтра, уход со страницы: повтор отменяется. */
  stop(): void {
    this.running = false;
    if (this.timer !== null) {
      this.clearTimer(this.timer);
      this.timer = null;
    }
  }

  private async poll(): Promise<void> {
    if (!this.running || this.inFlight) return;
    this.inFlight = true;
    let reply: WarmReply = null;
    try {
      reply = await this.options.warm();
    } catch {
      reply = null;
    }
    this.inFlight = false;
    if (!this.running) return;
    // Ответ пришёл после предела — не повторяем поиск.
    if (this.now() > this.deadline) {
      this.stop();
      return;
    }
    if (reply?.state === 'loaded') {
      this.stop();
      this.options.onStatus?.('loaded');
      this.options.onReady?.();
      return;
    }
    if (reply?.state === 'unavailable') {
      this.stop();
      this.options.onStatus?.('unavailable');
      return;
    }
    // Ошибка сети или «loading»: ждём следующий шаг, но не дольше предела.
    const next = this.now() + this.intervalMs;
    if (next > this.deadline) {
      this.stop();
      return;
    }
    this.timer = this.setTimer(() => {
      this.timer = null;
      void this.poll();
    }, this.intervalMs);
  }
}

/** К приходу повтора выбрана запись: список не заменяем, показываем «готово, обновить». */
export type SemanticReady = { replace: boolean; text: string | null };

export function semanticReadyAction(hasSelection: boolean): SemanticReady {
  return hasSelection ? { replace: false, text: SEMANTIC_READY_TEXT } : { replace: true, text: null };
}
