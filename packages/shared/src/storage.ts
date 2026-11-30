/** Снимок базы: имя файла, время создания и размер. */
export type BackupInfo = { name: string; createdAt: string; bytes: number };

/** `GET /api/storage`: размеры папки данных, записи и состояние снимков. */
export type StorageResponse = {
  dataDir: string;
  /** workdesk.db + -wal + -shm. */
  database: { bytes: number };
  thumbs: { bytes: number; files: number };
  backups: { bytes: number; daily: BackupInfo[]; preMigration: BackupInfo[] };
  logs: { bytes: number };
  /** Всё в dataDir. */
  totalBytes: number;
  disk: { freeBytes: number; totalBytes: number };
  records: { bookmarks: number; notes: number };
  backup: { lastAt: string | null; running: boolean; lastError: string | null };
};
