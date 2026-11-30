import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { serveStatic } from '@hono/node-server/serve-static';
import type Database from 'better-sqlite3';
import { Hono } from 'hono';
import type { HealthResponse } from '@workdesk/shared';
import { registerAsk } from './ask/routes';
import { registerBackups } from './backup/routes';
import { registerIntake } from './capture/intake';
import { registerMeta } from './capture/meta';
import { registerReplace } from './capture/replace';
import { registerSelection } from './capture/selection';
import type { Config } from './config';
import { registerNotes } from './notes/routes';
import { registerProcessing } from './processing/routes';
import { registerRecords } from './records/routes';
import { registerRules } from './rules/routes';
import { registerSearch } from './search/routes';
import { accessControl } from './security';
import { trackExtension } from './extension-version';
import { logError } from './log';
import { createServices, type Services } from './services';
import { registerThumbs } from './thumbs';
import { bindLanguage } from './settings/language';
import { captureLanguage, registerAiSettings, registerLanguage } from './settings/routes';
import { t } from './i18n';

const VERSION: string = JSON.parse(
  fs.readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'),
).version;

export type AppDeps = {
  config: Config;
  db: Database.Database;
  webDistDir: string;
  /** Репозитории, очередь, AI и эмбеддинги; по умолчанию — без запущенных циклов и без эмбеддингов, если в конфиге нет блока. */
  services?: Services;
};

export function createApp({ config, db, webDistDir, services }: AppDeps): Hono {
  const s = services ?? createServices(db, config);
  bindLanguage(db);
  const app = new Hono();
  const schemaVersionQuery = db.prepare('SELECT max(version) FROM schema_migrations').pluck();

  app.use('*', accessControl({ port: config.port, token: config.token }));
  app.use('*', trackExtension(s.extension));
  app.use('*', captureLanguage());

  app.get('/api/health', (c) => {
    const schemaVersion = (schemaVersionQuery.get() as number | null) ?? 0;
    const body: HealthResponse = { ok: true, version: VERSION, schemaVersion };
    return c.json(body);
  });

  const { repo, notes } = s;
  const aiConfigured = () => s.gateway.configured();
  registerIntake(app, { repo, dataDir: config.dataDir });
  registerReplace(app, { repo, dataDir: config.dataDir });
  registerMeta(app, { repo });
  registerSelection(app, { repo, notes });
  registerNotes(app, { notes });
  registerRecords(app, { repo, dataDir: config.dataDir, embed: s.embed, aiConfigured });
  registerSearch(app, { repo, embed: s.embed, aiConfigured });
  registerAsk(app, s.ask);
  registerProcessing(app, s);
  registerRules(app, s);
  registerBackups(app, { storage: s.storage, backup: s.backup });
  registerThumbs(app, { dataDir: config.dataDir });
  registerLanguage(app);
  registerAiSettings(app, s);

  app.all('/api/*', (c) => c.json({ error: 'not_found' }, 404));
  app.onError((err, c) => {
    logError(`[workdesk] ${c.req.method} ${c.req.path}: ${err.message}`);
    return c.json({ error: 'internal' }, 500);
  });

  // Статика интерфейса; для путей без файла — index.html (SPA).
  const root = webDistDir;
  app.get(
    '*',
    serveStatic({ root }),
    serveStatic({ root, path: 'index.html' }),
    (c) => c.text(t().webNotBuilt, 503),
  );

  return app;
}
