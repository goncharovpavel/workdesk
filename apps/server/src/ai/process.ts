import type Database from 'better-sqlite3';
import { validateAiResult, validateKeywordsResult, type AiResult, type RecordType } from '@workdesk/shared';
import type { Job, JobQueue } from '../jobs/queue';
import type { RecordRow, RecordsRepo } from '../records/repo';
import { PrivateRecordError, type AiGateway } from './gateway';
import { buildKeywordsMessages, buildMessages, type PromptInput } from './prompt';
import { AiHttpError, AiNetworkError } from './types';
import { t } from '../i18n';
import { getLanguage } from '../settings/language';

/**
 * Задача `ai` целиком: запрос (через шлюз), проверка ответа по схеме с повторами, запись результата одной транзакцией.
 * Перед записью сверяется версия записи и что она не стала приватной; не совпало — результат отбрасывается молча.
 */

export const AI_MAX_TOKENS = 4000;
/** Лёгкий запрос «только ключевые слова»: ответ короткий. */
export const AI_KEYWORDS_MAX_TOKENS = 800;
export const AI_TIMEOUT_MS = 90_000;
/** Повторных запросов при ответе не по схеме внутри одной попытки. */
export const SCHEMA_RETRIES = 2;

export type AiOutcome = 'done' | 'stale' | 'skipped' | 'retry' | 'error' | 'waiting';

/**
 * Поля результата AI соответствуют типу записи: service/tool — есть what и useFor,
 * discussion — есть about, остальные (включая заметку и неизвестный тип) — ни what, ни about.
 * Пустая строка считается отсутствующим полем; битый JSON — пустым объектом.
 */
export function fieldsMatchType(fieldsJson: string | null, type: RecordType | null): boolean {
  let fields: Record<string, unknown> = {};
  if (fieldsJson !== null) {
    try {
      const value: unknown = JSON.parse(fieldsJson);
      if (typeof value === 'object' && value !== null && !Array.isArray(value)) fields = value as Record<string, unknown>;
    } catch {
      // битые поля — как пустые: для service/tool это полный режим
    }
  }
  const has = (key: string): boolean => typeof fields[key] === 'string' && (fields[key] as string).trim() !== '';
  if (type === 'service' || type === 'tool') return has('what') && has('useFor');
  if (type === 'discussion') return has('about');
  return !has('what') && !has('about');
}

export class AiProcessor {
  private readonly q;

  constructor(
    private readonly db: Database.Database,
    private readonly repo: RecordsRepo,
    private readonly jobs: JobQueue,
    private readonly gateway: AiGateway,
    private readonly options: { timeoutMs?: number } = {},
  ) {
    this.q = {
      upsertAi: db.prepare(`INSERT INTO record_ai (record_id, title, summary, tags, fields, model, content_rev, processed_at, keywords)
        VALUES (@id, @title, @summary, @tags, @fields, @model, @rev, @at, @keywords)
        ON CONFLICT (record_id) DO UPDATE SET title = excluded.title, summary = excluded.summary, tags = excluded.tags,
          fields = excluded.fields, model = excluded.model, content_rev = excluded.content_rev, processed_at = excluded.processed_at,
          keywords = excluded.keywords`),
      setKeywords: db.prepare('UPDATE record_ai SET keywords = ? WHERE record_id = ?'),
      setType: db.prepare(`UPDATE records SET type = ?, type_source = 'ai' WHERE id = ? AND (type_source IS NULL OR type_source = 'ai')`),
    };
  }

  /** Тип спрашивается, только если его не задали правило, ручной выбор или вид «заметка». */
  static asksType(row: Pick<RecordRow, 'kind' | 'type_source'>): boolean {
    return row.kind === 'bookmark' && (row.type_source === null || row.type_source === 'ai');
  }

  async run(job: Job): Promise<AiOutcome> {
    const row = this.repo.get(job.recordId);
    if (!row) {
      this.jobs.complete(job);
      return 'done';
    }
    if (row.content_rev !== job.contentRev) {
      this.jobs.requeueIfRunning(job);
      return 'stale';
    }
    if (!this.repo.aiNeeded(row)) {
      this.jobs.skipRunning(job);
      return 'skipped';
    }
    if (!this.gateway.configured()) {
      this.jobs.release(job);
      return 'waiting';
    }

    const askType = AiProcessor.asksType(row);
    const note = row.kind === 'note';
    const input: PromptInput = {
      kind: row.kind,
      noteSource: row.note_source,
      host: row.host,
      card: { title: row.title, description: row.description, siteName: row.site_name, pageType: row.page_type },
      tabTitle: row.tab_title,
      discussion: row.discussion_saved === null ? null : { savedComments: row.discussion_saved, totalComments: row.discussion_total },
      text: row.card_only === 1 ? '' : this.repo.text(row.id),
      cardOnly: row.card_only === 1,
      askType,
      knownType: row.type,
    };

    // Лёгкий режим: результат для текущего текста уже есть, поля соответствуют текущему типу,
    // но ключевые слова ещё не спрашивали. Смена типа/правило делает поля несовместимыми — тогда полный режим.
    if (row.ai_summary !== null && row.ai_content_rev === row.content_rev && row.ai_keywords === null && fieldsMatchType(row.ai_fields, row.type)) {
      return this.runKeywords(job, row, input);
    }

    const lang = getLanguage();
    const messages = buildMessages(input, lang);
    let result: AiResult | null = null;
    let model = this.gateway.model();
    let lastProblem = '';
    for (let i = 0; i <= SCHEMA_RETRIES && result === null; i++) {
      let content: string | null;
      let finish: string | null;
      try {
        const res = await this.gateway.chat({
          recordIds: [row.id],
          messages,
          maxTokens: AI_MAX_TOKENS,
          json: true,
          timeoutMs: this.options.timeoutMs ?? AI_TIMEOUT_MS,
          // Время последней отправки — после проверки приватности в шлюзе, до запроса к провайдеру.
          beforeSend: () => this.repo.markAiSent([row.id], new Date(this.jobs.now()).toISOString()),
        });
        content = res.content;
        finish = res.finishReason;
        if (res.model) model = res.model;
      } catch (err) {
        return this.failure(job, err);
      }
      if (finish === 'length') {
        lastProblem = t().aiCutOff;
        continue;
      }
      const checked = validateAiResult(content ?? '', { askType, knownType: row.type, note, selectionNote: row.note_source === 'selection', lang });
      if (checked.ok) result = checked.value;
      else lastProblem = checked.error;
    }
    if (result === null) {
      this.jobs.fail(job, t().aiSchema(SCHEMA_RETRIES + 1, lastProblem), { retryable: false });
      return 'error';
    }
    if (this.write(job, result, model, { askedType: askType, type: row.type })) return 'done';
    this.jobs.requeueIfRunning(job);
    return 'stale';
  }

  /** Запрос только за ключевыми словами: остальные поля результата не трогаются, векторы не пересчитываются. */
  private async runKeywords(job: Job, row: RecordRow, input: PromptInput): Promise<AiOutcome> {
    const messages = buildKeywordsMessages(input, getLanguage());
    let keywords: string[] | null = null;
    let lastProblem = '';
    for (let i = 0; i <= SCHEMA_RETRIES && keywords === null; i++) {
      let content: string | null;
      let finish: string | null;
      try {
        const res = await this.gateway.chat({
          recordIds: [row.id],
          messages,
          maxTokens: AI_KEYWORDS_MAX_TOKENS,
          json: true,
          timeoutMs: this.options.timeoutMs ?? AI_TIMEOUT_MS,
          beforeSend: () => this.repo.markAiSent([row.id], new Date(this.jobs.now()).toISOString()),
        });
        content = res.content;
        finish = res.finishReason;
      } catch (err) {
        return this.failure(job, err);
      }
      if (finish === 'length') {
        lastProblem = t().aiCutOff;
        continue;
      }
      const checked = validateKeywordsResult(content ?? '');
      if (checked.ok) keywords = checked.value;
      else lastProblem = checked.error;
    }
    if (keywords === null) {
      this.jobs.fail(job, t().aiSchema(SCHEMA_RETRIES + 1, lastProblem), { retryable: false });
      return 'error';
    }
    if (this.writeKeywords(job, keywords)) return 'done';
    this.jobs.requeueIfRunning(job);
    return 'stale';
  }

  private failure(job: Job, err: unknown): AiOutcome {
    if (err instanceof PrivateRecordError) {
      // Запись стала приватной: переключатель уже поставил `skipped`; если нет — ставим сами.
      this.jobs.skipRunning(job);
      return 'skipped';
    }
    if (err instanceof AiHttpError || err instanceof AiNetworkError) {
      const state = this.jobs.fail(job, err.message, { retryable: err.retryable });
      return state === 'error' ? 'error' : 'retry';
    }
    this.jobs.fail(job, `AI: ${err instanceof Error ? err.message : String(err)}`, { retryable: true });
    return 'retry';
  }

  /**
   * Результат одной транзакцией: record_ai, тип (если решал AI), строка индекса, постановка `embed`.
   * Если запуск спрашивал тип, а запись за это время получила правило или ручной выбор (или её тип изменился),
   * ответ относится к другому типу: не пишем ни тип, ни поля, задача вернётся в `pending`.
   */
  private write(job: Job, r: AiResult, model: string, start: { askedType: boolean; type: RecordRow['type'] }): boolean {
    return this.db.transaction(() => {
      const now = this.repo.get(job.recordId);
      if (!now || now.content_rev !== job.contentRev || now.private === 1) return false;
      if (start.askedType && !AiProcessor.asksType(now)) return false;
      if (now.type !== start.type) return false;
      if (!this.jobs.complete(job)) return false;
      this.q.upsertAi.run({
        id: job.recordId,
        title: now.kind === 'note' && now.note_source !== 'selection' ? null : r.title,
        summary: r.summary,
        tags: JSON.stringify(r.tags),
        fields: JSON.stringify(r.fields),
        keywords: JSON.stringify(r.keywords),
        model,
        rev: job.contentRev,
        at: new Date(this.jobs.now()).toISOString(),
      });
      if (r.type && AiProcessor.asksType(now)) this.q.setType.run(r.type, job.recordId);
      this.repo.reindex(job.recordId);
      this.jobs.enqueue(job.recordId, 'embed', { contentRev: now.content_rev });
      return true;
    })();
  }

  /**
   * Только `record_ai.keywords` одной транзакцией: запись есть, версия та же, не приватная, задача `complete`.
   * Заголовок, пересказ, теги, поля, тип, модель и `processed_at` не меняются; задача `embed` не ставится.
   */
  private writeKeywords(job: Job, keywords: string[]): boolean {
    return this.db.transaction(() => {
      const now = this.repo.get(job.recordId);
      if (!now || now.content_rev !== job.contentRev || now.private === 1) return false;
      if (!this.jobs.complete(job)) return false;
      this.q.setKeywords.run(JSON.stringify(keywords), job.recordId);
      this.repo.reindex(job.recordId);
      return true;
    })();
  }
}
