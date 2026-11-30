import { useState } from 'react';
import type { StorageResponse } from '@workdesk/shared';
import { HttpError, createBackup } from '../api';
import { m } from '../i18n';
import {
  backupBusyText,
  backupEmptyText,
  storageHint,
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
      <h2>{m().settings.dataTitle}</h2>
      {storage ? (
        <>
          <p className="storage-path-line">
            {m().settings.dataDir}<code className="storage-path">{storage.dataDir}</code>
          </p>
          <ul className="storage-facts">
            <li data-storage="database" data-bytes={storage.database.bytes}>
              {m().settings.database} — {formatBytes(storage.database.bytes)}
            </li>
            <li data-storage="thumbs" data-bytes={storage.thumbs.bytes}>
              {m().settings.thumbs} — {formatBytes(storage.thumbs.bytes)}, {storage.thumbs.files} {pluralFiles(storage.thumbs.files)}
            </li>
            <li data-storage="backups" data-bytes={storage.backups.bytes}>
              {storageSnapshotsText(storage.backups.bytes, storage.backups.daily.length + storage.backups.preMigration.length)}
            </li>
            <li data-storage="logs" data-bytes={storage.logs.bytes}>
              {m().settings.logs} — {formatBytes(storage.logs.bytes)}
            </li>
            <li data-storage="total" data-bytes={storage.totalBytes}>
              {m().settings.total} — {formatBytes(storage.totalBytes)}
            </li>
            <li data-storage="disk">
              {m().settings.free} — {formatBytes(storage.disk.freeBytes)} {m().settings.of} {formatBytes(storage.disk.totalBytes)}
            </li>
          </ul>
          <p className="storage-last">
            {storage.backup.lastAt ? m().settings.lastBackup(formatDateTime(storage.backup.lastAt)) : backupEmptyText()}
          </p>
          {storage.backup.lastError ? <p className="storage-error problem">{storage.backup.lastError}</p> : null}
          <div className="storage-actions">
            <button type="button" className="storage-backup" disabled={busy} onClick={snapshot}>
              {busy ? backupBusyText() : m().settings.backupNow}
            </button>
            {message ? <span className="storage-message">{message}</span> : null}
          </div>
          <p className="hint storage-hint">{storageHint()}</p>
        </>
      ) : failed ? null : (
        <p className="hint">{m().common.loading}</p>
      )}
    </section>
  );
}
