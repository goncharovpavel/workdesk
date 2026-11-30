import fs from 'node:fs';
import path from 'node:path';
import { redactKey } from './ai/redact';

/**
 * Лог сервера: строка `<ISO время> <уровень> <сообщение>` в консоль и в
 * `<dataDir>/logs/workdesk.log`. Файл ротируется: больше лимита — `workdesk.log.1`
 * (старый `.1` удаляется). Токен, ключи AI и похожие на ключ строки вырезаются на входе,
 * поэтому ошибка транспорта не может утащить ключ в файл.
 */

export const LOG_MAX_BYTES = 5 * 1024 * 1024;
export const LOG_FILE = 'workdesk.log';

export type LogLevel = 'info' | 'warn' | 'error';

export type Logger = {
  info(message: string): void;
  warn(message: string): void;
  error(message: string, err?: unknown): void;
  addSecret(secret: string | null | undefined): void;
  readonly file: string | null;
};

export type LoggerOptions = {
  /** Папка данных; без неё (тесты) файл не пишется. */
  dataDir?: string | null;
  maxBytes?: number;
  /** Токен, ключи AI: вырезаются из любого сообщения. */
  secrets?: (string | null | undefined)[];
  /** Печатать в консоль (по умолчанию да). */
  echo?: boolean;
  now?: () => Date;
};

function errorText(err: unknown): string {
  if (err instanceof Error) return err.stack ?? err.message;
  if (typeof err === 'string') return err;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}

export function createLogger(options: LoggerOptions = {}): Logger {
  const maxBytes = options.maxBytes ?? LOG_MAX_BYTES;
  const now = options.now ?? (() => new Date());
  // Под launchd stderr — файл без ротации; WORKDESK_LOG_CONSOLE=0 выключает консоль.
  const echo = options.echo ?? process.env.WORKDESK_LOG_CONSOLE !== '0';
  const file = options.dataDir ? path.join(options.dataDir, 'logs', LOG_FILE) : null;
  const secrets = (options.secrets ?? []).filter((s): s is string => typeof s === 'string' && s.length > 0);

  if (file) fs.mkdirSync(path.dirname(file), { recursive: true });

  const sanitize = (text: string): string => {
    let out = text;
    for (const secret of secrets) out = redactKey(out, secret);
    // Общий шаблон ключей — на случай, если ключ пришёл не из конфига.
    return redactKey(out, '');
  };

  const rotate = (lineBytes: number): void => {
    if (!file) return;
    let size = 0;
    try {
      size = fs.statSync(file).size;
    } catch {
      return;
    }
    if (size === 0 || size + lineBytes <= maxBytes) return;
    const old = `${file}.1`;
    try {
      fs.rmSync(old, { force: true });
      fs.renameSync(file, old);
    } catch {
      /* не смогли ротировать — допишем в текущий */
    }
  };

  const write = (level: LogLevel, message: string, err?: unknown): void => {
    const text = sanitize(err === undefined ? message : `${message} ${errorText(err)}`);
    const line = `${now().toISOString()} ${level} ${text}\n`;
    if (echo) {
      if (level === 'error') console.error(line.trimEnd());
      else if (level === 'warn') console.warn(line.trimEnd());
      else console.log(line.trimEnd());
    }
    if (!file) return;
    try {
      rotate(Buffer.byteLength(line));
      fs.appendFileSync(file, line);
    } catch {
      // В файл записать не удалось — ошибка не должна потеряться даже без консоли.
      if (!echo) console.error(line.trimEnd());
    }
  };

  return {
    info: (message) => write('info', message),
    warn: (message) => write('warn', message),
    error: (message, err) => write('error', message, err),
    addSecret: (secret) => {
      if (typeof secret === 'string' && secret.length > 0) secrets.push(secret);
    },
    file,
  };
}

/** Логгер по умолчанию: только консоль, файла нет (тесты). Ошибки до настройки логгера видны в stderr. */
let current: Logger = createLogger({ echo: true });

export function setLogger(logger: Logger): void {
  current = logger;
}

export function getLogger(): Logger {
  return current;
}

export const logInfo = (message: string): void => current.info(message);
export const logWarn = (message: string): void => current.warn(message);
export const logError = (message: string, err?: unknown): void => current.error(message, err);

/** Необработанные исключения: пишем в лог и выходим с кодом 1, чтобы launchd перезапустил. */
export function installCrashHandlers(onExit: (code: number) => void = (code) => process.exit(code)): void {
  process.on('uncaughtException', (err) => {
    logError('Необработанное исключение', err);
    onExit(1);
  });
  process.on('unhandledRejection', (reason) => {
    logError('Необработанный отказ промиса', reason);
    onExit(1);
  });
}
