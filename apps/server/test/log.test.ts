import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLogger } from '../src/log';

let tmp: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'workdesk-log-test-'));
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('логгер', () => {
  it('пишет строки `<ISO> <уровень> <сообщение>` и ротирует на лимите', () => {
    const logger = createLogger({ dataDir: tmp, maxBytes: 120, echo: false, now: () => new Date('2026-11-22T10:00:00.000Z') });
    for (let i = 0; i < 6; i++) logger.info(`строка ${i} ${'x'.repeat(10)}`);
    const file = path.join(tmp, 'logs/workdesk.log');
    const rotated = `${file}.1`;
    expect(fs.existsSync(file)).toBe(true);
    expect(fs.existsSync(rotated)).toBe(true);
    expect(fs.statSync(file).size).toBeLessThanOrEqual(120);
    const text = fs.readFileSync(file, 'utf8');
    expect(text).toMatch(/^2026-11-22T10:00:00\.000Z info /);
    // Старый .1 заменяется, а не копится.
    const old = fs.readFileSync(rotated, 'utf8');
    expect(old).not.toContain('строка 5');
  });

  it('токен, ключ AI и sk-строка не попадают в файл', () => {
    const token = 'tok-abcdefghijklmnop';
    const key = 'key-0123456789abcdef';
    const logger = createLogger({ dataDir: tmp, echo: false, secrets: [token, key] });
    logger.error(`ошибка с ${token} и ${key}`, new Error('sk-abcdefgh12345678 не должен утечь'));
    const text = fs.readFileSync(path.join(tmp, 'logs/workdesk.log'), 'utf8');
    expect(text).not.toContain(token);
    expect(text).not.toContain(key);
    expect(text).not.toContain('sk-abcdefgh12345678');
    expect(text).toContain('***');
  });

  it('без dataDir файл не пишется (тесты по умолчанию)', () => {
    const logger = createLogger({ echo: false });
    logger.info('только консоль');
    expect(logger.file).toBeNull();
    expect(fs.readdirSync(tmp)).toEqual([]);
  });

  it('echo: false — ни info, ни warn, ни error не идут в консоль', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const logger = createLogger({ dataDir: tmp, echo: false });
      logger.info('раз');
      logger.warn('два');
      logger.error('три');
      expect(log).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
      expect(fs.readFileSync(path.join(tmp, 'logs/workdesk.log'), 'utf8')).toContain('три');
    } finally {
      log.mockRestore();
      warn.mockRestore();
      error.mockRestore();
    }
  });

  it('WORKDESK_LOG_CONSOLE=0 выключает консоль по умолчанию', () => {
    const previous = process.env.WORKDESK_LOG_CONSOLE;
    process.env.WORKDESK_LOG_CONSOLE = '0';
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const logger = createLogger({ dataDir: tmp });
      logger.info('в файл');
      logger.error('тоже в файл');
      expect(log).not.toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
      expect(fs.readFileSync(path.join(tmp, 'logs/workdesk.log'), 'utf8')).toContain('тоже в файл');
    } finally {
      log.mockRestore();
      error.mockRestore();
      if (previous === undefined) delete process.env.WORKDESK_LOG_CONSOLE;
      else process.env.WORKDESK_LOG_CONSOLE = previous;
    }
  });

  it('если файл записать не удалось, при выключенной консоли ошибка идёт в stderr', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const logger = createLogger({ dataDir: tmp, echo: false });
    const dir = path.join(tmp, 'logs');
    fs.chmodSync(dir, 0o500);
    try {
      logger.info('не потеряться');
      expect(error).toHaveBeenCalled();
    } finally {
      fs.chmodSync(dir, 0o700);
      error.mockRestore();
    }
  });
});
