import { utf8Length, type CapturePayload, type CaptureResponse, type MetaResponse, type SelectionPayload } from '@workdesk/shared';
import type { HeldSnapshot, MetaFields, QueueOp, QueueStore } from './store';

/**
 * Очередь отправки поверх IndexedDB. Хранилище, отправка, время и alarm приходят параметрами.
 * В памяти — только замок отправки: что отправляется прямо сейчас и какие захваты ещё идут.
 */
export const MAX_OPS = 200;
export const MAX_BYTES = 50 * 1024 * 1024;
export const HELD_TTL_MS = 15 * 60 * 1000;
/** Пауза после поля окошка перед отправкой на сервер: при наборе «зачем» — одна отправка вместо одной на клавишу. */
export const META_FLUSH_DELAY_MS = 400;

/** Итог одной отправки (классификация ответа — у отправителя). */
export type SendOutcome =
  | { kind: 'ok'; response: CaptureResponse | MetaResponse }
  /** Сеть, таймаут, 5xx: операция остаётся. */
  | { kind: 'retryable'; error: string }
  /** 401: операция остаётся, токен можно исправить. */
  | { kind: 'bad_token' }
  /** 400, 413, 404 на meta и т. п.: операция удаляется. */
  | { kind: 'drop'; error: string; status: number | null };

export type QueueDeps = {
  store: QueueStore;
  send(op: QueueOp, options: { retry: boolean }): Promise<SendOutcome>;
  now(): number;
  randomId(): string;
  /** alarm `flush` (раз в минуту): ставится, пока очередь не пуста. */
  alarm: { set(): Promise<void>; clear(): Promise<void> };
  /** Число операций изменилось (глобальный значок). */
  onCount?(count: number): void;
  log?(message: string): void;
  /** Таймер для отложенной отправки (по умолчанию setTimeout). */
  setTimer?(fn: () => void, ms: number): unknown;
  clearTimer?(handle: unknown): void;
};

export class QueueFullError extends Error {
  constructor() {
    super('очередь переполнена');
    this.name = 'QueueFullError';
  }
}

/** Итог отправки операции для того, кто её поставил. */
export type OpResult =
  | { kind: 'delivered'; response: CaptureResponse | MetaResponse }
  | { kind: 'queued'; error: string }
  | { kind: 'bad_token' }
  | { kind: 'dropped'; error: string; status: number | null }
  /** Операцию уже отправляет другой вызов или её уже нет. */
  | { kind: 'busy' };

export type FlushReport = { sent: number; dropped: number; left: number; stoppedBy: string | null };

export type QueueStatus = { count: number; bytes: number; lastError: string | null };

export class Queue {
  /** opId, которые отправляются прямо сейчас. */
  private readonly inflight = new Set<string>();
  /** opId, поставленные для немедленной отправки (`add` → `deliverNow`): flush их не берёт. */
  private readonly reserved = new Set<string>();
  private flushTimer: unknown = null;
  /** captureId закладок, которые отправляются прямо сейчас (вне прохода flush): их meta ждут. */
  private readonly inflightCaptures = new Set<string>();
  /** captureId захватов, не дошедших до очереди: их поля не ставятся. */
  private readonly abandoned = new Set<string>();
  /** captureId, чей снимок ещё снимается: их meta ждут. */
  private readonly pending = new Set<string>();
  private flushing: Promise<FlushReport> | null = null;
  private again = false;
  private lastCreatedAt = 0;

  constructor(private readonly deps: QueueDeps) {}

  /** Захват начался: поля окошка для этого captureId не отправляются, пока он не в очереди. */
  beginCapture(captureId: string): void {
    this.pending.add(captureId);
  }

  /** Захват не дошёл до очереди (ошибка, нет настроек): его поля выбрасываются. */
  async abandonCapture(captureId: string): Promise<void> {
    this.pending.delete(captureId);
    this.abandoned.add(captureId);
    for (const op of await this.deps.store.allOps()) {
      if (op.captureId === captureId && op.kind === 'meta') await this.deps.store.deleteOp(op.opId);
    }
    await this.settle();
  }

  private stamp(): number {
    this.lastCreatedAt = Math.max(this.deps.now(), this.lastCreatedAt + 1);
    return this.lastCreatedAt;
  }

  private async checkLimits(bytes: number): Promise<void> {
    const ops = await this.deps.store.allOps();
    const total = ops.reduce((sum, op) => sum + op.bytes, 0);
    if (ops.length >= MAX_OPS || total + bytes > MAX_BYTES) throw new QueueFullError();
  }

  /**
   * Сохранение или обновление — в очередь до отправки. Сверх лимитов — QueueFullError.
   * `reserve`: операция для немедленной отправки — до `deliverNow` (он снимает резерв) параллельный flush её не заберёт.
   */
  async add(kind: 'capture' | 'replace', payload: CapturePayload, options?: { reserve?: boolean }): Promise<QueueOp>;
  async add(kind: 'selection', payload: SelectionPayload, options?: { reserve?: boolean }): Promise<QueueOp>;
  async add(kind: 'capture' | 'replace' | 'selection', payload: CapturePayload | SelectionPayload, options: { reserve?: boolean } = {}): Promise<QueueOp> {
    const bytes = utf8Length(JSON.stringify(payload));
    await this.checkLimits(bytes);
    const op = { opId: this.deps.randomId(), kind, captureId: payload.captureId, payload, createdAt: this.stamp(), attempts: 0, lastError: null, bytes } as QueueOp;
    if (options.reserve) this.reserved.add(op.opId);
    try {
      await this.deps.store.putOp(op);
    } catch (err) {
      this.reserved.delete(op.opId);
      throw err;
    }
    this.pending.delete(payload.captureId);
    await this.armed();
    return op;
  }


  /** Поля окошка: одна операция meta на captureId; новые значения сливаются с прежними (последнее побеждает). */
  async addMeta(captureId: string, fields: MetaFields): Promise<QueueOp | null> {
    if (this.abandoned.has(captureId)) return null;
    const ops = await this.deps.store.allOps();
    // Сливать можно только в самую новую строку этого captureId: в более старую нельзя — её отправка
    // дошла бы раньше новой строки, и на сервере осталось бы старое значение.
    const newest = ops
      .filter((op) => op.kind === 'meta' && op.captureId === captureId)
      .reduce<QueueOp | null>((a, op) => (!a || op.createdAt > a.createdAt ? op : a), null);
    const prev = newest && !this.inflight.has(newest.opId) ? newest : null;
    const payload = { ...(prev?.kind === 'meta' ? prev.payload : {}), ...fields, captureId };
    const bytes = utf8Length(JSON.stringify(payload));
    if (!prev) await this.checkLimits(bytes);
    const op: QueueOp = prev
      ? { ...prev, kind: 'meta', payload, bytes }
      : { opId: this.deps.randomId(), kind: 'meta', captureId, payload, createdAt: this.stamp(), attempts: 0, lastError: null, bytes };
    await this.deps.store.putOp(op);
    // Захват успел провалиться, пока шла запись.
    if (this.abandoned.has(captureId)) {
      await this.deps.store.deleteOp(op.opId);
      return null;
    }
    await this.armed();
    return op;
  }

  /**
   * Отправка одной операции под замком: если её уже отправляет другой вызов — `busy`.
   * Ответ → удалить; сеть → оставить; 401 → оставить с ошибкой; остальное → удалить.
   */
  async sendOne(op: QueueOp, options: { retry: boolean } = { retry: true }): Promise<OpResult> {
    if (this.inflight.has(op.opId)) return { kind: 'busy' };
    this.inflight.add(op.opId);
    if (op.kind !== 'meta') this.inflightCaptures.add(op.captureId);
    try {
      const fresh = await this.deps.store.getOp(op.opId);
      if (!fresh) return { kind: 'busy' };
      let outcome: SendOutcome;
      try {
        outcome = await this.deps.send(fresh, options);
      } catch (err) {
        outcome = { kind: 'retryable', error: err instanceof Error ? err.message : String(err) };
      }
      switch (outcome.kind) {
        case 'ok':
          await this.deps.store.deleteOp(fresh.opId);
          return { kind: 'delivered', response: outcome.response };
        case 'drop':
          await this.deps.store.deleteOp(fresh.opId);
          this.deps.log?.(`очередь: ${fresh.kind} удалена: ${outcome.error}`);
          return { kind: 'dropped', error: outcome.error, status: outcome.status };
        default: {
          const error = outcome.kind === 'bad_token' ? 'неверный токен' : outcome.error;
          // Операцию могли слить (meta) за время отправки: берём текущую версию.
          const current = (await this.deps.store.getOp(fresh.opId)) ?? fresh;
          await this.deps.store.putOp({ ...current, attempts: current.attempts + 1, lastError: error });
          return outcome.kind === 'bad_token' ? { kind: 'bad_token' } : { kind: 'queued', error };
        }
      }
    } finally {
      this.inflight.delete(op.opId);
      if (op.kind !== 'meta') this.inflightCaptures.delete(op.captureId);
    }
  }

  /** Отправка сразу после постановки: результат для окошка; после успеха — остальная очередь. */
  async deliverNow(op: QueueOp): Promise<OpResult> {
    this.reserved.delete(op.opId);
    const result = await this.sendOne(op, { retry: true });
    if (result.kind === 'delivered') void this.flush();
    else await this.settle();
    return result;
  }

  /**
   * Отправка очереди по порядку `createdAt`, одна за раз. meta — только после доставки своей закладки.
   * Сеть или 401 останавливают отправку до следующего запуска. Параллельный вызов присоединяется к текущему
   * и запускает ещё один проход после него.
   */
  flush(): Promise<FlushReport> {
    if (this.flushing) {
      this.again = true;
      return this.flushing;
    }
    this.flushing = (async () => {
      let report: FlushReport;
      do {
        this.again = false;
        report = await this.pass();
      } while (this.again && report.stoppedBy === null);
      return report;
    })().finally(() => {
      this.flushing = null;
    });
    return this.flushing;
  }

  private async pass(): Promise<FlushReport> {
    await this.pruneHeld();
    const report: FlushReport = { sent: 0, dropped: 0, left: 0, stoppedBy: null };
    const ops = await this.deps.store.allOps();
    // captureId закладок, ещё не доставленных в этом проходе: их meta ждут.
    const undelivered = new Map<string, number>();
    for (const op of ops) if (op.kind !== 'meta') undelivered.set(op.captureId, (undelivered.get(op.captureId) ?? 0) + 1);
    const waiting = (op: QueueOp): boolean =>
      op.kind === 'meta' && (this.pending.has(op.captureId) || (undelivered.get(op.captureId) ?? 0) > 0 || this.inflightCaptures.has(op.captureId));
    const todo = [...ops];
    let progressed = true;
    // meta, пропущенная в ожидании закладки, отправляется в следующем круге того же прохода.
    while (progressed && report.stoppedBy === null && todo.length > 0) {
      progressed = false;
      for (let i = 0; i < todo.length; ) {
        const op = todo[i]!;
        if (this.inflight.has(op.opId) || this.reserved.has(op.opId) || waiting(op)) {
          i += 1;
          continue;
        }
        todo.splice(i, 1);
        const result = await this.sendOne(op, { retry: false });
        if (result.kind === 'queued' || result.kind === 'bad_token') {
          report.stoppedBy = result.kind === 'bad_token' ? 'неверный токен' : result.error;
          break;
        }
        if (result.kind === 'delivered') report.sent += 1;
        if (result.kind === 'dropped') report.dropped += 1;
        if (op.kind !== 'meta') undelivered.set(op.captureId, (undelivered.get(op.captureId) ?? 1) - 1);
        progressed = true;
      }
    }
    report.left = (await this.settle()).count;
    return report;
  }

  /** flush после паузы: новые вызовы в паузе сдвигают её. */
  flushSoon(delayMs = META_FLUSH_DELAY_MS): void {
    const setTimer = this.deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    const clearTimer = this.deps.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
    if (this.flushTimer !== null) clearTimer(this.flushTimer);
    this.flushTimer = setTimer(() => {
      this.flushTimer = null;
      void this.flush();
    }, delayMs);
  }

  /** Alarm и значок по состоянию очереди: пусто — alarm снимается. */
  async settle(): Promise<QueueStatus> {
    const status = await this.status();
    if (status.count === 0) await this.deps.alarm.clear();
    else await this.deps.alarm.set();
    this.deps.onCount?.(status.count);
    return status;
  }

  /** Операция записана: alarm ставится сразу (фон может выгрузиться посреди отправки), значок — по числу. */
  private async armed(): Promise<void> {
    await this.deps.alarm.set();
    this.deps.onCount?.((await this.deps.store.allOps()).length);
  }

  async status(): Promise<QueueStatus> {
    const ops = await this.deps.store.allOps();
    const lastError = ops.reduce<QueueOp | null>((last, op) => (op.lastError !== null && (!last || op.createdAt >= last.createdAt) ? op : last), null)?.lastError ?? null;
    return { count: ops.length, bytes: ops.reduce((s, op) => s + op.bytes, 0), lastError };
  }

  /** Снимок после «Уже в памяти»: ждёт «Обновить» не дольше 15 минут. */
  async hold(captureId: string, tabId: number | null, payload: CapturePayload): Promise<void> {
    await this.deps.store.putHeld({ captureId, tabId, payload, heldAt: this.deps.now() });
  }

  async takeHeld(captureId: string): Promise<HeldSnapshot | null> {
    await this.pruneHeld();
    return (await this.deps.store.getHeld(captureId)) ?? null;
  }

  async dropHeld(captureId: string): Promise<void> {
    await this.deps.store.deleteHeld(captureId);
  }

  pruneHeld(): Promise<number> {
    return this.deps.store.pruneHeld(this.deps.now() - HELD_TTL_MS);
  }
}
