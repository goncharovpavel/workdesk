/**
 * Автосохранение текста заметки, без React.
 * - сохранение через `delayMs` после последней правки;
 * - сохранения идут по одному: следующее начинается только после ответа на предыдущее, отправляется последний текст;
 * - ошибка → статус `error` и повтор через `retryMs`;
 * - пустой (из пробелов) текст не отправляется.
 */

export type AutosaveStatus = 'idle' | 'pending' | 'saving' | 'saved' | 'error' | 'empty';

export type Timers = { set(fn: () => void, ms: number): unknown; clear(handle: unknown): void };

export type AutosaveOptions = {
  save(text: string): Promise<void>;
  /** Текст, который уже на сервере (открыта существующая заметка). */
  initial?: string | null;
  delayMs?: number;
  retryMs?: number;
  onStatus?(status: AutosaveStatus): void;
  timers?: Timers;
};

export const AUTOSAVE_DELAY_MS = 800;
export const AUTOSAVE_RETRY_MS = 3000;

const defaultTimers: Timers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

const isEmpty = (text: string): boolean => text.trim() === '';

export class Autosave {
  private latest: string;
  private saved: string | null;
  private timer: unknown = null;
  private running: Promise<void> | null = null;
  private again = false;
  private stopped = false;
  private status: AutosaveStatus = 'idle';
  private readonly timers: Timers;

  constructor(private readonly opts: AutosaveOptions) {
    this.latest = opts.initial ?? '';
    this.saved = opts.initial ?? null;
    this.timers = opts.timers ?? defaultTimers;
  }

  get current(): AutosaveStatus {
    return this.status;
  }

  private setStatus(status: AutosaveStatus): void {
    if (this.status === status) return;
    this.status = status;
    this.opts.onStatus?.(status);
  }

  private schedule(ms: number): void {
    if (this.timer !== null) this.timers.clear(this.timer);
    this.timer = this.timers.set(() => {
      this.timer = null;
      void this.run();
    }, ms);
  }

  /** Правка текста. */
  change(text: string): void {
    this.latest = text;
    // Идёт удаление: текст запоминаем, но не отправляем. Если удаление не удастся, resume() его сохранит.
    if (this.stopped) {
      if (isEmpty(text)) this.setStatus('empty');
      else if (text === this.saved) this.setStatus('saved');
      else this.setStatus('pending');
      return;
    }
    if (isEmpty(text)) {
      if (this.timer !== null) this.timers.clear(this.timer);
      this.timer = null;
      this.setStatus('empty');
      return;
    }
    if (text === this.saved && !this.running) {
      if (this.timer !== null) this.timers.clear(this.timer);
      this.timer = null;
      this.setStatus('saved');
      return;
    }
    if (!this.running) this.setStatus('pending');
    this.schedule(this.opts.delayMs ?? AUTOSAVE_DELAY_MS);
  }

  /** Отправить сейчас, не дожидаясь паузы (уход со страницы внутри приложения). */
  flush(): Promise<void> {
    if (this.timer !== null) this.timers.clear(this.timer);
    this.timer = null;
    return this.run();
  }

  /** Текст, который ещё не на сервере; null — всё сохранено или текст пустой. */
  unsaved(): string | null {
    return !isEmpty(this.latest) && this.latest !== this.saved ? this.latest : null;
  }

  /** Отправленный текст считается сохранённым (keepalive при уходе со страницы). */
  markSaved(text: string): void {
    this.saved = text;
  }

  /** Больше ничего не отправлять (заметку удаляют). */
  stop(): void {
    this.stopped = true;
    if (this.timer !== null) this.timers.clear(this.timer);
    this.timer = null;
  }

  /** Удаление не удалось: снова сохранять правки, включая незаписанную. */
  resume(): void {
    if (!this.stopped) return;
    this.stopped = false;
    if (isEmpty(this.latest)) {
      this.setStatus('empty');
      return;
    }
    if (this.latest === this.saved) {
      this.setStatus('saved');
      return;
    }
    this.setStatus('pending');
    this.schedule(this.opts.delayMs ?? AUTOSAVE_DELAY_MS);
  }

  private run(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    // `running` сбрасывается в `.finally` присвоенного промиса, а не внутри тела: если отправлять нечего,
    // тело выполняется синхронно, и сброс внутри него случился бы раньше присваивания — `running` остался бы
    // занят навсегда, и следующие правки не сохранялись бы.
    const job = (async () => {
      do {
        this.again = false;
        const text = this.latest;
        if (this.stopped || isEmpty(text) || text === this.saved) continue;
        this.setStatus('saving');
        try {
          await this.opts.save(text);
          this.saved = text;
        } catch {
          this.setStatus('error');
          if (!this.stopped) this.schedule(this.opts.retryMs ?? AUTOSAVE_RETRY_MS);
          return;
        }
      } while (this.again && !this.stopped);
      if (isEmpty(this.latest)) this.setStatus('empty');
      else if (this.latest === this.saved) this.setStatus('saved');
      else this.setStatus('pending');
    })();
    const tracked: Promise<void> = job.finally(() => {
      if (this.running === tracked) this.running = null;
    });
    this.running = tracked;
    return tracked;
  }
}
