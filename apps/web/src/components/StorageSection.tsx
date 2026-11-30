import { useState } from 'react';
import type { StorageResponse } from '@workdesk/shared';
import { HttpError, createBackup } from '../api';
import {
  BACKUP_BUSY_TEXT,
  BACKUP_EMPTY_TEXT,
  STORAGE_HINT,
  backupDoneText,
  backupFailureText,
  formatBytes,
  formatDateTime,
  pluralFiles,
  storageSnapshotsText,
} from '../format';

/** «Данные» в настройках: размеры папки, последний снимок и ручной снимок. Состояние запроса — в `Settings`. */

function freeFromError(err: unknown): number | undefined {
  if (!(err instanceof HttpError) || err.status !== 507) return undefined;
  const payload = err.payload as { free?: unknown } | undefined;
  return typeof payload?.free === 'number' ? payload.free : undefined;
}

export function StorageSection({
  storage,
  failed,
  reload,
}: {
  storage: StorageResponse | null;
  failed: boolean;
  reload(signal?: AbortSignal): void;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const snapshot = () => {
    setBusy(true);
    setMessage(null);
    createBackup()
      .then((info) => setMessage(backupDoneText(info.name)))
      .catch((err: unknown) => {
        setMessage(backupFailureText(err instanceof HttpError ? err.status : 0, freeFromError(err)));
      })
      .finally(() => {
        setBusy(false);
        reload();
      });
  };

  return (
    <section className="settings-section storage-section">
      <h2>Данные</h2>
      {storage ? (
        <>
          <p className="storage-path-line">
            Папка данных: <code className="storage-path">{storage.dataDir}</code>
          </p>
          <ul className="storage-facts">
            <li data-storage="database" data-bytes={storage.database.bytes}>
              База — {formatBytes(storage.database.bytes)}
            </li>
            <li data-storage="thumbs" data-bytes={storage.thumbs.bytes}>
              Миниатюры — {formatBytes(storage.thumbs.bytes)}, {storage.thumbs.files} {pluralFiles(storage.thumbs.files)}
            </li>
            <li data-storage="backups" data-bytes={storage.backups.bytes}>
              {storageSnapshotsText(storage.backups.bytes, storage.backups.daily.length + storage.backups.preMigration.length)}
            </li>
            <li data-storage="logs" data-bytes={storage.logs.bytes}>
              Логи — {formatBytes(storage.logs.bytes)}
            </li>
            <li data-storage="total" data-bytes={storage.totalBytes}>
              Всего — {formatBytes(storage.totalBytes)}
            </li>
            <li data-storage="disk">
              Свободно на диске — {formatBytes(storage.disk.freeBytes)} из {formatBytes(storage.disk.totalBytes)}
            </li>
          </ul>
          <p className="storage-last">
            {storage.backup.lastAt ? `Последний снимок: ${formatDateTime(storage.backup.lastAt)}` : BACKUP_EMPTY_TEXT}
          </p>
          {storage.backup.lastError ? <p className="storage-error problem">{storage.backup.lastError}</p> : null}
          <div className="storage-actions">
            <button type="button" className="storage-backup" disabled={busy} onClick={snapshot}>
              {busy ? BACKUP_BUSY_TEXT : 'Сделать снимок сейчас'}
            </button>
            {message ? <span className="storage-message">{message}</span> : null}
          </div>
          <p className="hint storage-hint">{STORAGE_HINT}</p>
        </>
      ) : failed ? null : (
        <p className="hint">Загружаю…</p>
      )}
    </section>
  );
}
