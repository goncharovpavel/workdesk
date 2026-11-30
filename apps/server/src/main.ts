import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultHome, loadConfig } from './config';
import { openDb } from './db';
import { createLogger, installCrashHandlers, logError, logInfo, setLogger } from './log';
import { startServer } from './server';
import { createServices } from './services';

async function main(): Promise<void> {
  const home = defaultHome();
  const config = loadConfig(home);
  setLogger(
    createLogger({
      dataDir: config.dataDir,
      // Токен и ключи AI не должны попасть в файл даже в тексте ошибки.
      secrets: [config.token, config.ai.processing.apiKey, config.ai.answers.apiKey],
    }),
  );
  installCrashHandlers();

  const db = openDb(path.join(config.dataDir, 'workdesk.db'), { log: (message) => logInfo(message) });
  const webDistDir = fileURLToPath(new URL('../../web/dist/', import.meta.url));
  // Для e2e: задержку обработки заметки после правки можно сократить.
  const noteDelayEnv = Number.parseInt(process.env.WORKDESK_NOTE_DELAY_MS ?? '', 10);
  const services = createServices(db, config, {
    configFile: path.join(home, 'config.json'),
    noteDelayMs: Number.isFinite(noteDelayEnv) && noteDelayEnv >= 0 ? noteDelayEnv : undefined,
  });

  let server;
  try {
    server = await startServer({ config, db, webDistDir, services });
  } catch (err) {
    await services.stop();
    db.close();
    throw err;
  }
  services.start();
  const embedStatus = services.embed?.status();
  logInfo(`AI: ${services.gateway.configured() ? `configured (${services.gateway.model()})` : 'not configured (no ai.processing.apiKey)'}`);
  logInfo(`Embeddings: ${services.embed?.model ?? 'none'}${embedStatus?.reason ? ` — unavailable: ${embedStatus.reason}` : ''}`);
  logInfo(`Workdesk: http://localhost:${server.port}`);
  // Сам токен не печатается: он в config.json (права 600).
  logInfo(`Extension token: "token" field in ${path.join(home, 'config.json')}`);
  if (process.arch !== 'arm64') {
    logInfo(`Warning: Node is ${process.arch}. Embeddings will not run on x64; Node for arm64 is needed.`);
  }

  let stopping = false;
  const stop = async (): Promise<void> => {
    if (stopping) return;
    stopping = true;
    try {
      await server.close();
      await services.stop();
    } finally {
      db.close();
    }
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main().catch((err) => {
  logError('Server failed to start', err);
  process.exit(1);
});
