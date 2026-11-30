import { describe, expect, it } from 'vitest';
import { Autosave, type AutosaveStatus, type Timers } from '../src/autosave';

/** Ручные таймеры: тест сам двигает время. */
function fakeTimers() {
  let now = 0;
  let seq = 0;
  const pending = new Map<number, { at: number; fn: () => void }>();
  const timers: Timers = {
    set: (fn, ms) => {
      pending.set(++seq, { at: now + ms, fn });
      return seq;
    },
    clear: (h) => void pending.delete(h as number),
  };
  const advance = async (ms: number) => {
    const until = now + ms;
    for (;;) {
      const next = [...pending.entries()].filter(([, t]) => t.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      pending.delete(next[0]);
      now = next[1].at;
      next[1].fn();
      await flushMicrotasks();
    }
    now = until;
    await flushMicrotasks();
  };
  return { timers, advance, count: () => pending.size };
}

const flushMicrotasks = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

function deferred() {
  let resolve!: () => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('Autosave', () => {
  it('задержка: сохраняет через 800 мс после последней правки, один раз', async () => {
    const t = fakeTimers();
    const saved: string[] = [];
    const statuses: AutosaveStatus[] = [];
    const a = new Autosave({ save: async (x) => void saved.push(x), timers: t.timers, onStatus: (s) => statuses.push(s) });
    a.change('п');
    await t.advance(500);
    a.change('пр');
    await t.advance(500);
    a.change('при');
    await t.advance(799);
    expect(saved).toEqual([]);
    await t.advance(1);
    expect(saved).toEqual(['при']);
    expect(statuses).toEqual(['pending', 'saving', 'saved']);
    expect(a.unsaved()).toBeNull();
  });

  it('сохранения не обгоняют друг друга: следующее — после ответа на предыдущее, с последним текстом', async () => {
    const t = fakeTimers();
    const calls: { text: string; done: ReturnType<typeof deferred> }[] = [];
    let inFlight = 0;
    let maxInFlight = 0;
    const a = new Autosave({
      timers: t.timers,
      save: async (text) => {
        const done = deferred();
        calls.push({ text, done });
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        try {
          await done.promise;
        } finally {
          inFlight -= 1;
        }
      },
    });
    a.change('один');
    await t.advance(800);
    expect(calls.map((c) => c.text)).toEqual(['один']);
    a.change('два');
    await t.advance(800);
    a.change('три');
    await t.advance(800);
    // Первое ещё не ответило: новых запросов нет.
    expect(calls.map((c) => c.text)).toEqual(['один']);
    calls[0]!.done.resolve();
    await flushMicrotasks();
    expect(calls.map((c) => c.text)).toEqual(['один', 'три']);
    calls[1]!.done.resolve();
    await flushMicrotasks();
    expect(maxInFlight).toBe(1);
    expect(a.current).toBe('saved');
    expect(a.unsaved()).toBeNull();
  });

  it('ошибка → «не сохранено», повтор через 3 с', async () => {
    const t = fakeTimers();
    let fail = true;
    const saved: string[] = [];
    const a = new Autosave({
      timers: t.timers,
      save: async (x) => {
        if (fail) throw new Error('HTTP 500');
        saved.push(x);
      },
    });
    a.change('текст');
    await t.advance(800);
    expect(a.current).toBe('error');
    expect(a.unsaved()).toBe('текст');
    fail = false;
    await t.advance(2999);
    expect(saved).toEqual([]);
    await t.advance(1);
    expect(saved).toEqual(['текст']);
    expect(a.current).toBe('saved');
  });

  it('пустой текст не уходит; статус empty', async () => {
    const t = fakeTimers();
    const saved: string[] = [];
    const a = new Autosave({ timers: t.timers, save: async (x) => void saved.push(x), initial: 'было' });
    a.change('   \n');
    await t.advance(5000);
    expect(saved).toEqual([]);
    expect(a.current).toBe('empty');
    expect(a.unsaved()).toBeNull();
    expect(t.count()).toBe(0);
    await a.flush();
    expect(saved).toEqual([]);
  });

  it('тот же текст, что на сервере, не отправляется; flush отправляет сразу; stop — больше ничего', async () => {
    const t = fakeTimers();
    const saved: string[] = [];
    const a = new Autosave({ timers: t.timers, save: async (x) => void saved.push(x), initial: 'было' });
    a.change('было');
    await t.advance(1000);
    expect(saved).toEqual([]);
    a.change('стало');
    await a.flush();
    expect(saved).toEqual(['стало']);
    a.change('ещё');
    a.stop();
    await t.advance(1000);
    await a.flush();
    expect(saved).toEqual(['стало']);
  });

  it('после неудачного удаления resume() снова сохраняет незаписанную правку', async () => {
    const t = fakeTimers();
    const saved: string[] = [];
    const a = new Autosave({ timers: t.timers, save: async (x) => void saved.push(x), initial: 'было' });
    a.change('новое');
    a.stop();
    a.change('правка во время удаления');
    await t.advance(5000);
    expect(saved).toEqual([]);
    expect(a.unsaved()).toBe('правка во время удаления');
    a.resume();
    await t.advance(800);
    expect(saved).toEqual(['правка во время удаления']);
    expect(a.current).toBe('saved');
  });

  it('после flush без изменений (уход со страницы, Strict Mode) следующие правки сохраняются', async () => {
    const t = fakeTimers();
    const saved: string[] = [];
    const a = new Autosave({ timers: t.timers, save: async (x) => void saved.push(x), initial: 'было' });
    await a.flush();
    await a.flush();
    a.change('стало');
    await t.advance(1000);
    expect(saved).toEqual(['стало']);
    // Правка и откат до таймера: прогон без отправки — следующая правка всё равно уходит.
    a.change('стало2');
    a.change('стало');
    await t.advance(1000);
    a.change('итог');
    await t.advance(1000);
    expect(saved).toEqual(['стало', 'итог']);
  });
});
