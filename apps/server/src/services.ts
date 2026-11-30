import type Database from 'better-sqlite3';
import { AiGateway } from './ai/gateway';
import { AiProcessor } from './ai/process';
import type { StreamTransport, Transport } from './ai/types';
import { AskService } from './ask/service';
import { BackupManager, type BackupOptions } from './backup/backup';
import type { Config } from './config';
import { EmbedIndexer } from './embed/index';
import { createEmbedService, type EmbedService } from './embed/service';
import { ensureVecTable } from './embed/vec';
import { JobQueue, type Clock } from './jobs/queue';
import { ExtensionTracker } from './extension-version';
import { Runner } from './jobs/runner';
import { NotesRepo } from './notes/repo';
import { RecordsRepo } from './records/repo';
import { RulesRepo } from './rules/repo';
import { StorageService } from './storage';
import { bindLanguage } from './settings/language';

/**
 * Всё, что живёт в процессе сервера: репозитории, очередь, AI, эмбеддинги и два цикла (embed, ai).
 * Тесты подменяют транспорт AI, эмбеддер, часы и задержки.
 */

export type ServicesOptions = {
  /** Подменный транспорт AI (тесты). */
  transport?: Transport;
  /** Подменный потоковый транспорт «Спросить AI» (тесты). */
  streamTransport?: StreamTransport;
  /** Свой сервис эмбеддингов; null — эмбеддингов нет. По умолчанию — из config.embeddings. */
  embed?: EmbedService | null;
  now?: Clock;
  noteDelayMs?: number;
  retryDelaysMs?: number[];
  pollMs?: number;
  aiTimeoutMs?: number;
  /** Путь к config.json — для подсказки в настройках. */
  configFile?: string | null;
  /** Часы и подмены снимков (тесты). */
  backupOptions?: Omit<BackupOptions, 'db' | 'dataDir' | 'onSaved'>;
  /** Кэш размеров (тесты). */
  storageTtlMs?: number;
};

export type Services = {
  db: Database.Database;
  config: Config;
  repo: RecordsRepo;
  notes: NotesRepo;
  rules: RulesRepo;
  jobs: JobQueue;
  /** Обработка записей — `ai.processing`. */
  gateway: AiGateway;
  /** Ответы «Спросить AI» — отдельный шлюз с `ai.answers`. */
  answers: AiGateway;
  ask: AskService;
  embed: EmbedService | null;
  embedRunner: Runner;
  aiRunner: Runner;
  backup: BackupManager;
  storage: StorageService;
  configFile: string | null;
  /** Последняя версия плагина — для настроек. */
  extension: ExtensionTracker;
  /** Запустить оба цикла. */
  start(): void;
  /** Остановить циклы и выгрузить модель. */
  stop(): Promise<void>;
  /** Выполнить все готовые задачи обоих видов (тесты). */
  drain(): Promise<number>;
};

/**
 * Записи без задач (сохранённые до этапа 4) получают задачи: `embed` — все, `ai` — по правилам.
 * Закладки без типа — тип по правилам доменов. Возвращает, сколько записей поставлено.
 */
export function backfill(repo: RecordsRepo): number {
  const db = repo.db;
  return db.transaction(() => {
    const untyped = db.prepare("SELECT id FROM records WHERE kind = 'bookmark' AND type IS NULL").pluck().all() as string[];
    for (const id of untyped) repo.rules.applyToRecord(id);
    const missing = db.prepare('SELECT id FROM records r WHERE NOT EXISTS (SELECT 1 FROM jobs j WHERE j.record_id = r.id) ORDER BY seq DESC').pluck().all() as string[];
    for (const id of missing) repo.schedule(id);
    return missing.length;
  })();
}

export function createServices(db: Database.Database, config: Config, o: ServicesOptions = {}): Services {
  bindLanguage(db);
  const jobs = new JobQueue(db, { now: o.now, retryDelaysMs: o.retryDelaysMs });
  let repo: RecordsRepo;
  const rules = new RulesRepo(db, { schedule: (id) => repo.schedule(id, { embed: false }) });
  repo = new RecordsRepo(db, { jobs, rules });
  const notes = new NotesRepo(db, repo, { noteDelayMs: o.noteDelayMs });
  const gateway = new AiGateway(db, () => config.ai.processing, o.transport, o.streamTransport);
  // Ответы идут через отдельный экземпляр: адрес, ключ и модель — из `ai.answers`.
  const answers = new AiGateway(db, () => config.ai.answers, o.transport, o.streamTransport);
  const embed = o.embed !== undefined ? o.embed : config.embeddings ? createEmbedService(config.embeddings) : null;
  const ask = new AskService({ repo, embed, gateway: answers });

  if (embed) ensureVecTable(db, jobs, embed.model, embed.dim);
  jobs.resetRunning();
  backfill(repo);

  const indexer = embed ? new EmbedIndexer(db, repo, jobs, embed) : null;
  const processor = new AiProcessor(db, repo, jobs, gateway, { timeoutMs: o.aiTimeoutMs });
  const backup = new BackupManager({
    db,
    dataDir: config.dataDir,
    ...o.backupOptions,
    now: o.backupOptions?.now ?? o.now,
  });
  const storage = new StorageService({
    db,
    dataDir: config.dataDir,
    backup,
    now: o.backupOptions?.now ?? o.now,
    ttlMs: o.storageTtlMs,
  });
  backup.onSaved = () => storage.invalidate();

  const embedRunner = new Runner({
    kind: 'embed',
    queue: jobs,
    pollMs: o.pollMs,
    canRun: () => embed !== null && embed.available(),
    handle: (job) => indexer!.run(job),
  });
  const aiRunner = new Runner({
    kind: 'ai',
    queue: jobs,
    pollMs: o.pollMs,
    // Без ключа задачи `ai` не запускаются и не тратят попытки.
    canRun: () => gateway.configured(),
    handle: (job) => processor.run(job),
  });

  return {
    db,
    config,
    repo,
    notes,
    rules,
    jobs,
    gateway,
    answers,
    ask,
    embed,
    embedRunner,
    aiRunner,
    backup,
    storage,
    configFile: o.configFile ?? null,
    extension: new ExtensionTracker(o.now),
    start() {
      embedRunner.start();
      aiRunner.start();
      backup.start();
    },
    async stop() {
      backup.stop();
      await Promise.all([embedRunner.stop(), aiRunner.stop()]);
      await embed?.close();
    },
    async drain() {
      let total = 0;
      for (;;) {
        const n = (await aiRunner.drain()) + (await embedRunner.drain());
        total += n;
        if (n === 0) return total;
      }
    },
  };
}
