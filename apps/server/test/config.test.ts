import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_PORT } from '@workdesk/shared';
import { loadConfig } from '../src/config';

let tmp: string;
let home: string;
let file: string;

const savedModelsEnv = process.env.WORKDESK_MODELS_DIR;

beforeEach(() => {
  delete process.env.WORKDESK_MODELS_DIR;
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'workdesk-'));
  home = path.join(tmp, 'home');
  file = path.join(home, 'config.json');
});

afterEach(() => {
  if (savedModelsEnv === undefined) delete process.env.WORKDESK_MODELS_DIR;
  else process.env.WORKDESK_MODELS_DIR = savedModelsEnv;
  fs.rmSync(tmp, { recursive: true, force: true });
});

const mode = (p: string) => fs.statSync(p).mode & 0o777;

describe('loadConfig', () => {
  it('первый запуск создаёт файл с токеном и правами 0600', () => {
    const config = loadConfig(home);

    expect(fs.existsSync(file)).toBe(true);
    expect(config.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(mode(file)).toBe(0o600);
    expect(config.port).toBe(DEFAULT_PORT);
    expect(config.dataDir).toBe(path.join(home, 'data'));
    expect(fs.statSync(config.dataDir).isDirectory()).toBe(true);
    expect(config.ai.processing).toEqual({
      baseUrl: 'https://api.deepseek.com',
      apiKey: '',
      model: 'deepseek-flash',
    });
    expect(config.ai.answers).toEqual(config.ai.processing);
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(config);
  });

  it('второй запуск возвращает тот же токен', () => {
    const first = loadConfig(home);
    const second = loadConfig(home);

    expect(second.token).toBe(first.token);
    expect(second).toEqual(first);
  });

  it('дописывает недостающие поля и сохраняет существующие', () => {
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify({ port: 5000, ai: { processing: { apiKey: 'sk-test' } } }),
      { mode: 0o644 },
    );

    const config = loadConfig(home);

    expect(config.port).toBe(5000);
    expect(config.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(config.dataDir).toBe(path.join(home, 'data'));
    expect(config.ai.processing).toEqual({
      baseUrl: 'https://api.deepseek.com',
      apiKey: 'sk-test',
      model: 'deepseek-flash',
    });
    expect(config.ai.answers.model).toBe('deepseek-flash');

    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(saved).toEqual(config);
    expect(mode(file)).toBe(0o600);
    expect(loadConfig(home).token).toBe(config.token);
  });

  it('создаёт dataDir из конфига, если папки нет', () => {
    fs.mkdirSync(home, { recursive: true });
    const dataDir = path.join(tmp, 'elsewhere', 'data');
    fs.writeFileSync(file, JSON.stringify({ dataDir }));

    const config = loadConfig(home);

    expect(config.dataDir).toBe(dataDir);
    expect(fs.statSync(dataDir).isDirectory()).toBe(true);
  });

  it('битый JSON: исключение с путём к файлу, файл не изменён', () => {
    fs.mkdirSync(home, { recursive: true });
    const broken = '{ "port": 4791, ';
    fs.writeFileSync(file, broken);

    expect(() => loadConfig(home)).toThrow(file);
    expect(fs.readFileSync(file, 'utf8')).toBe(broken);
  });

  it('блок embeddings: по умолчанию <home>/models, дописывается в старый config.json; WORKDESK_MODELS_DIR главнее и в файл не пишется', () => {
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ port: 5000, token: 'x'.repeat(43) }));
    const config = loadConfig(home);
    expect(config.embeddings).toEqual({ modelsDir: path.join(home, 'models'), model: 'gemma-q4', idleUnloadSec: 300 });
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).embeddings).toEqual(config.embeddings);

    process.env.WORKDESK_MODELS_DIR = '/models/elsewhere';
    const withEnv = loadConfig(home);
    expect(withEnv.embeddings?.modelsDir).toBe('/models/elsewhere');
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).embeddings.modelsDir).toBe(path.join(home, 'models'));
  });
});
