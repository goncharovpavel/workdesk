import type Database from 'better-sqlite3';
import { JOB_STATUSES, type JobKind, type JobStatus, type RecordsProcessingCounts } from '@workdesk/shared';

/**
 * Очередь фоновых задач в SQLite: одна строка на (запись, вид).
 * Постановка — upsert: `pending`, попытки с нуля, текущая версия записи. Выполняющаяся задача тоже
 * переводится в `pending`, поэтому старый запуск её уже не завершит: завершение и ошибка пишутся,
 * только пока задача `running` и версия совпадает.
 */

export type Job = {
  id: number;
  recordId: string;
  kind: JobKind;
  status: JobStatus;
  contentRev: number;
  attempts: number;
  runAfter: number;
  lastError: string | null;
};

/** Повторы после сетевых и временных ошибок: 30 с, 2 мин, 8 мин, 30 мин; после 5-й неудачи — `error`. */
export const RETRY_DELAYS_MS = [30_000, 120_000, 480_000, 1_800_000];
export const MAX_ATTEMPTS = 5;

export type Clock = () => number;

export type QueueOptions = { now?: Clock; retryDelaysMs?: number[] };

type JobRow = {
  id: number;
  record_id: string;
  kind: JobKind;
  status: JobStatus;
  content_rev: number;
  attempts: number;
  run_after: number;
  last_error: string | null;
};

const toJob = (r: JobRow): Job => ({
  id: r.id,
  recordId: r.record_id,
  kind: r.kind,
  status: r.status,
  contentRev: r.content_rev,
  attempts: r.attempts,
  runAfter: r.run_after,
  lastError: r.last_error,
});

export type JobError = { recordId: string; kind: JobKind; error: string; attempts: number; at: string };

export class JobQueue {
  readonly now: Clock;
  private readonly delays: number[];
  private readonly listeners = new Set<(kind: JobKind) => void>();
  private readonly q;

  constructor(
    readonly db: Database.Database,
    { now = Date.now, retryDelaysMs = RETRY_DELAYS_MS }: QueueOptions = {},
  ) {
    this.now = now;
    this.delays = retryDelaysMs;
    this.q = {
      rev: db.prepare('SELECT content_rev FROM records WHERE id = ?').pluck(),
      upsert: db.prepare(`INSERT INTO jobs (record_id, kind, status, content_rev, attempts, run_after, last_error, updated_at)
        VALUES (@recordId, @kind, @status, @rev, 0, @runAfter, NULL, @at)
        ON CONFLICT (record_id, kind) DO UPDATE SET status = excluded.status, content_rev = excluded.content_rev, attempts = 0,
          run_after = excluded.run_after, last_error = NULL, updated_at = excluded.updated_at`),
      next: db.prepare(`SELECT * FROM jobs WHERE kind = ? AND status = 'pending' AND run_after <= ? ORDER BY run_after, id LIMIT 1`),
      markRunning: db.prepare(`UPDATE jobs SET status = 'running', updated_at = ? WHERE id = ? AND status = 'pending'`),
      finish: db.prepare(`UPDATE jobs SET status = @status, last_error = @error, updated_at = @at
        WHERE id = @id AND status = 'running' AND content_rev = @rev`),
      failRetry: db.prepare(`UPDATE jobs SET status = 'pending', attempts = @attempts, run_after = @runAfter, last_error = @error, updated_at = @at
        WHERE id = @id AND status = 'running' AND content_rev = @rev`),
      failFinal: db.prepare(`UPDATE jobs SET status = 'error', attempts = @attempts, last_error = @error, updated_at = @at
        WHERE id = @id AND status = 'running' AND content_rev = @rev`),
      release: db.prepare(`UPDATE jobs SET status = 'pending', updated_at = ? WHERE id = ? AND status = 'running'`),
      requeue: db.prepare(`UPDATE jobs SET status = 'pending', attempts = 0, last_error = NULL, updated_at = @at, run_after = @now,
        content_rev = coalesce((SELECT content_rev FROM records WHERE id = jobs.record_id), content_rev)
        WHERE id = @id AND status = 'running'`),
      resetRunning: db.prepare(`UPDATE jobs SET status = 'pending', updated_at = ? WHERE status = 'running'`),
      byRecord: db.prepare('SELECT * FROM jobs WHERE record_id = ? AND kind = ?'),
      nextRunAfter: db.prepare(`SELECT min(run_after) FROM jobs WHERE kind = ? AND status = 'pending'`).pluck(),
      counts: db.prepare('SELECT kind, status, count(*) AS n FROM jobs GROUP BY kind, status'),
      recordsTotal: db.prepare('SELECT count(*) FROM records').pluck(),
      recordsFailed: db.prepare("SELECT count(DISTINCT record_id) FROM jobs WHERE status = 'error'").pluck(),
      recordsQueued: db.prepare(`SELECT count(DISTINCT record_id) FROM jobs WHERE status IN ('pending', 'running')
        AND record_id NOT IN (SELECT record_id FROM jobs WHERE status = 'error')`).pluck(),
      errors: db.prepare(`SELECT record_id, kind, last_error, attempts, updated_at FROM jobs WHERE status = 'error'
        ORDER BY updated_at DESC, id DESC LIMIT ?`),
    };
  }

  /** Подписка на постановку: циклы просыпаются сразу, а не по опросу. */
  onWake(listener: (kind: JobKind) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private wake(kind: JobKind): void {
    for (const l of this.listeners) l(kind);
  }

  private upsert(recordId: string, kind: JobKind, status: 'pending' | 'skipped', delayMs: number, rev?: number): void {
    const contentRev = rev ?? (this.q.rev.get(recordId) as number | undefined);
    if (contentRev === undefined) return;
    const now = this.now();
    this.q.upsert.run({ recordId, kind, status, rev: contentRev, runAfter: now + delayMs, at: new Date(now).toISOString() });
  }

  /** Поставить задачу: `pending` с текущей версией записи; повторная постановка сдвигает `run_after`. */
  enqueue(recordId: string, kind: JobKind, { delayMs = 0, contentRev }: { delayMs?: number; contentRev?: number } = {}): void {
    this.upsert(recordId, kind, 'pending', delayMs, contentRev);
    // После коммита внешней транзакции: цикл всё равно начнёт не раньше следующего тика.
    queueMicrotask(() => this.wake(kind));
  }

  /** Задача не нужна (приватная запись, короткая заметка): `skipped`, внешнего запроса нет. */
  skip(recordId: string, kind: JobKind, contentRev?: number): void {
    this.upsert(recordId, kind, 'skipped', 0, contentRev);
  }

  /** Взять готовую задачу: первая `pending` с наступившим `run_after`. */
  claim(kind: JobKind): Job | null {
    return this.db.transaction(() => {
      const row = this.q.next.get(kind, this.now()) as JobRow | undefined;
      if (!row) return null;
      this.q.markRunning.run(new Date(this.now()).toISOString(), row.id);
      return toJob({ ...row, status: 'running' });
    })();
  }

  /** `done` — только если задача всё ещё `running` с той же версией. Иначе false: её уже поставили заново. */
  complete(job: Job): boolean {
    return this.q.finish.run({ id: job.id, rev: job.contentRev, status: 'done', error: null, at: this.iso() }).changes > 0;
  }

  /** `skipped` по итогам запуска (запись стала приватной и т. п.). */
  skipRunning(job: Job): boolean {
    return this.q.finish.run({ id: job.id, rev: job.contentRev, status: 'skipped', error: null, at: this.iso() }).changes > 0;
  }

  /**
   * Неудача: временная — новая попытка по расписанию, после 5-й — `error`; постоянная — сразу `error`.
   * Возвращает итоговое состояние или null, если задачу уже поставили заново.
   */
  fail(job: Job, error: string, { retryable }: { retryable: boolean }): 'pending' | 'error' | null {
    const attempts = job.attempts + 1;
    const base = { id: job.id, rev: job.contentRev, attempts, error: error.slice(0, 1000), at: this.iso() };
    if (retryable && attempts < MAX_ATTEMPTS) {
      const delay = this.delays[Math.min(attempts - 1, this.delays.length - 1)] ?? 0;
      return this.q.failRetry.run({ ...base, runAfter: this.now() + delay }).changes > 0 ? 'pending' : null;
    }
    return this.q.failFinal.run(base).changes > 0 ? 'error' : null;
  }

  /** Вернуть задачу в очередь, не тратя попытку (сервис стал недоступен во время запуска). */
  release(job: Job): void {
    this.q.release.run(this.iso(), job.id);
  }

  /**
   * Результат устарел (запись поменялась). Обычно задачу уже поставили заново — тогда ничего не делаем;
   * если нет — ставим с текущей версией, чтобы не потерять обработку.
   */
  requeueIfRunning(job: Job): void {
    this.q.requeue.run({ id: job.id, at: this.iso(), now: this.now() });
  }

  /** При старте сервера: прерванные задачи снова `pending`. */
  resetRunning(): number {
    return this.q.resetRunning.run(this.iso()).changes;
  }

  /** `error` → `pending`, попытки с нуля; без условия — все ошибки. Возвращает, сколько поставлено. */
  retry({ recordId, kind }: { recordId?: string; kind?: JobKind } = {}): number {
    const where = ["status = 'error'"];
    const params: unknown[] = [this.now(), this.iso()];
    if (recordId !== undefined) {
      where.push('record_id = ?');
      params.push(recordId);
    }
    if (kind !== undefined) {
      where.push('kind = ?');
      params.push(kind);
    }
    const changes = this.db
      .prepare(`UPDATE jobs SET status = 'pending', attempts = 0, run_after = ?, last_error = NULL, updated_at = ? WHERE ${where.join(' AND ')}`)
      .run(...params).changes;
    if (changes > 0) {
      this.wake('embed');
      this.wake('ai');
    }
    return changes;
  }

  get(recordId: string, kind: JobKind): Job | null {
    const row = this.q.byRecord.get(recordId, kind) as JobRow | undefined;
    return row ? toJob(row) : null;
  }

  /** Ближайший `run_after` среди `pending`; null — ждать нечего. */
  nextRunAfter(kind: JobKind): number | null {
    return (this.q.nextRunAfter.get(kind) as number | null) ?? null;
  }

  counts(): Record<JobKind, Record<JobStatus, number>> {
    const empty = (): Record<JobStatus, number> => Object.fromEntries(JOB_STATUSES.map((s) => [s, 0])) as Record<JobStatus, number>;
    const out: Record<JobKind, Record<JobStatus, number>> = { embed: empty(), ai: empty() };
    for (const r of this.q.counts.all() as { kind: JobKind; status: JobStatus; n: number }[]) out[r.kind][r.status] = r.n;
    return out;
  }

  /**
   * Счётчики по записям (удалённые записи в базе уже отсутствуют): `failed` — есть задача в ошибке,
   * `queued` — без ошибок есть `pending`/`running`, `ready` — остальные.
   */
  recordCounts(): RecordsProcessingCounts {
    const total = this.q.recordsTotal.get() as number;
    const failed = this.q.recordsFailed.get() as number;
    const queued = this.q.recordsQueued.get() as number;
    return { total, ready: total - failed - queued, queued, failed };
  }

  errors(limit = 50): JobError[] {
    return (this.q.errors.all(limit) as { record_id: string; kind: JobKind; last_error: string | null; attempts: number; updated_at: string }[]).map((r) => ({
      recordId: r.record_id,
      kind: r.kind,
      error: r.last_error ?? '',
      attempts: r.attempts,
      at: r.updated_at,
    }));
  }

  private iso(): string {
    return new Date(this.now()).toISOString();
  }
}
