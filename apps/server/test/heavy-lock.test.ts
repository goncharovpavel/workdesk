import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { acquireHeavyLock } from '@workdesk/shared/heavy-lock';

let tmp: string;
let dir: string;
const quiet = { pollMs: 20, log: () => undefined };

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'workdesk-lock-'));
  dir = path.join(tmp, 'heavy.lock');
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('замок на тяжёлые шаги', () => {
  it('берётся mkdir-ом с PID внутри и отпускается', async () => {
    const lock = await acquireHeavyLock({ ...quiet, dir });
    expect(fs.readFileSync(path.join(dir, 'pid'), 'utf8')).toBe(String(process.pid));
    lock.release();
    expect(fs.existsSync(dir)).toBe(false);
  });

  it('второй ждёт первого и берёт замок после освобождения', async () => {
    const first = await acquireHeavyLock({ ...quiet, dir });
    let secondTook = false;
    const second = acquireHeavyLock({ ...quiet, dir }).then((lock) => {
      secondTook = true;
      return lock;
    });
    await new Promise((r) => setTimeout(r, 100));
    expect(secondTook).toBe(false);
    first.release();
    const lock = await second;
    expect(lock.waitedMs).toBeGreaterThanOrEqual(80);
    lock.release();
  });

  it('замок с мёртвым PID считается брошенным', async () => {
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'pid'), '2147480000');
    const lock = await acquireHeavyLock({ ...quiet, dir });
    expect(fs.readFileSync(path.join(dir, 'pid'), 'utf8')).toBe(String(process.pid));
    lock.release();
  });

  it('замок с живым PID чужого процесса держится; по таймауту ошибка', async () => {
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'pid'), String(process.ppid));
    await expect(acquireHeavyLock({ ...quiet, dir, maxWaitMs: 100 })).rejects.toThrow(/lock held/);
    expect(fs.existsSync(dir)).toBe(true);
  });
});
