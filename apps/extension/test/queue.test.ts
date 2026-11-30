import { describe, expect, it } from 'vitest';
import { META_FLUSH_DELAY_MS, HELD_TTL_MS, MAX_BYTES, MAX_OPS, QueueFullError } from '../src/background/queue';
import type { SendOutcome } from '../src/background/queue';
import { harness, ok, payload, uuid } from './queue-helpers';

describe('очередь: запись до отправки', () => {
  it('операция лежит в хранилище до ответа; «упала посреди» — осталась', async () => {
    let seenInStore = 0;
    const h = harness();
    h.respond = async (op) => {
      seenInStore = (await h.store.allOps()).filter((o) => o.opId === op.opId).length;
      throw new Error('фон выгружен посреди отправки');
    };
    const op = await h.queue.add('capture', payload());
    const result = await h.queue.deliverNow(op);
    expect(seenInStore).toBe(1);
    expect(result).toMatchObject({ kind: 'queued' });
    const left = await h.store.allOps();
    expect(left).toHaveLength(1);
    expect(left[0]).toMatchObject({ opId: op.opId, attempts: 1, lastError: 'фон выгружен посреди отправки' });
  });

  it('отправка не дошла до ответа (обещание не выполнилось) — операция на месте', async () => {
    const h = harness(() => new Promise(() => undefined));
    const op = await h.queue.add('capture', payload());
    void h.queue.deliverNow(op);
    await new Promise((r) => setTimeout(r, 20));
    expect((await h.store.allOps()).map((o) => o.opId)).toEqual([op.opId]);
  });
});

describe('очередь: итоги отправки', () => {
  it('ответ → операция удалена, alarm снят', async () => {
    const h = harness();
    const op = await h.queue.add('capture', payload());
    expect(await h.queue.deliverNow(op)).toMatchObject({ kind: 'delivered', response: { status: 'saved' } });
    expect(await h.store.allOps()).toEqual([]);
  });

  it('сетевая ошибка → queued, операция осталась, alarm поставлен', async () => {
    const h = harness(() => ({ kind: 'retryable', error: 'сервер недоступен' }));
    const op = await h.queue.add('capture', payload());
    expect(await h.queue.deliverNow(op)).toEqual({ kind: 'queued', error: 'сервер недоступен' });
    expect(await h.store.allOps()).toHaveLength(1);
    expect(h.alarm.on).toBe(true);
    expect(h.counts.at(-1)).toBe(1);
  });

  it('401 → операция остаётся с ошибкой', async () => {
    const h = harness(() => ({ kind: 'bad_token' }));
    const op = await h.queue.add('capture', payload());
    expect(await h.queue.deliverNow(op)).toEqual({ kind: 'bad_token' });
    expect((await h.store.allOps())[0]).toMatchObject({ lastError: 'неверный токен' });
    expect(await h.queue.status()).toMatchObject({ count: 1, lastError: 'неверный токен' });
  });

  it.each([400, 413])('%i → операция удалена', async (status) => {
    const h = harness(() => ({ kind: 'drop', error: `ответ ${status}`, status }));
    const op = await h.queue.add('capture', payload());
    expect(await h.queue.deliverNow(op)).toEqual({ kind: 'dropped', error: `ответ ${status}`, status });
    expect(await h.store.allOps()).toEqual([]);
  });
});

describe('очередь: flush', () => {
  it('по порядку createdAt, одна за раз', async () => {
    const h = harness(() => ({ kind: 'retryable', error: 'нет' }));
    const a = await h.queue.add('capture', payload());
    h.clock.now += 10;
    const b = await h.queue.add('replace', payload());
    h.clock.now += 10;
    const c = await h.queue.add('capture', payload());
    let active = 0;
    let maxActive = 0;
    h.respond = async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 5));
      active -= 1;
      return ok();
    };
    const report = await h.queue.flush();
    expect(h.sent.map((o) => o.opId)).toEqual([a.opId, b.opId, c.opId]);
    expect(maxActive).toBe(1);
    expect(report).toEqual({ sent: 3, dropped: 0, left: 0, stoppedBy: null });
  });

  it('сетевая ошибка останавливает отправку, остальное ждёт', async () => {
    const h = harness(() => ({ kind: 'retryable', error: 'сервер недоступен' }));
    await h.queue.add('capture', payload());
    await h.queue.add('capture', payload());
    const report = await h.queue.flush();
    expect(h.sent).toHaveLength(1);
    expect(report).toMatchObject({ sent: 0, left: 2, stoppedBy: 'сервер недоступен' });
    expect(h.alarm.on).toBe(true);
  });

  it('meta ждёт свою закладку; после доставки — отправляется в том же проходе', async () => {
    const h = harness(() => ({ kind: 'retryable', error: 'нет' }));
    const p = payload();
    // meta раньше закладки по времени (поле ввели во время «Сохраняю…»).
    h.queue.beginCapture(p.captureId);
    const meta = await h.queue.addMeta(p.captureId, { why: 'зачем' });
    await h.queue.flush();
    expect(h.sent).toEqual([]);
    h.clock.now += 10;
    const capture = await h.queue.add('capture', p);
    h.respond = () => ok();
    await h.queue.flush();
    expect(h.sent.map((o) => o.opId)).toEqual([capture.opId, meta!.opId]);
    expect(await h.store.allOps()).toEqual([]);
  });

  it('meta не уходит, пока её закладка отправляется вне flush', async () => {
    const h = harness();
    const p = payload();
    let release!: () => void;
    h.respond = (op) => (op.kind === 'capture' ? new Promise((r) => (release = () => r(ok()))) : ok());
    const capture = await h.queue.add('capture', p);
    const sending = h.queue.deliverNow(capture);
    await h.queue.addMeta(p.captureId, { readLater: true });
    await h.queue.flush();
    expect(h.sent.map((o) => o.kind)).toEqual(['capture']);
    release();
    await sending;
    await h.queue.flush();
    expect(h.sent.map((o) => o.kind)).toEqual(['capture', 'meta']);
  });

  it('404 на meta → операция удалена, отправка продолжается', async () => {
    const h = harness((op) => (op.kind === 'meta' ? { kind: 'drop', error: 'ответ 404', status: 404 } : ok()));
    await h.queue.addMeta(uuid(), { why: 'x' });
    h.clock.now += 10;
    await h.queue.add('capture', payload());
    const report = await h.queue.flush();
    expect(report).toEqual({ sent: 1, dropped: 1, left: 0, stoppedBy: null });
  });

  it('слияние meta: одна операция на captureId, последнее значение побеждает', async () => {
    const h = harness(() => ({ kind: 'retryable', error: 'нет' }));
    const id = uuid();
    const first = await h.queue.addMeta(id, { why: 'раз', readLater: true });
    const second = await h.queue.addMeta(id, { why: 'два' });
    await h.queue.addMeta(id, { readLater: false });
    const ops = await h.store.allOps();
    expect(ops).toHaveLength(1);
    expect(second!.opId).toBe(first!.opId);
    expect(ops[0]!.payload).toEqual({ captureId: id, why: 'два', readLater: false });
    // Поля другого нажатия — отдельная операция.
    await h.queue.addMeta(uuid(), { why: 'другое' });
    expect(await h.store.allOps()).toHaveLength(2);
  });

  it('meta, слитая во время своей отправки, не теряется', async () => {
    const h = harness();
    const id = uuid();
    let release!: () => void;
    h.respond = () => new Promise((r) => (release = () => r({ kind: 'retryable', error: 'нет' })));
    await h.queue.addMeta(id, { why: 'раз' });
    const flushing = h.queue.flush();
    await new Promise((r) => setTimeout(r, 5));
    await h.queue.addMeta(id, { why: 'два' });
    release();
    await flushing;
    const metas = (await h.store.allOps()).map((o) => o.payload);
    expect(metas).toContainEqual({ captureId: id, why: 'два' });
  });

  it('две одновременные отправки не шлют одно и то же дважды', async () => {
    const h = harness(async () => {
      await new Promise((r) => setTimeout(r, 10));
      return ok();
    });
    const a = await h.queue.add('capture', payload());
    await h.queue.add('capture', payload());
    await Promise.all([h.queue.flush(), h.queue.flush(), h.queue.deliverNow(a), h.queue.flush()]);
    const ids = h.sent.map((o) => o.opId);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    expect(await h.store.allOps()).toEqual([]);
  });

  it('alarm снимается, когда очередь пуста', async () => {
    const h = harness(() => ({ kind: 'retryable', error: 'нет' }));
    await h.queue.add('capture', payload());
    await h.queue.flush();
    expect(h.alarm.on).toBe(true);
    h.respond = () => ok();
    await h.queue.flush();
    expect(h.alarm.on).toBe(false);
    expect(h.counts.at(-1)).toBe(0);
  });

  it('захват не дошёл до очереди → его meta выброшены', async () => {
    const h = harness();
    const id = uuid();
    h.queue.beginCapture(id);
    await h.queue.addMeta(id, { why: 'x' });
    await h.queue.abandonCapture(id);
    expect(await h.store.allOps()).toEqual([]);
    // Поля, пришедшие позже, тоже не ставятся.
    expect(await h.queue.addMeta(id, { why: 'y' })).toBeNull();
    expect(await h.store.allOps()).toEqual([]);
  });
});

describe('очередь: лимиты', () => {
  it(`не больше ${MAX_OPS} операций`, async () => {
    const h = harness();
    for (let i = 0; i < MAX_OPS; i++) await h.queue.add('capture', payload());
    await expect(h.queue.add('capture', payload())).rejects.toBeInstanceOf(QueueFullError);
    await expect(h.queue.addMeta(uuid(), { why: 'x' })).rejects.toBeInstanceOf(QueueFullError);
    expect(await h.store.allOps()).toHaveLength(MAX_OPS);
  });

  it('не больше 50 МБ в сумме', async () => {
    const h = harness();
    const big = 'я'.repeat(4_000_000); // ~8 МБ в UTF-8
    for (let i = 0; i < 6; i++) await h.queue.add('capture', payload({ text: big }));
    const { bytes } = await h.queue.status();
    expect(bytes).toBeGreaterThan(48_000_000);
    expect(bytes).toBeLessThanOrEqual(MAX_BYTES);
    await expect(h.queue.add('capture', payload({ text: big }))).rejects.toThrow('очередь переполнена');
    // Небольшое ещё помещается.
    await h.queue.add('capture', payload());
  });
});

describe('очередь: held', () => {
  it('снимок старше 15 минут удаляется', async () => {
    const h = harness();
    const old = payload();
    const fresh = payload();
    await h.queue.hold(old.captureId, 1, old);
    h.clock.now += 10 * 60_000;
    await h.queue.hold(fresh.captureId, 2, fresh);
    h.clock.now += HELD_TTL_MS - 10 * 60_000 + 1;
    expect(await h.queue.takeHeld(old.captureId)).toBeNull();
    expect(await h.queue.takeHeld(fresh.captureId)).toMatchObject({ tabId: 2, payload: { captureId: fresh.captureId } });
    // При отправке тоже чистится.
    h.clock.now += HELD_TTL_MS;
    await h.queue.flush();
    expect(await h.store.getHeld(fresh.captureId)).toBeUndefined();
  });
});

describe('очередь: после ревью', () => {
  const gate = () => {
    let open!: (v: SendOutcome) => void;
    const p = new Promise<SendOutcome>((r) => (open = r));
    return { p, open };
  };

  it('meta сливается только в самую новую строку: старое значение не перетирает новое на сервере', async () => {
    const id = uuid();
    const first = gate();
    const h = harness(() => first.p);
    await h.queue.addMeta(id, { why: 'A' });
    const flushing = h.queue.flush(); // A в отправке
    await new Promise((r) => setTimeout(r, 10));
    await h.queue.addMeta(id, { why: 'B' }); // A занята → новая строка B
    first.open({ kind: 'retryable', error: 'сеть' }); // A не дошла
    await flushing;
    await h.queue.addMeta(id, { why: 'C' }); // должна слиться в B, не в A
    const rows = (await h.store.allOps()).sort((a, b) => a.createdAt - b.createdAt);
    expect(rows.map((o) => (o.payload as { why?: string }).why)).toEqual(['A', 'C']);
    h.respond = () => ok();
    await h.queue.flush();
    expect(h.sent.map((o) => (o.payload as { why?: string }).why)).toEqual(['A', 'A', 'C']);
  });

  it('flush между add и deliverNow операцию не берёт; deliverNow получает настоящий итог', async () => {
    const h = harness(() => ok('exists'));
    const op = await h.queue.add('capture', payload(), { reserve: true });
    expect(await h.queue.flush()).toMatchObject({ sent: 0, left: 1 });
    expect(h.sent).toEqual([]);
    expect(await h.queue.deliverNow(op)).toMatchObject({ kind: 'delivered', response: { status: 'exists' } });
    expect(h.sent).toHaveLength(1);
  });

  it('alarm ставится сразу при add и addMeta, до ответа сервера', async () => {
    const h = harness(() => new Promise(() => undefined));
    await h.queue.add('capture', payload());
    expect(h.alarm.on).toBe(true);
    const m = harness();
    await m.queue.addMeta(uuid(), { why: 'x' });
    expect(m.alarm.on).toBe(true);
    // Очередь пуста → снимается, как раньше.
    await m.queue.flush();
    expect(m.alarm.on).toBe(false);
  });

  it(`flushSoon: ${META_FLUSH_DELAY_MS} мс паузы, новые вызовы сдвигают её — одна отправка`, async () => {
    const h = harness();
    const id = uuid();
    for (const why of ['д', 'дл', 'для доклада']) {
      await h.queue.addMeta(id, { why });
      h.queue.flushSoon();
    }
    expect(h.sent).toEqual([]);
    for (const t of h.timers) t();
    await new Promise((r) => setTimeout(r, 20));
    expect(h.sent.map((o) => (o.payload as { why?: string }).why)).toEqual(['для доклада']);
  });
});
