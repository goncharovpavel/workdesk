import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import Database from 'better-sqlite3';
import { defaultHome, loadConfig } from '../src/config';
import { MIGRATIONS_DIR, listMigrations } from '../src/db/migrate';
import { JobQueue } from '../src/jobs/queue';
import { NOTE_AI_MIN_CHARS } from '../src/records/repo';

/**
 * Ключевые слова для уже обработанных записей: ставит задачи `ai` тем, у кого есть свежий результат AI,
 * но `record_ai.keywords IS NULL`. База открывается без миграций; сервер должен быть уже обновлён.
 * Запуск: pnpm ai:keywords [-- --dry-run].
 */

export const STALE_SCHEMA = 'The database schema is old: restart the server first (pnpm autostart:restart), it will update the database.';
export const AI_OFF = 'AI is not configured: there is nothing to ask for keywords.';

export type KeywordsCliOptions = {
  home?: string;
  dryRun?: boolean;
  out?: (line: string) => void;
  err?: (line: string) => void;
};

function schemaVersion(db: Database.Database): number {
  const hasTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").pluck().get();
  if (hasTable === undefined) return 0;
  return (db.prepare('SELECT max(version) FROM schema_migrations').pluck().get() as number | null) ?? 0;
}

type Candidate = { id: string; contentRev: number };
type Selection = { rows: Candidate[]; skipped: number; pending: number };

/** Кандидаты и счётчики на момент вызова; только чтение. */
function selectCandidates(db: Database.Database): Selection {
  // Приватные и короткие заметки: свежий результат AI есть, ключевых слов нет, но спрашивать нельзя.
  const skipped = db
    .prepare(
      `SELECT count(*) FROM records r JOIN record_ai a ON a.record_id = r.id
       LEFT JOIN record_texts t ON t.record_id = r.id AND r.kind = 'note'
       WHERE a.content_rev = r.content_rev AND a.keywords IS NULL
         AND (r.private = 1 OR (r.kind = 'note' AND length(COALESCE(t.text, '')) < ?))`,
    )
    .pluck()
    .get(NOTE_AI_MIN_CHARS) as number;

  const pending = db
    .prepare(
      `SELECT count(*) FROM records r
       JOIN record_ai a ON a.record_id = r.id
       JOIN jobs j ON j.record_id = r.id AND j.kind = 'ai'
       WHERE a.keywords IS NULL AND j.status IN ('pending', 'running')`,
    )
    .pluck()
    .get() as number;

  const rows = db
    .prepare(
      `SELECT r.id, r.content_rev AS contentRev FROM records r
       JOIN record_ai a ON a.record_id = r.id
       LEFT JOIN record_texts t ON t.record_id = r.id AND r.kind = 'note'
       LEFT JOIN jobs j ON j.record_id = r.id AND j.kind = 'ai'
       WHERE a.content_rev = r.content_rev AND a.keywords IS NULL
         AND r.private = 0
         AND (r.kind <> 'note' OR length(COALESCE(t.text, '')) >= ?)
         AND (j.status IS NULL OR j.status NOT IN ('pending', 'running'))
       ORDER BY r.seq`,
    )
    .all(NOTE_AI_MIN_CHARS) as Candidate[];

  return { rows, skipped, pending };
}

export function runKeywordsCli(options: KeywordsCliOptions = {}): number {
  const out = options.out ?? ((line: string) => console.log(line));
  const err = options.err ?? ((line: string) => console.error(line));
  const dryRun = options.dryRun ?? process.argv.slice(2).includes('--dry-run');
  const config = loadConfig(options.home ?? defaultHome(), { create: false });
  const file = path.join(config.dataDir, 'workdesk.db');
  if (!fs.existsSync(file)) {
    err(STALE_SCHEMA);
    return 2;
  }

  const db = new Database(file, { fileMustExist: true });
  try {
    db.pragma('busy_timeout = 5000');
    db.pragma('foreign_keys = ON');

    const latest = listMigrations(MIGRATIONS_DIR).at(-1)?.version ?? 0;
    if (schemaVersion(db) !== latest) {
      err(STALE_SCHEMA);
      return 2;
    }

    const ai = config.ai.processing;
    if (ai.apiKey.trim() === '' || ai.baseUrl.trim() === '') {
      err(AI_OFF);
      return 2;
    }

    // --dry-run только читает. Обычный режим: BEGIN IMMEDIATE, внутри — выборка и постановка задач,
    // чтобы не перезаписать задачу, которую сервер поставил для новой версии текста, и не взять запись дважды.
    let result: Selection;
    if (dryRun) {
      result = selectCandidates(db);
    } else {
      const jobs = new JobQueue(db);
      result = db
        .transaction(() => {
          const selection = selectCandidates(db);
          for (const row of selection.rows) jobs.enqueue(row.id, 'ai', { contentRev: row.contentRev });
          return selection;
        })
        .immediate();
    }

    const queued = dryRun ? 0 : result.rows.length;
    const tail = dryRun ? 'Jobs queued: 0 (dry run)' : `Jobs queued: ${queued}. The running Workdesk server will process them one by one.`;
    out(`Items without keywords: ${result.rows.length} (private items and short notes skipped: ${result.skipped}). Already queued: ${result.pending}. ${tail}`);
    return 0;
  } finally {
    db.close();
  }
}

const entry = process.argv[1];
if (entry !== undefined && pathToFileURL(path.resolve(entry)).href === import.meta.url) {
  process.exitCode = runKeywordsCli();
}
