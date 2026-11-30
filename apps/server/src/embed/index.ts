import type Database from 'better-sqlite3';
import type { Job, JobQueue } from '../jobs/queue';
import type { RecordsRepo } from '../records/repo';
import { EmbedUnavailableError, type EmbedService } from './service';
import { vecBlob } from './vec';
import { t } from '../i18n';

/**
 * Задача `embed`: досчитывает только устаревшие части записи.
 * - `card` — заголовок и описание карточки одним фрагментом (у заметок нет);
 * - `text` — текст нарезкой chunkText (350 токенов, перекрытие 50), не больше 400 фрагментов; у «только карточки» нет;
 * - `summary` — пересказ AI, когда он есть;
 * - `why` — «Зачем» закладки как есть, без приставки; у заметок нет.
 * `card`, `text` и `why` пересчитываются, если их `rev` не равен `content_rev` записи (а `why` — ещё и если
 * текст не совпал); `summary` — если пересказ появился или сменился, и удаляется, если результата AI больше нет.
 * Части заменяются одной транзакцией, с проверкой, что запись не менялась.
 */

type Part = 'card' | 'text' | 'summary' | 'why';
type PartPlan = { part: Part; texts: string[]; rev: number };

type State = { kind: string; content_rev: number; card_only: number; title: string | null; description: string | null; summary: string | null; why: string | null };

export class EmbedIndexer {
  private readonly q;

  constructor(
    private readonly db: Database.Database,
    private readonly repo: RecordsRepo,
    private readonly jobs: JobQueue,
    private readonly embed: EmbedService,
  ) {
    this.q = {
      state: db.prepare(`SELECT r.kind, r.content_rev, r.card_only, r.why, c.title, c.description, a.summary
        FROM records r LEFT JOIN record_cards c ON c.record_id = r.id LEFT JOIN record_ai a ON a.record_id = r.id WHERE r.id = ?`),
      parts: db.prepare(`SELECT part, min(rev) AS minRev, max(rev) AS maxRev, count(*) AS n,
        group_concat(CASE WHEN part IN ('summary', 'why') THEN text END, char(31)) AS texts FROM chunks WHERE record_id = ? GROUP BY part`),
      insertChunk: db.prepare('INSERT INTO chunks (record_id, part, ord, text, rev) VALUES (?, ?, ?, ?, ?)'),
      insertVec: db.prepare('INSERT INTO chunk_vecs (rowid, embedding) VALUES (?, ?)'),
    };
  }

  private state(id: string): State | null {
    return (this.q.state.get(id) as State | undefined) ?? null;
  }

  /** Что нужно пересчитать (без вызова модели, кроме нарезки текста). */
  private async plan(id: string, s: State): Promise<{ build: PartPlan[]; drop: Part[] }> {
    const have = new Map<Part, { minRev: number; maxRev: number; n: number; texts: string }>();
    for (const r of this.q.parts.all(id) as { part: Part; minRev: number; maxRev: number; n: number; texts: string }[]) have.set(r.part, r);
    const fresh = (part: Part) => {
      const h = have.get(part);
      return h !== undefined && h.minRev === s.content_rev && h.maxRev === s.content_rev;
    };
    const build: PartPlan[] = [];
    const drop: Part[] = [];

    const cardText = s.kind === 'bookmark' ? [s.title, s.description].filter((x): x is string => Boolean(x && x.trim())).join('\n') : '';
    if (cardText === '') {
      if (have.has('card')) drop.push('card');
    } else if (!fresh('card')) build.push({ part: 'card', texts: [cardText], rev: s.content_rev });

    const text = s.card_only === 1 ? '' : this.repo.text(id);
    if (text.trim() === '') {
      if (have.has('text')) drop.push('text');
    } else if (!fresh('text')) build.push({ part: 'text', texts: await this.embed.chunk(text), rev: s.content_rev });

    if (s.summary === null) {
      if (have.has('summary')) drop.push('summary');
    } else if (have.get('summary')?.texts !== s.summary) build.push({ part: 'summary', texts: [s.summary], rev: s.content_rev });

    // «Зачем» — отдельная часть текста как есть; пустое значение удаляет часть. У заметок части нет никогда.
    const why = s.kind === 'bookmark' ? (s.why?.trim() ?? '') : '';
    const whyHave = have.get('why');
    if (why === '') {
      if (whyHave) drop.push('why');
    } else if (!whyHave || whyHave.minRev !== s.content_rev || whyHave.maxRev !== s.content_rev || whyHave.texts !== why) {
      build.push({ part: 'why', texts: [why], rev: s.content_rev });
    }
    return { build, drop };
  }

  /** Выполнить задачу. Ошибки модели — повтор по расписанию; модель недоступна — задача ждёт без траты попытки. */
  async run(job: Job): Promise<'done' | 'stale' | 'retry' | 'waiting'> {
    const s = this.state(job.recordId);
    if (!s) {
      this.jobs.complete(job);
      return 'done';
    }
    if (s.content_rev !== job.contentRev) return this.stale(job);
    try {
      const { build, drop } = await this.plan(job.recordId, s);
      const vectors: Float32Array[][] = [];
      for (const p of build) vectors.push(await this.embed.embedPassages(p.texts));
      const written = this.db.transaction(() => {
        const now = this.state(job.recordId);
        if (!now || now.content_rev !== job.contentRev) return false;
        build.forEach((p, i) => {
          // Пересказ или «Зачем» сменились, пока считали: эту часть не пишем, следующая задача её досчитает.
          if (p.part === 'summary' && now.summary !== p.texts[0]) return;
          if (p.part === 'why' && (now.kind !== 'bookmark' || (now.why?.trim() ?? '') !== p.texts[0])) return;
          this.repo.deleteChunks(job.recordId, p.part);
          p.texts.forEach((text, ord) => {
            const info = this.q.insertChunk.run(job.recordId, p.part, ord, text, p.rev);
            this.q.insertVec.run(BigInt(info.lastInsertRowid), vecBlob(vectors[i]![ord]!));
          });
        });
        for (const part of drop) this.repo.deleteChunks(job.recordId, part);
        return this.jobs.complete(job);
      })();
      return written ? 'done' : this.stale(job);
    } catch (err) {
      if (err instanceof EmbedUnavailableError) {
        this.jobs.release(job);
        return 'waiting';
      }
      this.jobs.fail(job, t().embedFailed(err instanceof Error ? err.message : String(err)), { retryable: true });
      return 'retry';
    }
  }

  /** Запись поменялась: результат отбрасывается молча, новая задача уже в очереди. */
  private stale(job: Job): 'stale' {
    this.jobs.requeueIfRunning(job);
    return 'stale';
  }
}
