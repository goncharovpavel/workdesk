import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_PORT } from '@workdesk/shared';
import type { EmbeddingModelKey } from './embed/models';

type AiEndpoint = { baseUrl: string; apiKey: string; model: string };

/** Эмбеддинги: папка моделей (`WORKDESK_MODELS_DIR` главнее), модель, выгрузка после простоя. */
export type EmbeddingsConfig = { modelsDir: string; model: EmbeddingModelKey; idleUnloadSec: number };

export type Config = {
  port: number;
  dataDir: string;
  token: string;
  ai: { processing: AiEndpoint; answers: AiEndpoint };
  /** loadConfig заполняет всегда; без блока (тесты) эмбеддинги недоступны. */
  embeddings?: EmbeddingsConfig;
};

const CONFIG_FILE_MODE = 0o600;

function defaultAiEndpoint(): AiEndpoint {
  return { baseUrl: 'https://api.deepseek.com', apiKey: '', model: 'deepseek-flash' };
}

export function defaultHome(): string {
  return process.env.WORKDESK_HOME || path.join(os.homedir(), 'Workdesk');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Дописывает в `target` недостающие поля из `defaults`; существующие не трогает. Возвращает true, если что-то дописано. */
function fillMissing(target: Record<string, unknown>, defaults: Record<string, unknown>): boolean {
  let changed = false;
  for (const [key, def] of Object.entries(defaults)) {
    const current = target[key];
    if (current === undefined || current === null) {
      target[key] = def;
      changed = true;
    } else if (isRecord(def) && isRecord(current)) {
      if (fillMissing(current, def)) changed = true;
    }
  }
  return changed;
}

export function writeConfigFile(file: string, config: unknown): void {
  // Уникальное имя рядом с конфигом; `wx` не даёт затереть чужой файл.
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  let fd: number | null = null;
  try {
    fd = fs.openSync(tmp, 'wx', CONFIG_FILE_MODE);
    fs.writeFileSync(fd, JSON.stringify(config, null, 2) + '\n');
    fs.closeSync(fd);
    fd = null;
    fs.chmodSync(tmp, CONFIG_FILE_MODE);
    fs.renameSync(tmp, file);
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        /* уже закрыт */
      }
    }
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

/** `create: false` — не создавать конфиг и не дописывать поля (dry-run автозапуска). */
export type LoadConfigOptions = { create?: boolean };

export function loadConfig(home: string = defaultHome(), options: LoadConfigOptions = {}): Config {
  const create = options.create ?? true;
  const file = path.join(home, 'config.json');

  const defaults = (): Config => ({
    port: DEFAULT_PORT,
    dataDir: path.join(home, 'data'),
    token: crypto.randomBytes(32).toString('base64url'),
    ai: { processing: defaultAiEndpoint(), answers: defaultAiEndpoint() },
    embeddings: { modelsDir: path.join(home, 'models'), model: 'gemma-q4', idleUnloadSec: 300 },
  });

  let config: Config;

  if (!fs.existsSync(file)) {
    if (create) fs.mkdirSync(home, { recursive: true });
    config = defaults();
    if (create) writeConfigFile(file, config);
  } else {
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (err) {
      throw new Error(`Could not read config ${file}: ${(err as Error).message}`);
    }
    if (!isRecord(raw)) {
      throw new Error(`Could not read config ${file}: expected a JSON object`);
    }
    // Пустой токен считаем отсутствующим.
    if (raw.token === '') delete raw.token;
    const changed = fillMissing(raw, defaults());
    if (changed && create) writeConfigFile(file, raw);
    config = raw as Config;
  }

  if (create) fs.mkdirSync(config.dataDir, { recursive: true });
  // Переменная окружения главнее конфига и в файл не пишется.
  const envModels = process.env.WORKDESK_MODELS_DIR;
  if (envModels && config.embeddings) config.embeddings = { ...config.embeddings, modelsDir: envModels };
  return config;
}
