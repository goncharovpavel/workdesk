import type Database from 'better-sqlite3';
import { noteFirstLine, validateBlocks, type CaptureResponse, type CaptureStatus, type Discussion, type JobStatus, type NoteSource, type PageCard, type RecordFilter, type RecordType, type StoredInfo, type TextBlock, type TextSource, type TypeSource } from '@workdesk/shared';
import { JobQueue } from '../jobs/queue';
import { RulesRepo } from '../rules/repo';
import { stemText } from '../search/stem';
import { FILTER_SQL } from './filter';

/** Запросы к базе: записи, карточки, тексты, captures и строки полнотекстового индекса. */

export type RecordRow = {
  seq: number;
  id: string;
  kind: 'bookmark' | 'note';
  url: string | null;
  url_key: string | null;
  host: string | null;
  tab_title: string | null;
  captured_at: string | null;
  created_at: string;
  updated_at: string;
  text_source: TextSource | null;
  extractor: string | null;
  text_truncated: number;
  card_only: number;
  thumb_name: string | null;
  discussion_saved: number | null;
  discussion_total: number | null;
  why: string | null;
  read_later_at: string | null;
  private: number;
  note_source: NoteSource | null;
  refreshed_at: string | null;
  type: RecordType | null;
  type_source: TypeSource | null;
  content_rev: number;
  title: string | null;
  description: string | null;
  site_name: string | null;
  page_type: string | null;
  published_at: string | null;
  image_url: string | null;
  /** Начало текста заметки (для заголовка и описания в списке); у закладок null. */
  note_head: string | null;
  /** Результат AI (record_ai) или null. */
  ai_title: string | null;
  ai_summary: string | null;
  /** JSON-массив. */
  ai_tags: string | null;
  /** JSON-объект. */
  ai_fields: string | null;
  /** JSON-массив слов для поиска; NULL — ключевые слова ещё не спрашивали. */
  ai_keywords: string | null;
  ai_model: string | null;
  ai_processed_at: string | null;
  /** Когда текст последний раз уходил AI-провайдеру; null — не уходил. */
  ai_sent_at: string | null;
  /** Версия содержимого, для которой получен результат AI; null — результата нет. */
  ai_content_rev: number | null;
  /** Задача `ai`: статус и причина ошибки. */
  ai_status: JobStatus | null;
  ai_error: string | null;
};

export type NewBookmark = {
  id: string;
  url: string;
  urlKey: string;
  host: string;
  tabTitle: string;
  capturedAt: string;
  createdAt: string;
  textSource: TextSource;
  extractor: string | null;
  textTruncated: boolean;
  thumbName: string | null;
  discussion: Discussion | null;
  card: PageCard;
  text: string;
  blocks: TextBlock[] | null;
};

/** Сколько символов текста заметки читает список: хватает на заголовок и описание. */
const NOTE_HEAD_CHARS = 2000;

const SELECT_RECORD = `
  SELECT r.*, c.title, c.description, c.site_name, c.page_type, c.published_at, c.image_url,
    substr(t.text, 1, ${NOTE_HEAD_CHARS}) AS note_head,
    a.title AS ai_title, a.summary AS ai_summary, a.tags AS ai_tags, a.fields AS ai_fields, a.keywords AS ai_keywords, a.model AS ai_model,
    a.content_rev AS ai_content_rev, a.processed_at AS ai_processed_at, j.status AS ai_status, j.last_error AS ai_error
  FROM records r LEFT JOIN record_cards c ON c.record_id = r.id
  LEFT JOIN record_texts t ON t.record_id = r.id AND r.kind = 'note'
  LEFT JOIN record_ai a ON a.record_id = r.id
  LEFT JOIN jobs j ON j.record_id = r.id AND j.kind = 'ai'`;

/** Заметка короче — пересказывать нечего: задача `ai` не нужна. */
export const NOTE_AI_MIN_CHARS = 200;
/** Задержка обработки после правки заметки: модель считает заметку один раз, после паузы в наборе. */
export const NOTE_DELAY_MS = 60_000;

/** Результат AI для индекса: заголовок и теги — в колонку заголовка, пересказ и ключевые слова — в описание. */
export type AiIndex = { title: string | null; summary: string; tags: string[]; keywords: string[] } | null;

/** Текст строки индекса закладки: заголовок (карточка + вкладка + «зачем» + AI), описание (+ пересказ + ключевые слова), текст — основами. */
export function ftsColumns(
  card: Pick<PageCard, 'title' | 'description'>,
  tabTitle: string | null,
  text: string,
  why: string | null = null,
  ai: AiIndex = null,
): [string, string, string] {
  return [
    stemText([card.title ?? '', tabTitle ?? '', why ?? '', ai?.title ?? '', ...(ai?.tags ?? [])].join(' ')),
    stemText([card.description ?? '', ai?.summary ?? '', ...(ai?.keywords ?? [])].join(' ')),
    stemText(text),
  ];
}

/** Строка индекса заметки: заголовок — первая строка, вкладка источника, AI-заголовок и теги AI; описание — пересказ и ключевые слова; текст — текст. */
export function noteFtsColumns(text: string, tabTitle: string | null, ai: AiIndex = null): [string, string, string] {
  return [
    stemText([noteFirstLine(text).line, tabTitle ?? '', ai?.title ?? '', ...(ai?.tags ?? [])].join(' ')),
    stemText([ai?.summary ?? '', ...(ai?.keywords ?? [])].join(' ')),
    stemText(text),
  ];
}

export function parseTags(json: string | null): string[] {
  if (!json) return [];
  try {
    const v: unknown = JSON.parse(json);
    return Array.isArray(v) ? v.filter((t): t is string => typeof t === 'string') : [];
  } catch {
    return [];
  }
}

/** Ключевые слова из JSON-массива; NULL и битое — пустой список. */
export function parseKeywords(json: string | null): string[] {
  return parseTags(json);
}

/** Единственная сборка строки индекса — из текущего состояния записи (карточка, вкладка, «зачем», текст, AI). */
export function indexColumns(row: RecordRow, text: string): [string, string, string] {
  const ai: AiIndex =
    row.ai_summary !== null
      ? { title: row.ai_title, summary: row.ai_summary, tags: parseTags(row.ai_tags), keywords: parseKeywords(row.ai_keywords) }
      : null;
  // У заметки индекс не должен находить по заголовку/пересказу старой версии текста.
  if (row.kind === 'note') {
    const fresh = row.ai_summary !== null && row.ai_content_rev === row.content_rev ? ai : null;
    return noteFtsColumns(text, row.tab_title, fresh);
  }
  return ftsColumns({ title: row.title, description: row.description }, row.tab_title, text, row.why, ai);
}

export type RecordsRepoOptions = { jobs?: JobQueue; rules?: RulesRepo };

/** Новая версия закладки при «Обновить»: всё, кроме url, created_at, why и read_later_at. */
export type BookmarkUpdate = {
  id: string;
  tabTitle: string;
  capturedAt: string;
  updatedAt: string;
  textSource: TextSource;
  extractor: string | null;
  textTruncated: boolean;
  /** Новое имя файла; null — миниатюра остаётся прежней. */
  thumbName: string | null;
  discussion: Discussion | null;
  card: PageCard;
  text: string;
  blocks: TextBlock[] | null;
};

export type MetaChange = { why?: string | null; readLater?: boolean };

export class RecordsRepo {
  private readonly q;
  /** Готовые запросы `matchRows` по числу плейсхолдеров: основа передаётся параметром. */
  private readonly matchRowsStmts = new Map<number, Database.Statement>();
  readonly jobs: JobQueue;
  readonly rules: RulesRepo;

  constructor(
    readonly db: Database.Database,
    options: RecordsRepoOptions = {},
  ) {
    this.jobs = options.jobs ?? new JobQueue(db);
    this.rules = options.rules ?? new RulesRepo(db);
    this.q = {
      captureById: db.prepare('SELECT status, record_id AS recordId FROM captures WHERE capture_id = ?'),
      insertCapture: db.prepare('INSERT INTO captures (capture_id, record_id, status, created_at) VALUES (?, ?, ?, ?)'),
      bookmarkByKey: db.prepare("SELECT id FROM records WHERE kind = 'bookmark' AND url_key = ?").pluck(),
      insertRecord: db.prepare(`INSERT INTO records
        (id, kind, url, url_key, host, tab_title, captured_at, created_at, updated_at, text_source, extractor, text_truncated, card_only, thumb_name, discussion_saved, discussion_total)
        VALUES (@id, 'bookmark', @url, @urlKey, @host, @tabTitle, @capturedAt, @createdAt, @createdAt, @textSource, @extractor, @textTruncated, @cardOnly, @thumbName, @discussionSaved, @discussionTotal)`),
      insertCard: db.prepare(`INSERT INTO record_cards (record_id, title, description, site_name, page_type, published_at, image_url)
        VALUES (@id, @title, @description, @siteName, @pageType, @publishedAt, @imageUrl)`),
      insertText: db.prepare('INSERT INTO record_texts (record_id, text, blocks) VALUES (?, ?, ?)'),
      deleteFts: db.prepare('DELETE FROM records_fts WHERE rowid = ?'),
      insertFts: db.prepare('INSERT INTO records_fts (rowid, title, description, body) VALUES (?, ?, ?, ?)'),
      recordById: db.prepare(`${SELECT_RECORD} WHERE r.id = ?`),
      textById: db.prepare('SELECT text FROM record_texts WHERE record_id = ?').pluck(),
      textWithBlocks: db.prepare('SELECT text, blocks FROM record_texts WHERE record_id = ?'),
      feed: Object.fromEntries(
        Object.entries(FILTER_SQL).map(([f, where]) => [
          f,
          {
            first: db.prepare(`${SELECT_RECORD} WHERE ${where} ORDER BY r.seq DESC LIMIT ?`),
            before: db.prepare(`${SELECT_RECORD} WHERE r.seq < ? AND ${where} ORDER BY r.seq DESC LIMIT ?`),
          },
        ]),
      ) as Record<RecordFilter, { first: Database.Statement; before: Database.Statement }>,
      deleteRecord: db.prepare('DELETE FROM records WHERE id = ?'),
      search: Object.fromEntries(
        Object.entries(FILTER_SQL).map(([f, where]) => [
          f,
          db.prepare(`SELECT f.rowid AS seq, bm25(records_fts, 5.0, 2.0, 1.0) AS score
            FROM records_fts f JOIN records r ON r.seq = f.rowid
            WHERE records_fts MATCH ? AND ${where} ORDER BY score LIMIT ?`),
        ]),
      ) as Record<RecordFilter, Database.Statement>,
      recordBySeq: db.prepare(`${SELECT_RECORD} WHERE r.seq = ?`),
      textChars: db.prepare('SELECT length(text) FROM record_texts WHERE record_id = ?').pluck(),
      updateRecord: db.prepare(`UPDATE records SET tab_title = @tabTitle, captured_at = @capturedAt, updated_at = @updatedAt,
        text_source = @textSource, extractor = @extractor, text_truncated = @textTruncated, card_only = @cardOnly,
        thumb_name = coalesce(@thumbName, thumb_name), discussion_saved = @discussionSaved, discussion_total = @discussionTotal,
        refreshed_at = @updatedAt, content_rev = content_rev + 1
        WHERE id = @id`),
      updateCard: db.prepare(`UPDATE record_cards SET title = @title, description = @description, site_name = @siteName,
        page_type = @pageType, published_at = @publishedAt, image_url = @imageUrl WHERE record_id = @id`),
      updateText: db.prepare('UPDATE record_texts SET text = ?, blocks = ? WHERE record_id = ?'),
      updateMeta: db.prepare('UPDATE records SET why = @why, read_later_at = @readLaterAt, updated_at = @updatedAt WHERE id = @id'),
      updateType: db.prepare("UPDATE records SET type = ?, type_source = 'manual' WHERE id = ?"),
      markManual: db.prepare("UPDATE records SET type_source = 'manual' WHERE id = ?"),
      markAiSent: db.prepare('UPDATE records SET ai_sent_at = ? WHERE id = ?'),
      chunkIds: db.prepare('SELECT id FROM chunks WHERE record_id = ?').pluck(),
      hasVecTable: db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'chunk_vecs'").pluck(),
    };
  }

  /** Прежний итог нажатия: статус и запись. */
  findCapture(captureId: string): { status: CaptureStatus; recordId: string } | null {
    const row = this.q.captureById.get(captureId) as { status: CaptureStatus; recordId: string } | undefined;
    return row ? { status: row.status, recordId: row.recordId } : null;
  }

  /** Ответ плагину: статус нажатия и текущие why, readLater; `stored` — только при `exists`. */
  response(status: CaptureStatus, recordId: string): CaptureResponse {
    const row = this.get(recordId);
    const body: CaptureResponse = { status, recordId, why: row?.why ?? null, readLater: Boolean(row?.read_later_at) };
    if (status === 'exists' && row) body.stored = this.stored(row);
    return body;
  }

  stored(row: RecordRow): StoredInfo {
    return {
      createdAt: row.created_at,
      capturedAt: row.captured_at,
      updatedAt: row.updated_at,
      textChars: (this.q.textChars.get(row.id) as number | undefined) ?? 0,
      cardOnly: row.card_only === 1,
      discussion: row.discussion_saved === null ? null : { savedComments: row.discussion_saved, totalComments: row.discussion_total },
    };
  }

  findBookmarkByKey(urlKey: string): string | null {
    return (this.q.bookmarkByKey.get(urlKey) as string | undefined) ?? null;
  }

  recordCapture(captureId: string, recordId: string, status: CaptureStatus, at: string): void {
    this.q.insertCapture.run(captureId, recordId, status, at);
  }

  /** Запись, карточка, текст, строка индекса и captures — одной транзакцией. */
  insertBookmark(b: NewBookmark, captureId: string): void {
    this.db.transaction(() => {
      this.q.insertRecord.run({
        id: b.id,
        url: b.url,
        urlKey: b.urlKey,
        host: b.host,
        tabTitle: b.tabTitle,
        capturedAt: b.capturedAt,
        createdAt: b.createdAt,
        textSource: b.textSource,
        extractor: b.extractor,
        textTruncated: b.textTruncated ? 1 : 0,
        cardOnly: b.text === '' ? 1 : 0,
        thumbName: b.thumbName,
        discussionSaved: b.discussion?.savedComments ?? null,
        discussionTotal: b.discussion?.totalComments ?? null,
      });
      this.q.insertCard.run({ id: b.id, ...b.card });
      this.q.insertText.run(b.id, b.text, b.blocks === null ? null : JSON.stringify(b.blocks));
      this.rules.applyToRecord(b.id);
      this.reindex(b.id);
      this.q.insertCapture.run(captureId, b.id, 'saved', b.createdAt);
      this.schedule(b.id);
    })();
  }

  /**
   * Постановка обработки записи: `embed` всегда, `ai` — если нужна (не приватная, заметка не короче 200 символов),
   * иначе `ai` — `skipped`. Вызывается внутри транзакции изменения записи.
   */
  schedule(id: string, { delayMs = 0, embed = true, ai = true }: { delayMs?: number; embed?: boolean; ai?: boolean } = {}): void {
    const row = this.get(id);
    if (!row) return;
    if (embed) this.jobs.enqueue(id, 'embed', { delayMs, contentRev: row.content_rev });
    if (!ai) return;
    if (this.aiNeeded(row)) this.jobs.enqueue(id, 'ai', { delayMs, contentRev: row.content_rev });
    else this.jobs.skip(id, 'ai', row.content_rev);
  }

  /** Нужен ли запрос к AI: приватное не уходит никогда; короткую заметку пересказывать незачем. */
  aiNeeded(row: Pick<RecordRow, 'id' | 'kind' | 'private'>): boolean {
    if (row.private === 1) return false;
    if (row.kind === 'note') return ((this.q.textChars.get(row.id) as number | undefined) ?? 0) >= NOTE_AI_MIN_CHARS;
    return true;
  }

  /** Пересобрать строку индекса из текущего состояния записи. */
  reindex(id: string): void {
    const row = this.get(id);
    if (!row) return;
    this.replaceFts(row.seq, indexColumns(row, this.text(id)));
  }

  /** Убрать фрагменты и векторы записи (все или одной части). У vec0 нет каскада — строки удаляются по rowid. */
  deleteChunks(id: string, part?: 'card' | 'text' | 'summary' | 'why'): void {
    const ids = (part === undefined
      ? this.q.chunkIds.all(id)
      : this.db.prepare('SELECT id FROM chunks WHERE record_id = ? AND part = ?').pluck().all(id, part)) as number[];
    if (ids.length === 0) return;
    // Таблицы векторов может не быть (эмбеддинги не настроены): создаётся при старте сервиса эмбеддингов.
    if (this.q.hasVecTable.get() !== undefined) {
      const del = this.db.prepare('DELETE FROM chunk_vecs WHERE rowid = ?');
      for (const chunkId of ids) del.run(BigInt(chunkId));
    }
    if (part === undefined) this.db.prepare('DELETE FROM chunks WHERE record_id = ?').run(id);
    else this.db.prepare('DELETE FROM chunks WHERE record_id = ? AND part = ?').run(id, part);
  }

  /**
   * Обновление закладки одной транзакцией: запись, карточка, текст, строка индекса и captures (`updated`).
   * Возвращает прежнее имя файла миниатюры, если запись переключена на новый файл (удалить после коммита).
   */
  updateBookmark(u: BookmarkUpdate, captureId: string): { previousThumb: string | null } {
    return this.db.transaction(() => {
      const before = this.get(u.id);
      if (!before) throw new Error('record disappeared');
      this.q.updateRecord.run({
        id: u.id,
        tabTitle: u.tabTitle,
        capturedAt: u.capturedAt,
        updatedAt: u.updatedAt,
        textSource: u.textSource,
        extractor: u.extractor,
        textTruncated: u.textTruncated ? 1 : 0,
        cardOnly: u.text === '' ? 1 : 0,
        thumbName: u.thumbName,
        discussionSaved: u.discussion?.savedComments ?? null,
        discussionTotal: u.discussion?.totalComments ?? null,
      });
      this.q.updateCard.run({ id: u.id, ...u.card });
      this.q.updateText.run(u.text, u.blocks === null ? null : JSON.stringify(u.blocks), u.id);
      this.rules.applyToRecord(u.id);
      this.reindex(u.id);
      this.q.insertCapture.run(captureId, u.id, 'updated', u.updatedAt);
      this.schedule(u.id);
      return { previousThumb: u.thumbName !== null && before.thumb_name !== u.thumbName ? before.thumb_name : null };
    })();
  }

  /**
   * «Зачем» и «прочитать позже»: меняются только переданные поля. `readLater: true` не сбрасывает уже стоящую дату.
   * `updated_at` и строка индекса меняются, только если что-то действительно изменилось. Смена «Зачем» ставит
   * задачу `embed` (вектор части `why`), `content_rev` при этом не растёт.
   */
  setMeta(id: string, change: MetaChange, now: string): RecordRow | null {
    return this.db.transaction(() => {
      const row = this.get(id);
      if (!row) return null;
      const why = change.why !== undefined ? change.why : row.why;
      let readLaterAt = row.read_later_at;
      if (change.readLater === true && readLaterAt === null) readLaterAt = now;
      if (change.readLater === false) readLaterAt = null;
      if (why === row.why && readLaterAt === row.read_later_at) return row;
      this.q.updateMeta.run({ id, why, readLaterAt, updatedAt: now });
      if (why !== row.why && row.kind === 'bookmark') {
        this.reindex(id);
        // Старый вектор «Зачем» убирается сразу: иначе, пока задача embed ждёт модель, старая причина ещё находит запись.
        this.deleteChunks(id, 'why');
        this.schedule(id, { ai: false });
      }
      return this.get(id);
    })();
  }

  /**
   * Ручная смена типа закладки одной транзакцией: `type_source = 'manual'`, `content_rev` не меняется.
   * Тип изменился — заново ставится задача `ai` (без `embed`): старый запуск уже не завершит её.
   */
  changeType(id: string, type: RecordType): RecordRow | null {
    return this.db.transaction(() => {
      const row = this.get(id);
      if (!row || row.kind !== 'bookmark') return null;
      if (row.type === type) {
        this.q.markManual.run(id);
      } else {
        this.q.updateType.run(type, id);
        this.schedule(id, { embed: false });
      }
      return this.get(id);
    })();
  }

  /** Замена строки индекса (обновление закладки, смена «зачем»). */
  replaceFts(seq: number, columns: [string, string, string]): void {
    this.db.transaction(() => {
      this.q.deleteFts.run(seq);
      this.q.insertFts.run(seq, ...columns);
    })();
  }

  /** Отметка «текст ушёл провайдеру»: только `ai_sent_at`, без updated_at и content_rev. */
  markAiSent(ids: string[], at: string): void {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return;
    this.db.transaction(() => {
      for (const id of unique) this.q.markAiSent.run(at, id);
    })();
  }

  get(id: string): RecordRow | null {
    return (this.q.recordById.get(id) as RecordRow | undefined) ?? null;
  }

  getBySeq(seq: number): RecordRow | null {
    return (this.q.recordBySeq.get(seq) as RecordRow | undefined) ?? null;
  }

  text(id: string): string {
    return (this.q.textById.get(id) as string | undefined) ?? '';
  }

  /** Разметка записи: JSON разбирается и заново проверяется против текста; битое → null. */
  blocks(id: string): TextBlock[] | null {
    const row = this.q.textWithBlocks.get(id) as { text: string; blocks: string | null } | undefined;
    if (!row?.blocks) return null;
    let value: unknown;
    try {
      value = JSON.parse(row.blocks);
    } catch {
      return null;
    }
    const checked = validateBlocks(value, row.text);
    return checked.ok ? checked.value : null;
  }

  feed(limit: number, beforeSeq: number | null, filter: RecordFilter = 'all'): RecordRow[] {
    const q = this.q.feed[filter];
    return (beforeSeq === null ? q.first.all(limit) : q.before.all(beforeSeq, limit)) as RecordRow[];
  }

  /**
   * Удаляет запись, карточку, текст, captures, задачи, результат AI (каскадом), фрагменты с векторами и строку индекса —
   * одной транзакцией. Возвращает имя файла миниатюры.
   */
  delete(id: string): { deleted: boolean; thumbName: string | null } {
    return this.db.transaction(() => {
      const row = this.get(id);
      if (!row) return { deleted: false, thumbName: null };
      this.deleteChunks(id);
      this.q.deleteFts.run(row.seq);
      this.q.deleteRecord.run(id);
      return { deleted: true, thumbName: row.thumb_name };
    })();
  }

  search(match: string, limit: number, filter: RecordFilter = 'all'): { seq: number; score: number }[] {
    return this.q.search[filter].all(match, limit) as { seq: number; score: number }[];
  }

  /** Какие из `seqs` совпали с запросом в любой колонке (одним запросом FTS5). */
  matchRows(match: string, seqs: number[]): Set<number> {
    if (seqs.length === 0) return new Set();
    let stmt = this.matchRowsStmts.get(seqs.length);
    if (!stmt) {
      const placeholders = seqs.map(() => '?').join(',');
      stmt = this.db.prepare(`SELECT rowid FROM records_fts WHERE records_fts MATCH ? AND rowid IN (${placeholders})`).pluck();
      this.matchRowsStmts.set(seqs.length, stmt);
    }
    const rows = stmt.all(match, ...seqs) as number[];
    return new Set(rows);
  }

  /** Какие из `seqs` совпали с запросом именно в колонке текста (одним запросом FTS5). */
  textMatches(match: string, seqs: number[]): Set<number> {
    return this.matchRows(`{body} : (${match})`, seqs);
  }
}
