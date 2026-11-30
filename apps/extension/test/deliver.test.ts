import { describe, expect, it } from 'vitest';
import { EXTENSION_VERSION_HEADER, LIMITS, TOKEN_HEADER, type CapturePayload } from '@workdesk/shared';
import { DeliveryError, deliver, deliverMeta, type DeliverDeps } from '../src/background/deliver';

const SETTINGS = { serverUrl: 'http://127.0.0.1:4791', token: 'secret-token-value' };
const PAYLOAD: CapturePayload = {
  captureId: '11111111-2222-4333-8444-555555555555',
  capturedAt: '2026-11-20T10:00:00.000Z',
  url: 'https://example.com/',
  tabTitle: 'T',
  card: { title: null, description: null, siteName: null, pageType: null, publishedAt: null, imageUrl: null },
  text: '',
  blocks: null,
  textSource: 'none',
  extractor: null,
  textTruncated: false,
  discussion: null,
  thumb: null,
};

const OK = { status: 'saved', recordId: 'r1', why: null, readLater: false };

type Call = { url: string; init: RequestInit };

function deps(responses: (() => Promise<Response>)[]): { d: DeliverDeps; calls: Call[]; sleeps: number[] } {
  const calls: Call[] = [];
  const sleeps: number[] = [];
  let i = 0;
  const d: DeliverDeps = {
    fetch: async (url, init) => {
      calls.push({ url, init });
      const next = responses[Math.min(i++, responses.length - 1)]!;
      return next();
    },
    sleep: async (ms) => void sleeps.push(ms),
  };
  return { d, calls, sleeps };
}

const json = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const networkError = async (): Promise<Response> => Promise.reject(new TypeError('NetworkError when attempting to fetch resource.'));

describe('deliver', () => {
  it('POST /api/capture с токеном, redirect: error, credentials: omit, no-store', async () => {
    const { d, calls } = deps([json(200, OK)]);
    expect(await deliver(SETTINGS, PAYLOAD, d)).toEqual(OK);
    expect(calls).toHaveLength(1);
    const { url, init } = calls[0]!;
    expect(url).toBe('http://127.0.0.1:4791/api/capture');
    expect(init.method).toBe('POST');
    expect(init.redirect).toBe('error');
    expect(init.credentials).toBe('omit');
    expect(init.cache).toBe('no-store');
    expect((init.headers as Record<string, string>)[TOKEN_HEADER]).toBe('secret-token-value');
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('шлёт версию плагина из манифеста; без browser — без заголовка', async () => {
    const { d, calls } = deps([json(200, OK), json(200, OK)]);
    await deliver(SETTINGS, PAYLOAD, d);
    expect((calls[0]!.init.headers as Record<string, string>)[EXTENSION_VERSION_HEADER]).toBeUndefined();
    const g = globalThis as { browser?: unknown };
    const saved = g.browser;
    g.browser = { runtime: { getManifest: () => ({ version: '0.6.1' }) } };
    try {
      await deliver(SETTINGS, PAYLOAD, d);
    } finally {
      g.browser = saved;
    }
    expect((calls[1]!.init.headers as Record<string, string>)[EXTENSION_VERSION_HEADER]).toBe('0.6.1');
  });

  it.each([
    ['сетевая ошибка', networkError],
    ['5xx', json(503, { error: 'busy' })],
  ])('%s → один повтор через 2 с с тем же captureId', async (_name, first) => {
    const { d, calls, sleeps } = deps([first, json(200, OK)]);
    expect(await deliver(SETTINGS, PAYLOAD, d)).toEqual(OK);
    expect(calls).toHaveLength(2);
    expect(sleeps).toEqual([2000]);
    const ids = calls.map((c) => (JSON.parse(c.init.body as string) as CapturePayload).captureId);
    expect(ids).toEqual([PAYLOAD.captureId, PAYLOAD.captureId]);
  });

  it('два отказа подряд → «сервер недоступен», не больше двух попыток', async () => {
    const { d, calls } = deps([networkError]);
    await expect(deliver(SETTINGS, PAYLOAD, d)).rejects.toMatchObject({ reason: 'server_unreachable' });
    expect(calls).toHaveLength(2);
  });

  it.each([
    [401, 'bad_token'],
    [413, 'too_large'],
    [400, 'failed'],
  ] as const)('%i → без повтора, причина %s', async (status, reason) => {
    const { d, calls, sleeps } = deps([json(status, { error: 'x' })]);
    const err = await deliver(SETTINGS, PAYLOAD, d).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DeliveryError);
    expect(err).toMatchObject({ reason, status });
    expect(calls).toHaveLength(1);
    expect(sleeps).toEqual([]);
    expect(String((err as Error).message)).not.toContain(SETTINGS.token);
  });

  it('таймаут обрывает запрос и считается сетевой ошибкой', async () => {
    const calls: number[] = [];
    const d: DeliverDeps = {
      fetch: (_url, init) =>
        new Promise((_resolve, reject) => {
          calls.push(1);
          init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }),
      sleep: async () => undefined,
      timeoutMs: 20,
    };
    await expect(deliver(SETTINGS, PAYLOAD, d)).rejects.toMatchObject({ reason: 'server_unreachable' });
    expect(calls).toHaveLength(2);
  });

  it('тело больше лимита не отправляется', async () => {
    const { d, calls } = deps([json(200, {})]);
    await expect(deliver(SETTINGS, { ...PAYLOAD, thumb: 'A'.repeat(LIMITS.bodyBytes + 100) }, d)).rejects.toMatchObject({ reason: 'too_large' });
    expect(calls).toHaveLength(0);
  });

  it('replace → /api/capture/replace; без повтора по просьбе очереди', async () => {
    const { d, calls } = deps([json(200, { ...OK, status: 'updated' })]);
    expect(await deliver(SETTINGS, PAYLOAD, d, { replace: true })).toMatchObject({ status: 'updated' });
    expect(calls[0]!.url).toBe('http://127.0.0.1:4791/api/capture/replace');
    const once = deps([networkError]);
    await expect(deliver(SETTINGS, PAYLOAD, once.d, { retry: false })).rejects.toMatchObject({ reason: 'server_unreachable', status: null });
    expect(once.calls).toHaveLength(1);
    expect(once.sleeps).toEqual([]);
  });

  it('meta → /api/capture/meta; 404 — статус в ошибке', async () => {
    const { d, calls } = deps([json(200, { recordId: 'r1', why: 'x', readLater: true })]);
    expect(await deliverMeta(SETTINGS, { captureId: PAYLOAD.captureId, why: 'x' }, d)).toEqual({ recordId: 'r1', why: 'x', readLater: true });
    expect(calls[0]!.url).toBe('http://127.0.0.1:4791/api/capture/meta');
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({ captureId: PAYLOAD.captureId, why: 'x' });
    const missing = deps([json(404, { error: 'unknown_capture' })]);
    await expect(deliverMeta(SETTINGS, { captureId: PAYLOAD.captureId }, missing.d)).rejects.toMatchObject({ status: 404 });
  });

  it('ответ сервера этапа 2 (без why и readLater) не принимается', async () => {
    const { d } = deps([json(200, { status: 'saved', recordId: 'r1' })]);
    await expect(deliver(SETTINGS, PAYLOAD, d)).rejects.toMatchObject({ reason: 'failed', status: 200 });
  });
});
