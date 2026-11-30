import type { JobKind } from '@workdesk/shared';
import { logError } from '../log';
import type { Job, JobQueue } from './queue';
import { t } from '../i18n';

/**
 * Цикл одного вида задач: берёт по одной задаче с наступившим `run_after`. Будится при постановке,
 * иначе — опрос раз в `pollMs` (или раньше, если ближайшая задача созреет раньше).
 * Часы — у очереди, задержки — параметрами: тесты гоняют `tick()` / `drain()` без ожидания.
 */

export type RunnerOptions = {
  kind: JobKind;
  queue: JobQueue;
  handle: (job: Job) => Promise<unknown>;
  /** false — задачи этого вида сейчас не запускаются и не тратят попытки (нет ключа, модель недоступна). */
  canRun?: () => boolean;
  pollMs?: number;
  log?: (message: string) => void;
};

export class Runner {
  readonly kind: JobKind;
  private readonly queue: JobQueue;
  private readonly handle: (job: Job) => Promise<unknown>;
  private readonly canRun: () => boolean;
  private readonly pollMs: number;
  private readonly log: (message: string) => void;
  private running = false;
  private loop: Promise<void> | null = null;
  private wakeUp: (() => void) | null = null;
  private timer: NodeJS.Timeout | null = null;
  private unsubscribe: (() => void) | null = null;
  /** Задача, которая выполняется прямо сейчас (для тестов). */
  current: Job | null = null;

  constructor(o: RunnerOptions) {
    this.kind = o.kind;
    this.queue = o.queue;
    this.handle = o.handle;
    this.canRun = o.canRun ?? (() => true);
    this.pollMs = o.pollMs ?? 2000;
    this.log = o.log ?? ((m) => logError(m));
  }

  /** Одна готовая задача, если есть. true — задача была. */
  async tick(): Promise<boolean> {
    if (!this.canRun()) return false;
    const job = this.queue.claim(this.kind);
    if (!job) return false;
    this.current = job;
    try {
      await this.handle(job);
    } catch (err) {
      // Обработчик сам пишет итог; сюда попадает только неожиданный сбой — повтор по расписанию.
      this.log(`[workdesk] job ${this.kind} ${job.recordId}: ${(err as Error).message}`);
      this.queue.fail(job, t().jobFailed((err as Error).message), { retryable: true });
    } finally {
      this.current = null;
    }
    return true;
  }

  /** Выполнять готовые задачи, пока они есть (тесты). */
  async drain(max = 1000): Promise<number> {
    let n = 0;
    while (n < max && (await this.tick())) n++;
    return n;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.unsubscribe = this.queue.onWake((kind) => {
      if (kind === this.kind) this.wake();
    });
    this.loop = (async () => {
      while (this.running) {
        let worked = false;
        try {
          worked = await this.tick();
        } catch (err) {
          this.log(`[workdesk] loop ${this.kind}: ${(err as Error).message}`);
        }
        if (!worked && this.running) await this.sleep();
      }
    })();
  }

  private wake(): void {
    const w = this.wakeUp;
    this.wakeUp = null;
    w?.();
  }

  private sleep(): Promise<void> {
    let delay = this.pollMs;
    if (this.canRun()) {
      const next = this.queue.nextRunAfter(this.kind);
      if (next !== null) delay = Math.max(10, Math.min(delay, next - this.queue.now()));
    }
    return new Promise<void>((resolve) => {
      this.wakeUp = resolve;
      this.timer = setTimeout(() => this.wake(), delay);
    }).finally(() => {
      if (this.timer) clearTimeout(this.timer);
      this.timer = null;
    });
  }

  /**
   * Остановить цикл. Текущую задачу ждём не дольше `waitMs`: незавершённая останется `running`
   * и при следующем старте вернётся в `pending`.
   */
  async stop(waitMs = 2000): Promise<void> {
    this.running = false;
    this.unsubscribe?.();
    this.wake();
    let t: NodeJS.Timeout | undefined;
    await Promise.race([this.loop, new Promise<void>((r) => (t = setTimeout(r, waitMs)))]);
    clearTimeout(t);
    this.loop = null;
  }
}
