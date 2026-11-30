import fs from 'node:fs';
import { AiHttpError, AiNetworkError } from '../ai/types';
import { writeConfigFile } from '../config';
import { en, ru } from '../i18n';
import { logInfo, logWarn, getLogger } from '../log';
import type { Services } from '../services';

/** Настройки AI из интерфейса: адрес, модель, ключ. Ключ наружу не отдаётся ни целиком, ни частью. */

export type AiSettings = { baseUrl: string; model: string; keySet: boolean; answersSame: boolean };

export type AiInput = { baseUrl: string; model: string; apiKey?: string; answersToo: boolean };

export type CheckReason = 'no_key' | 'key_rejected' | 'model_not_found' | 'unreachable' | 'bad_response';
export type CheckResult = { ok: true } | { ok: false; reason: CheckReason };

const CHECK_TIMEOUT_MS = 15_000;
const MODEL_RE = /^[A-Za-z0-9._:/-]{1,100}$/;
const LOCAL_URL_RE = /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?(\/[A-Za-z0-9._~-]+)*$/;

export function getAiSettings(config: Services['config']): AiSettings {
  const p = config.ai.processing;
  const a = config.ai.answers;
  const answersSame = a.apiKey === '' || (a.baseUrl === p.baseUrl && a.model === p.model && a.apiKey === p.apiKey);
  return { baseUrl: p.baseUrl, model: p.model, keySet: p.apiKey.trim() !== '', answersSame };
}

function normalizeBaseUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const raw = value.trim().replace(/\/+$/, '');
  if (raw === '' || raw.length > 300) return null;
  if (LOCAL_URL_RE.test(raw)) return raw;
  if (!raw.startsWith('https://')) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.username !== '' || url.password !== '' || url.hostname === '') return null;
  if (raw.includes('?') || raw.includes('#') || /\s/.test(raw)) return null;
  return raw;
}

export function validateAiInput(body: unknown, opts: { answersToo: boolean }): { ok: true; value: AiInput } | { ok: false; field: string } {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return { ok: false, field: 'body' };
  const b = body as Record<string, unknown>;
  const baseUrl = normalizeBaseUrl(b.baseUrl);
  if (baseUrl === null) return { ok: false, field: 'baseUrl' };
  if (typeof b.model !== 'string' || !MODEL_RE.test(b.model)) return { ok: false, field: 'model' };
  let apiKey: string | undefined;
  if (b.apiKey !== undefined) {
    if (typeof b.apiKey !== 'string' || b.apiKey.length > 500 || /\s/.test(b.apiKey)) return { ok: false, field: 'apiKey' };
    apiKey = b.apiKey;
  }
  let answersToo = false;
  if (opts.answersToo) {
    if (typeof b.answersToo !== 'boolean') return { ok: false, field: 'answersToo' };
    answersToo = b.answersToo;
  }
  return { ok: true, value: { baseUrl, model: b.model, apiKey, answersToo } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Читает `config.json` с диска как объект. Тексты ошибок фиксированные: сообщение парсера может содержать куски файла с ключом. */
function readConfigObject(file: string): Record<string, unknown> {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    throw new Error('config.json could not be read');
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('config.json is not valid JSON');
  }
  if (!isRecord(raw)) throw new Error('config.json is not a JSON object');
  return raw;
}

function savedProcessing(raw: Record<string, unknown>): { baseUrl: string; apiKey: string } {
  const p = isRecord(raw.ai) && isRecord(raw.ai.processing) ? raw.ai.processing : {};
  return { baseUrl: typeof p.baseUrl === 'string' ? p.baseUrl : '', apiKey: typeof p.apiKey === 'string' ? p.apiKey : '' };
}

/** Ключ нельзя неявно отправить на другой адрес: без нового ключа менять адрес нельзя. */
export function keyRequired(input: AiInput, savedBaseUrl: string): boolean {
  return input.apiKey === undefined && input.baseUrl !== savedBaseUrl;
}

/** Пишет адрес, модель и ключ в `config.json` (перечитав его с диска) и после успешной записи обновляет `config` в памяти. */
export function saveAiSettings(s: Services, input: AiInput): { ok: true } | { ok: false; error: 'key_required' } {
  const file = s.configFile;
  if (file === null) throw new Error('no config file');
  const raw = readConfigObject(file);
  const saved = savedProcessing(raw);
  if (keyRequired(input, saved.baseUrl)) return { ok: false, error: 'key_required' };

  // Без нового ключа остаётся ключ с диска (память могла разойтись с файлом).
  const apiKey = input.apiKey ?? saved.apiKey;
  // Ключ — в секреты логгера до записи и до любого запроса с ним.
  getLogger().addSecret(apiKey);

  const ai = isRecord(raw.ai) ? raw.ai : (raw.ai = {});
  const apply = (name: 'processing' | 'answers'): void => {
    const block = isRecord(ai[name]) ? (ai[name] as Record<string, unknown>) : (ai[name] = {});
    Object.assign(block, { baseUrl: input.baseUrl, model: input.model, apiKey });
  };
  apply('processing');
  if (input.answersToo) apply('answers');
  writeConfigFile(file, raw);

  Object.assign(s.config.ai.processing, { baseUrl: input.baseUrl, model: input.model, apiKey });
  if (input.answersToo) Object.assign(s.config.ai.answers, { baseUrl: input.baseUrl, model: input.model, apiKey });
  logInfo(`AI settings saved (model ${input.model}; ${input.answersToo ? 'answers too' : 'answers unchanged'})`);
  return { ok: true };
}

function reasonFor(err: unknown): CheckReason {
  if (err instanceof AiHttpError) {
    if (err.status === 401 || err.status === 403) return 'key_rejected';
    if (err.status === 404) return 'model_not_found';
    if ((err.status === 400 || err.status === 422) && /model/i.test(err.message)) return 'model_not_found';
    if (err.status === 429 || err.status >= 500) return 'unreachable';
    return 'bad_response';
  }
  if (err instanceof AiNetworkError) {
    return err.message === ru.aiNotJson || err.message === en.aiNotJson ? 'bad_response' : 'unreachable';
  }
  return 'unreachable';
}

/** Проверка без сохранения: один короткий запрос без данных пользователя. Без `apiKey` берётся сохранённый (только для сохранённого адреса). */
export async function checkAi(s: Services, input: AiInput): Promise<CheckResult | { ok: false; reason: 'key_required' }> {
  let savedKey = s.config.ai.processing.apiKey;
  let savedUrl = s.config.ai.processing.baseUrl;
  if (s.configFile !== null) {
    try {
      const saved = savedProcessing(readConfigObject(s.configFile));
      savedKey = saved.apiKey;
      savedUrl = saved.baseUrl;
    } catch {
      /* файл не читается — берём память */
    }
  }
  const apiKey = input.apiKey ?? savedKey;
  if (apiKey.trim() === '') return { ok: false, reason: 'no_key' };
  if (keyRequired(input, savedUrl)) return { ok: false, reason: 'key_required' };
  getLogger().addSecret(apiKey);
  try {
    const res = await s.gateway.probe({ baseUrl: input.baseUrl, model: input.model, apiKey }, CHECK_TIMEOUT_MS);
    if (res.content === null && res.finishReason === null) return { ok: false, reason: 'bad_response' };
    return { ok: true };
  } catch (err) {
    const reason = reasonFor(err);
    // Текст ошибки провайдера в лог не идёт: только причина и статус.
    logWarn(`AI check failed: ${reason}${err instanceof AiHttpError ? ` (HTTP ${err.status})` : ''}`);
    return { ok: false, reason };
  }
}
