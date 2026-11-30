import type { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { BackupInfo } from '@workdesk/shared';
import type { BackupManager } from './backup';
import type { StorageService } from '../storage';

/** `/api/storage` и `/api/backups` — API интерфейса (same-origin; токен плагина — 403). */

export const BACKUP_BODY_LIMIT = 1024;

export function registerBackups(app: Hono, deps: { storage: StorageService; backup: BackupManager }): void {
  app.get('/api/storage', async (c) => c.json(await deps.storage.get()));

  app.post(
    '/api/backups',
    bodyLimit({ maxSize: BACKUP_BODY_LIMIT, onError: (c) => c.json({ error: 'body_too_large' }, 413) }),
    async (c) => {
      const result = await deps.backup.createDaily();
      if (result.ok) {
        deps.storage.invalidate();
        const body: BackupInfo = result.info;
        return c.json(body);
      }
      if (result.error === 'backup_running') return c.json({ error: 'backup_running' }, 409);
      if (result.error === 'disk_full') return c.json({ error: 'disk_full', free: result.free, needed: result.needed }, 507);
      return c.json({ error: 'backup_failed', message: result.message }, 500);
    },
  );
}
