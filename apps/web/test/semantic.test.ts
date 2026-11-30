import { describe, expect, it } from 'vitest';
import { SEMANTIC_MAX_MS, SEMANTIC_POLL_MS, SemanticWaiter, semanticReadyAction, type WarmReply } from '../src/semantic';
import { SEMANTIC_READY_TEXT } from '../src/format';

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

type Task = { at: number; fn: () => void };

function clock() {
  let now = 0;
  const tasks: Task[] = [];
  return {
    now: () => now,
    setTimer: (fn: () => void, ms: number) => {
      const task = { at: now + ms, fn };
      tasks.push(task);
      return task;
    },
    clearTimer: (id: unknown) => {
      const index = tasks.indexOf(id as Task);
      if (index >= 0) tasks.splice(index, 1);
    },
    pending: () => tasks.length,
    async advanceNext(ms = 0): Promise<void> {
      const task = tasks.shift();
      if (!task) throw new Error('нет таймера');
      now = Math.max(now, task.at) + ms;
      task.fn();
      await flush();
    },
  };
}

describe('SemanticWaiter', () => {
  it('опрос раз в 1,5 с до loaded, затем ровно один повтор', async () => {
    const c = clock();
    const replies: WarmReply[] = [{ state: 'loading' }, { state: 'loading' }, { state: 'loaded' }];
    const calls: number[] = [];
    let ready = 0;
    const waiter = new SemanticWaiter({
      warm: async () => {
        calls.push(c.now());
        return replies.shift() ?? { state: 'loaded' };
      },
      onReady: () => ready++,
      now: c.now,
      setTimer: c.setTimer,
      clearTimer: c.clearTimer,
    });
    waiter.start();
    await flush();
    expect(calls).toEqual([]);
    await c.advanceNext();
    expect(calls).toEqual([1500]);
    await c.advanceNext();
    expect(calls).toEqual([1500, 3000]);
    await c.advanceNext();
    expect(calls).toEqual([1500, 3000, 4500]);
    expect(ready).toBe(1);
    expect(c.pending()).toBe(0);
    await flush();
    expect(calls).toHaveLength(3);
  });

  it('смена запроса отменяет повтор', async () => {
    const c = clock();
    let calls = 0;
    let ready = 0;
    const waiter = new SemanticWaiter({
      warm: async () => {
        calls++;
        return { state: 'loading' };
      },
      onReady: () => ready++,
      now: c.now,
      setTimer: c.setTimer,
      clearTimer: c.clearTimer,
    });
    waiter.start();
    expect(c.pending()).toBe(1);
    waiter.stop();
    expect(c.pending()).toBe(0);
    await flush();
    expect(calls).toBe(0);
    expect(ready).toBe(0);
  });

  it('unavailable прекращает опрос и сообщает состояние', async () => {
    const c = clock();
    let calls = 0;
    const statuses: string[] = [];
    const waiter = new SemanticWaiter({
      warm: async () => {
        calls++;
        return { state: 'unavailable' };
      },
      onStatus: (s) => statuses.push(s),
      now: c.now,
      setTimer: c.setTimer,
      clearTimer: c.clearTimer,
    });
    waiter.start();
    await c.advanceNext();
    expect(calls).toBe(1);
    expect(statuses).toEqual(['unavailable']);
    expect(c.pending()).toBe(0);
  });

  it('ошибка сети не прекращает опрос', async () => {
    const c = clock();
    let calls = 0;
    const waiter = new SemanticWaiter({
      warm: async () => {
        calls++;
        if (calls === 1) throw new Error('сеть');
        return { state: 'loaded' };
      },
      now: c.now,
      setTimer: c.setTimer,
      clearTimer: c.clearTimer,
    });
    waiter.start();
    expect(c.pending()).toBe(1);
    await c.advanceNext();
    expect(calls).toBe(1);
    expect(c.pending()).toBe(1);
    await c.advanceNext();
    expect(calls).toBe(2);
  });

  it('40 секунд — предел: опрос останавливается, повтор не приходит', async () => {
    const c = clock();
    let calls = 0;
    const waiter = new SemanticWaiter({
      warm: async () => {
        calls++;
        return { state: 'loading' };
      },
      now: c.now,
      setTimer: c.setTimer,
      clearTimer: c.clearTimer,
    });
    waiter.start();
    expect(c.pending()).toBe(1);
    for (let i = 0; i < 40 && c.pending() > 0; i++) await c.advanceNext();
    expect(calls).toBeGreaterThan(1);
    expect(c.now()).toBeLessThanOrEqual(SEMANTIC_MAX_MS);
    expect(c.pending()).toBe(0);
    expect(calls).toBe(Math.floor(SEMANTIC_MAX_MS / SEMANTIC_POLL_MS));
  });

  it('выбрана запись — «готово, обновить» вместо замены списка', () => {
    expect(semanticReadyAction(true)).toEqual({ replace: false, text: SEMANTIC_READY_TEXT });
    expect(semanticReadyAction(false)).toEqual({ replace: true, text: null });
  });
});
