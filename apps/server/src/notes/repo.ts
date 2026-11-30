import type Database from 'better-sqlite3';
import type { NoteSource } from '@workdesk/shared';
import { NOTE_DELAY_MS, type RecordRow, type RecordsRepo } from '../records/repo';

/** Заметки поверх таблиц записей: у заметки нет карточки, миниатюры, url_key и источника текста. */

export type NewNote = {
  id: string;
  text: string;
  private: boolean;
  source: NoteSource;
  createdAt: string;
  /** У заметки из выделения — источник; у заметки из приложения null. */
  url: string | null;
  host: string | null;
  tabTitle: string | null;
  /** Время выделения. */
  capturedAt: string | null;
  textTruncated: boolean;
};

export { noteFtsColumns } from '../records/repo';

export class NotesRepo {
  private readonly q;

  /** Задержка обработки заметки из приложения после создания и правки текста. */
  readonly noteDelayMs: number;

  constructor(
    readonly db: Database.Database,
    private readonly records: RecordsRepo,
    { noteDelayMs = NOTE_DELAY_MS }: { noteDelayMs?: number } = {},
  ) {
    this.noteDelayMs = noteDelayMs;
    this.q = {
      insertRecord: db.prepare(`INSERT INTO records
        (id, kind, url, host, tab_title, captured_at, created_at, updated_at, text_truncated, private, note_source, type, type_source)
        VALUES (@id, 'note', @url, @host, @tabTitle, @capturedAt, @createdAt, @createdAt, @textTruncated, @private, @source, 'note', 'note')`),
      insertText: db.prepare('INSERT INTO record_texts (record_id, text, blocks) VALUES (?, ?, NULL)'),
      insertCapture: db.prepare('INSERT INTO captures (capture_id, record_id, status, created_at) VALUES (?, ?, ?, ?)'),
      updateRecord: db.prepare('UPDATE records SET private = @private, updated_at = @updatedAt, content_rev = content_rev + 1 WHERE id = @id'),
      updateText: db.prepare('UPDATE record_texts SET text = ?, blocks = NULL WHERE record_id = ?'),
      deleteAi: db.prepare('DELETE FROM record_ai WHERE record_id = ?'),
      bumpChunks: db.prepare(`UPDATE chunks SET rev = @rev WHERE record_id = @id AND part IN ('card', 'text') AND rev = @old`),
    };
  }

  /** Убрать результат AI: строка `record_ai` и фрагмент пересказа с вектором. Индекс пересобирает вызывающий. */
  private dropAi(id: string): void {
    this.q.deleteAi.run(id);
    this.records.deleteChunks(id, 'summary');
  }

  /** Запись, текст, строка индекса и (у выделения) captures — одной транзакцией. */
  insert(n: NewNote, captureId: string | null = null): void {
    this.db.transaction(() => {
      this.q.insertRecord.run({
        id: n.id,
        url: n.url,
        host: n.host,
        tabTitle: n.tabTitle,
        capturedAt: n.capturedAt,
        createdAt: n.createdAt,
        textTruncated: n.textTruncated ? 1 : 0,
        private: n.private ? 1 : 0,
        source: n.source,
      });
      this.q.insertText.run(n.id, n.text);
      this.records.reindex(n.id);
      if (captureId !== null) this.q.insertCapture.run(captureId, n.id, 'saved', n.createdAt);
      // Заметка из приложения — с задержкой (идёт набор); «Запомнить выделенное» — сразу.
      this.records.schedule(n.id, { delayMs: n.source === 'app' ? this.noteDelayMs : 0 });
    })();
  }

  /**
   * Правка: меняются только переданные поля. `updated_at` и `content_rev` — только если что-то изменилось;
   * новый текст пересобирает строку индекса и ставит обработку с задержкой.
   * Сделали приватной: результат AI и фрагмент пересказа удаляются, индекс — без AI, задача `ai` — `skipped`.
   * Сделали обычной: ставится `ai`. Нет записи или это не заметка → null.
   */
  update(id: string, change: { text?: string; private?: boolean }, now: string): RecordRow | null {
    return this.db.transaction(() => {
      const row = this.records.get(id);
      if (!row || row.kind !== 'note') return null;
      const text = change.text !== undefined && change.text !== this.records.text(id) ? change.text : null;
      const priv = change.private === undefined ? row.private : change.private ? 1 : 0;
      if (text === null && priv === row.private) return row;
      this.q.updateRecord.run({ id, private: priv, updatedAt: now });
      if (text !== null) this.q.updateText.run(text, id);
      else this.q.bumpChunks.run({ id, rev: row.content_rev + 1, old: row.content_rev });
      const updated = this.records.get(id)!;
      // Приватная или короткая заметка: прежний пересказ больше не относится к записи.
      if (!this.records.aiNeeded(updated)) this.dropAi(id);
      this.records.reindex(id);
      this.records.schedule(id, { delayMs: text !== null ? this.noteDelayMs : 0 });
      return this.records.get(id);
    })();
  }
}
