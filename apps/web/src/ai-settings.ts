import type { AiSettings } from './api';
import { m } from './i18n';

/** Форма AI в «Настройках»: чистые функции (тело запроса, начальные значения, тексты). */

export const DEFAULT_BASE_URL = 'https://api.deepseek.com';
export const DEFAULT_MODEL = 'deepseek-flash';

export type AiFormValues = { baseUrl: string; model: string; apiKey: string; answersToo: boolean };

export function initialAiForm(settings: AiSettings): AiFormValues {
  return {
    baseUrl: settings.baseUrl.trim() || DEFAULT_BASE_URL,
    model: settings.model.trim() || DEFAULT_MODEL,
    apiKey: '',
    answersToo: settings.answersSame,
  };
}

/** `apiKey` уходит только если поле заполнено; пустое поле оставляет прежний ключ. */
export function aiPayload(form: AiFormValues, extra: { answersToo?: boolean } = {}): Record<string, unknown> {
  const body: Record<string, unknown> = { baseUrl: form.baseUrl.trim(), model: form.model.trim() };
  if (form.apiKey !== '') body.apiKey = form.apiKey;
  if (extra.answersToo !== undefined) body.answersToo = extra.answersToo;
  return body;
}

export function aiCheckText(result: { ok: true } | { ok: false; reason: string }): string {
  const texts: Record<string, string> = m().settings.aiCheckResult;
  return (result.ok ? texts.ok : (texts[result.reason] ?? texts.bad_response)) ?? '';
}

/** Сообщение об ошибке 400 по полю. */
export function aiFieldError(field: unknown): string {
  const s = m().settings;
  if (field === 'baseUrl') return s.aiBadUrl;
  if (field === 'model') return s.aiBadModel;
  if (field === 'apiKey') return s.aiBadKey;
  return s.aiSaveFailed;
}

export function aiKeyRequiredText(): string {
  return m().settings.aiKeyRequired;
}
