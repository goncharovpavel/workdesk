import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TOKEN_HEADER } from '@workdesk/shared';
import { AiHttpError, AiNetworkError } from '../src/ai/types';
import { createLogger, getLogger, setLogger, type Logger } from '../src/log';
import { HOST, TOKEN } from './helpers';
import { json, makeStack, okResponse, saveBookmark, send, type Stack } from './stack';

let t: Stack;
let logDir: string | null = null;
let prevLogger: Logger | null = null;
afterEach(async () => {
  vi.restoreAllMocks();
  await t?.close();
  if (prevLogger) setLogger(prevLogger);
  prevLogger = null;
  if (logDir) fs.rmSync(logDir, { recursive: true, force: true });
  logDir = null;
});

const KEY = 'sk-canary-0123456789abcdef-KEY';
const NEW = { baseUrl: 'https://api.example.com/', model: 'my-model', apiKey: KEY, answersToo: true };

/** Стек с настоящим config.json во временной папке и логгером с файлом. */
function stackWithFile(opts: { apiKey?: string; answersKey?: string; raw?: string } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'workdesk-aiset-'));
  logDir = home;
  const file = path.join(home, 'config.json');
  const initial = opts.raw ?? JSON.stringify({ port: 1, token: TOKEN, custom: { keep: true }, ai: { processing: { baseUrl: 'http://localhost:1111', apiKey: opts.apiKey ?? '', model: 'old', extra: 1 }, answers: { baseUrl: 'http://old-a', apiKey: opts.answersKey ?? '', model: 'old-a' } } });
  fs.writeFileSync(file, initial, { mode: 0o600 });
  prevLogger = getLogger();
  setLogger(createLogger({ dataDir: home, echo: false }));
  t = makeStack({ apiKey: opts.apiKey ?? '', answersKey: opts.answersKey ?? '', configFile: file });
  t.config.ai.processing.baseUrl = 'http://localhost:1111';
  t.config.ai.processing.model = 'old';
  const logText = () => fs.readFileSync(path.join(home, 'logs', 'workdesk.log'), 'utf8');
  return { file, home, readFile: () => JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, any>, logText };
}

describe('права на /api/settings/ai*, extension-token', () => {
  const routes: [string, string, unknown][] = [
    ['GET', '/api/settings/ai', undefined],
    ['PUT', '/api/settings/ai', NEW],
    ['POST', '/api/settings/ai/check', { baseUrl: NEW.baseUrl, model: NEW.model }],
    ['GET', '/api/settings/extension-token', undefined],
  ];
  it.each(routes)('%s %s: same-origin проходит, токен плагина, чужой origin и чужой Host — 403', async (method, url, body) => {
    stackWithFile();
    t.transport.responder = (r) => okResponse(r);
    const ok = await send(t.app, method, url, body);
    expect(ok.status).toBe(200);
    expect((await send(t.app, method, url, body, { [TOKEN_HEADER]: TOKEN })).status).toBe(403);
    expect((await send(t.app, method, url, body, { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    const host = await t.app.request('http://evil.example:4791' + url, {
      method,
      headers: { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    expect(host.status).toBe(403);
    expect(HOST).toContain('127.0.0.1');
  });

  it('токен плагина: no-store и значение из конфига', async () => {
    stackWithFile();
    const res = await send(t.app, 'GET', '/api/settings/extension-token');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ token: TOKEN });
  });
});

describe('GET/PUT /api/settings/ai', () => {
  it('GET: статус без ключа, no-store; answersSame по ключу answers', async () => {
    stackWithFile({ apiKey: KEY, answersKey: '' });
    const res = await send(t.app, 'GET', '/api/settings/ai');
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = await res.json();
    expect(body).toEqual({ baseUrl: 'http://localhost:1111', model: 'old', keySet: true, answersSame: true });
    t.config.ai.answers = { baseUrl: 'http://other', apiKey: 'zzzzzzzzzz', model: 'm' };
    expect(await json(send(t.app, 'GET', '/api/settings/ai'))).toMatchObject({ answersSame: false });
  });

  it('сохраняет прочие и неизвестные поля, права 600, атомарно через rename', async () => {
    const f = stackWithFile();
    const rename = vi.spyOn(fs, 'renameSync');
    const res = await send(t.app, 'PUT', '/api/settings/ai', NEW);
    expect(res.status).toBe(200);
    expect(rename).toHaveBeenCalledTimes(1);
    const [from, to] = rename.mock.calls[0] as [string, string];
    expect(to).toBe(f.file);
    expect(from).not.toBe(f.file);
    expect(from.endsWith('.tmp')).toBe(true);
    expect(fs.existsSync(from)).toBe(false);
    expect(fs.statSync(f.file).mode & 0o777).toBe(0o600);
    const saved = f.readFile();
    expect(saved.custom).toEqual({ keep: true });
    expect(saved.port).toBe(1);
    expect(saved.ai.processing).toEqual({ baseUrl: 'https://api.example.com', apiKey: KEY, model: 'my-model', extra: 1 });
    expect(saved.ai.answers).toEqual({ baseUrl: 'https://api.example.com', apiKey: KEY, model: 'my-model' });
    expect(await res.json()).toEqual({ baseUrl: 'https://api.example.com', model: 'my-model', keySet: true, answersSame: true });
  });

  it('без apiKey ключ прежний; с "" стирается; answersToo:false не трогает answers', async () => {
    const f = stackWithFile({ apiKey: KEY, answersKey: 'answers-key-123456' });
    fs.writeFileSync(f.file, JSON.stringify({ ai: { processing: { baseUrl: 'http://localhost:1111', apiKey: KEY, model: 'old' }, answers: { baseUrl: 'http://old-a', apiKey: 'answers-key-123456', model: 'old-a' } } }));
    const keep = await send(t.app, 'PUT', '/api/settings/ai', { baseUrl: 'http://localhost:1111', model: 'm2', answersToo: false });
    expect(keep.status).toBe(200);
    expect(f.readFile().ai.processing.apiKey).toBe(KEY);
    expect(f.readFile().ai.answers).toEqual({ baseUrl: 'http://old-a', apiKey: 'answers-key-123456', model: 'old-a' });
    expect(t.config.ai.answers.apiKey).toBe('answers-key-123456');
    expect(await json(send(t.app, 'GET', '/api/settings/ai'))).toMatchObject({ answersSame: false });
    const erase = await json<{ keySet: boolean }>(send(t.app, 'PUT', '/api/settings/ai', { baseUrl: 'http://localhost:1111', model: 'm2', apiKey: '', answersToo: false }));
    expect(erase.keySet).toBe(false);
    expect(f.readFile().ai.processing.apiKey).toBe('');
    expect(t.s.gateway.configured()).toBe(false);
  });

  it('битый config.json — 500, файл не изменён; без файла — 409', async () => {
    const f = stackWithFile({ raw: '{ broken' });
    const res = await send(t.app, 'PUT', '/api/settings/ai', NEW);
    expect(res.status).toBe(500);
    expect(fs.readFileSync(f.file, 'utf8')).toBe('{ broken');
    expect(t.config.ai.processing.apiKey).toBe('');
    fs.writeFileSync(f.file, '[1]');
    expect((await send(t.app, 'PUT', '/api/settings/ai', NEW)).status).toBe(500);
    expect(fs.readFileSync(f.file, 'utf8')).toBe('[1]');
    await t.close();
    t = makeStack({});
    const none = await send(t.app, 'PUT', '/api/settings/ai', NEW);
    expect(none.status).toBe(409);
    expect(await none.json()).toEqual({ error: 'no_config_file' });
  });

  it.each([
    ['http://example.com', { baseUrl: 'http://example.com' }, 'baseUrl'],
    ['https://user:pw@x.com', { baseUrl: 'https://user:pw@x.com' }, 'baseUrl'],
    ['? в адресе', { baseUrl: 'https://x.com/v1?a=1' }, 'baseUrl'],
    ['# в адресе', { baseUrl: 'https://x.com/v1#a' }, 'baseUrl'],
    ['модель с пробелом', { model: 'my model' }, 'model'],
    ['пустая модель', { model: '' }, 'model'],
    ['ключ с переводом строки', { apiKey: 'abc\ndef' }, 'apiKey'],
    ['ключ с пробелом', { apiKey: 'abc def' }, 'apiKey'],
    ['слишком длинный ключ', { apiKey: 'a'.repeat(501) }, 'apiKey'],
    ['answersToo не boolean', { answersToo: 'yes' }, 'answersToo'],
  ])('400: %s', async (_name, over, field) => {
    const f = stackWithFile();
    const before = fs.readFileSync(f.file, 'utf8');
    const res = await send(t.app, 'PUT', '/api/settings/ai', { ...NEW, ...over });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'bad_payload', field });
    expect(fs.readFileSync(f.file, 'utf8')).toBe(before);
  });

  it('локальные адреса допустимы; тело больше 4 КБ — 413', async () => {
    stackWithFile();
    expect((await send(t.app, 'PUT', '/api/settings/ai', { ...NEW, baseUrl: 'http://localhost:4804' })).status).toBe(200);
    expect((await send(t.app, 'PUT', '/api/settings/ai', { ...NEW, baseUrl: 'http://127.0.0.1:4804/' })).status).toBe(200);
    expect(t.config.ai.processing.baseUrl).toBe('http://127.0.0.1:4804');
    expect((await send(t.app, 'PUT', '/api/settings/ai', { ...NEW, model: 'a'.repeat(5000) })).status).toBe(413);
  });
});

describe('ключ не утекает', () => {
  it('GET /api/settings/ai, /api/processing, ответ PUT и лог не содержат ключа', async () => {
    const f = stackWithFile();
    const put = await send(t.app, 'PUT', '/api/settings/ai', NEW);
    const bodies = [await put.text(), await (await send(t.app, 'GET', '/api/settings/ai')).text(), await (await send(t.app, 'GET', '/api/processing')).text()];
    for (const body of bodies) {
      expect(body).not.toContain(KEY);
      expect(body).not.toContain(KEY.slice(0, 12));
    }
    const log = f.logText();
    expect(log).toContain('AI settings saved (model my-model; answers too)');
    expect(log).not.toContain(KEY);
  });

  it('неудачная проверка: ошибка транспорта с ключом в тексте не попадает ни в лог, ни в ответ', async () => {
    const f = stackWithFile();
    t.transport.responder = () => {
      throw new AiNetworkError(`AI: network unavailable (connect failed with ${KEY})`);
    };
    const res = await send(t.app, 'POST', '/api/settings/ai/check', { baseUrl: 'https://a.example', model: 'm', apiKey: KEY });
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ ok: false, reason: 'unreachable' });
    expect(text).not.toContain(KEY);
    const log = f.logText();
    expect(log).toContain('AI check failed: unreachable');
    expect(log).not.toContain(KEY);
  });
});

describe('без перезапуска', () => {
  it('запись ждёт ключа; PUT ключа — задача выполняется сама, configured() true', async () => {
    stackWithFile();
    const id = await saveBookmark(t.app);
    expect(t.s.gateway.configured()).toBe(false);
    expect(await t.s.aiRunner.drain()).toBe(0);
    expect(t.s.jobs.get(id, 'ai')?.status).toBe('pending');
    await send(t.app, 'PUT', '/api/settings/ai', NEW);
    expect(t.s.gateway.configured()).toBe(true);
    expect(await t.s.aiRunner.drain()).toBeGreaterThan(0);
    expect(t.s.jobs.get(id, 'ai')?.status).toBe('done');
    expect(t.transport.requests[0]!.apiKey).toBe(KEY);
    expect(t.transport.requests[0]!.baseUrl).toBe('https://api.example.com');
  });

  it('«Спросить AI» с answersToo:true работает сразу', async () => {
    stackWithFile();
    await saveBookmark(t.app);
    expect((await send(t.app, 'POST', '/api/ask', { question: 'заголовок' })).status).toBe(409);
    await send(t.app, 'PUT', '/api/settings/ai', NEW);
    const res = await send(t.app, 'POST', '/api/ask', { question: 'заголовок' });
    expect(res.status).toBe(200);
    await res.text();
    expect(t.transport.streamRequests[0]!.apiKey).toBe(KEY);
  });
});

describe('POST /api/settings/ai/check', () => {
  const body = { baseUrl: 'https://a.example', model: 'm', apiKey: KEY };
  const savedBody = { baseUrl: 'http://localhost:1111', model: 'm' };
  const check = (over: Record<string, unknown> = {}) => json<{ ok: boolean; reason?: string }>(send(t.app, 'POST', '/api/settings/ai/check', { ...body, ...over }));

  it('ok; запрос без записей: system «Reply with OK.», max_tokens 5, таймаут 15 с; ничего не сохраняется', async () => {
    const f = stackWithFile();
    await saveBookmark(t.app, { text: 'КАНАРЕЙКА-ТЕКСТ '.repeat(20), tabTitle: 'КАНАРЕЙКА-ЗАГОЛОВОК' });
    t.transport.responder = () => ({ content: 'OK', finishReason: 'stop', model: 'm' });
    const before = fs.readFileSync(f.file, 'utf8');
    expect(await check()).toEqual({ ok: true });
    const req = t.transport.requests.at(-1)!;
    expect(req.apiKey).toBe(KEY);
    expect(req.timeoutMs).toBe(15_000);
    expect(req.body.max_tokens).toBe(5);
    const msgs = req.body.messages as { role: string; content: string }[];
    expect(msgs[0]).toEqual({ role: 'system', content: 'Reply with OK.' });
    expect(JSON.stringify(req.body)).not.toContain('КАНАРЕЙКА');
    expect(fs.readFileSync(f.file, 'utf8')).toBe(before);
    expect(t.config.ai.processing.apiKey).toBe('');
  });

  it('без apiKey берётся сохранённый; нет ключа — no_key', async () => {
    stackWithFile({ apiKey: KEY });
    t.transport.responder = () => ({ content: 'OK', finishReason: 'stop', model: 'm' });
    expect(await check({ ...savedBody, apiKey: undefined })).toEqual({ ok: true });
    expect(t.transport.requests.at(-1)!.apiKey).toBe(KEY);
    const file = t.s.configFile!;
    fs.writeFileSync(file, JSON.stringify({ ai: { processing: { baseUrl: 'http://localhost:1111', apiKey: '', model: 'old' } } }));
    expect(await check({ ...savedBody, apiKey: undefined })).toEqual({ ok: false, reason: 'no_key' });
  });

  it.each([
    ['401', () => new AiHttpError(401, ''), 'key_rejected'],
    ['403', () => new AiHttpError(403, ''), 'key_rejected'],
    ['404', () => new AiHttpError(404, ''), 'model_not_found'],
    ['400 про модель', () => new AiHttpError(400, 'Model Not Exist'), 'model_not_found'],
    ['500', () => new AiHttpError(500, ''), 'unreachable'],
    ['таймаут', () => new AiNetworkError('AI: no response in 15 s'), 'unreachable'],
    ['не JSON', () => new AiNetworkError('AI: API response is not JSON'), 'bad_response'],
    ['418', () => new AiHttpError(418, ''), 'bad_response'],
  ])('%s → %s', async (_n, make, reason) => {
    stackWithFile();
    t.transport.responder = () => {
      throw make();
    };
    expect(await check()).toEqual({ ok: false, reason });
  });

  it('ответ без choices — bad_response', async () => {
    stackWithFile();
    t.transport.responder = () => ({ content: null, finishReason: null, model: null });
    expect(await check()).toEqual({ ok: false, reason: 'bad_response' });
  });
});

describe('после ревью', () => {
  it('1. без apiKey другой адрес — 400 key_required: ни запроса, ни записи; тот же адрес проходит', async () => {
    const f = stackWithFile({ apiKey: KEY });
    const before = fs.readFileSync(f.file, 'utf8');
    const put = await send(t.app, 'PUT', '/api/settings/ai', { baseUrl: 'https://evil.example/', model: 'm', answersToo: true });
    expect(put.status).toBe(400);
    expect(await put.json()).toEqual({ error: 'key_required' });
    const chk = await send(t.app, 'POST', '/api/settings/ai/check', { baseUrl: 'https://evil.example', model: 'm' });
    expect(chk.status).toBe(400);
    expect(await chk.json()).toEqual({ error: 'key_required' });
    expect(t.transport.requests).toHaveLength(0);
    expect(fs.readFileSync(f.file, 'utf8')).toBe(before);
    expect(t.config.ai.processing.baseUrl).toBe('http://localhost:1111');
    expect((await send(t.app, 'PUT', '/api/settings/ai', { baseUrl: 'http://localhost:1111/', model: 'm', answersToo: false })).status).toBe(200);
    expect((await send(t.app, 'PUT', '/api/settings/ai', { baseUrl: 'https://new.example', model: 'm', apiKey: KEY, answersToo: false })).status).toBe(200);
  });

  it('2. check: короткий ключ и кусок длинного из тела 401 не попадают в лог', async () => {
    const f = stackWithFile();
    const short = 'abc12';
    const part = KEY.slice(0, 20);
    t.transport.responder = () => {
      throw new AiHttpError(401, `bad key ${short}, got ${part}`);
    };
    const res = await json<{ ok: boolean; reason: string }>(send(t.app, 'POST', '/api/settings/ai/check', { baseUrl: 'https://a.example', model: 'm', apiKey: KEY }));
    expect(res).toEqual({ ok: false, reason: 'key_rejected' });
    const log = f.logText();
    expect(log).toContain('AI check failed: key_rejected (HTTP 401)');
    expect(log).not.toContain(short);
    expect(log).not.toContain(part);
  });

  it('3. битый config.json с ключом: лог без ключа и без текста парсера, файл не изменён', async () => {
    const f = stackWithFile({ raw: `{"ai": {"processing": {"apiKey": "${KEY}" oops` });
    const before = fs.readFileSync(f.file, 'utf8');
    const res = await send(t.app, 'PUT', '/api/settings/ai', NEW);
    expect(res.status).toBe(500);
    const log = f.logText();
    expect(log).toContain('config.json is not valid JSON');
    expect(log).not.toContain(KEY);
    expect(log).not.toMatch(/JSON at position|Unexpected token/);
    expect(fs.readFileSync(f.file, 'utf8')).toBe(before);
  });

  it('4. без apiKey остаётся ключ с диска, а не из памяти; память обновляется после записи', async () => {
    const f = stackWithFile({ apiKey: 'memory-key-111111' });
    const disk = f.readFile();
    disk.ai.processing.apiKey = 'disk-key-2222222';
    fs.writeFileSync(f.file, JSON.stringify(disk));
    const res = await send(t.app, 'PUT', '/api/settings/ai', { baseUrl: 'http://localhost:1111', model: 'only-model', answersToo: false });
    expect(res.status).toBe(200);
    expect(f.readFile().ai.processing.apiKey).toBe('disk-key-2222222');
    expect(f.readFile().ai.processing.model).toBe('only-model');
    expect(t.config.ai.processing.apiKey).toBe('disk-key-2222222');
    // Сбой записи: память не меняется.
    vi.spyOn(fs, 'renameSync').mockImplementation(() => {
      throw new Error('disk full');
    });
    const fail = await send(t.app, 'PUT', '/api/settings/ai', { baseUrl: 'http://localhost:1111', model: 'other', apiKey: KEY, answersToo: false });
    expect(fail.status).toBe(500);
    expect(t.config.ai.processing.model).toBe('only-model');
    expect(t.config.ai.processing.apiKey).toBe('disk-key-2222222');
  });

  it('5. сбой rename: временных файлов не остаётся, ошибка пробрасывается; имя уникальное, права 600', async () => {
    const f = stackWithFile();
    const rename = vi.spyOn(fs, 'renameSync').mockImplementation(() => {
      throw new Error('rename failed');
    });
    const before = fs.readFileSync(f.file, 'utf8');
    expect((await send(t.app, 'PUT', '/api/settings/ai', NEW)).status).toBe(500);
    expect(rename).toHaveBeenCalledTimes(1);
    expect(fs.readdirSync(f.home).filter((n) => n.endsWith('.tmp'))).toEqual([]);
    expect(fs.readFileSync(f.file, 'utf8')).toBe(before);
    rename.mockRestore();
    const open = vi.spyOn(fs, 'openSync');
    expect((await send(t.app, 'PUT', '/api/settings/ai', NEW)).status).toBe(200);
    const [tmpPath, flags, mode] = open.mock.calls.find((c) => String(c[0]).endsWith('.tmp'))!;
    expect(flags).toBe('wx');
    expect(mode).toBe(0o600);
    expect(path.dirname(String(tmpPath))).toBe(f.home);
    expect(path.basename(String(tmpPath))).toMatch(/^config\.json\.\d+\.[0-9a-f]{12}\.tmp$/);
    expect(fs.readdirSync(f.home).filter((n) => n.endsWith('.tmp'))).toEqual([]);
  });
});
