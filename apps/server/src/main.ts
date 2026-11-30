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
  logInfo(`AI: ${services.gateway.configured() ? `настроен (${services.gateway.model()})` : 'не настроен (нет ключа ai.processing.apiKey)'}`);
  logInfo(`Эмбеддинги: ${services.embed?.model ?? 'нет'}${embedStatus?.reason ? ` — недоступны: ${embedStatus.reason}` : ''}`);
  logInfo(`Workdesk: http://localhost:${server.port}`);
  // Сам токен не печатается: он в config.json (права 600).
  logInfo(`Токен для плагина: поле "token" в ${path.join(home, 'config.json')}`);
  if (process.arch !== 'arm64') {
    logInfo(`Внимание: Node под ${process.arch}. Эмбеддинги (этап 4) под x64 не запустятся; нужен Node для arm64.`);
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
  logError('Сервер не запустился', err);
  process.exit(1);
});
