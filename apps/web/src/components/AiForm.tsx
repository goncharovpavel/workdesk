import { useState } from 'react';
import { HttpError, checkAiSettings, saveAiSettings, type AiSettings } from '../api';
import { aiCheckText, aiFieldError, aiKeyRequiredText, aiPayload, initialAiForm, type AiFormValues } from '../ai-settings';
import { m } from '../i18n';

/** Форма AI в «Настройках → Обработка»: адрес, модель, ключ. Ключ после сохранения очищается и обратно не приходит. */
export function AiForm({ settings, onSaved }: { settings: AiSettings; onSaved(next: AiSettings): void }) {
  const [form, setForm] = useState<AiFormValues>(() => initialAiForm(settings));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; problem: boolean } | null>(null);
  const s = m().settings;
  const set = (patch: Partial<AiFormValues>) => setForm((f) => ({ ...f, ...patch }));

  const failure = (err: unknown, fallback: string) => {
    const payload = err instanceof HttpError ? (err.payload as { field?: unknown; error?: unknown } | undefined) : undefined;
    const keyRequired = payload?.error === 'key_required';
    setMessage({ text: keyRequired ? aiKeyRequiredText() : err instanceof HttpError && err.status === 400 ? aiFieldError(payload?.field) : fallback, problem: true });
  };

  const check = () => {
    setBusy(true);
    setMessage({ text: s.aiChecking, problem: false });
    checkAiSettings(aiPayload(form))
      .then((r) => setMessage({ text: aiCheckText(r), problem: !r.ok }))
      .catch((err: unknown) => failure(err, s.aiCheckFailed))
      .finally(() => setBusy(false));
  };

  const save = (body: Record<string, unknown>, done: string) => {
    setBusy(true);
    saveAiSettings(body)
      .then((next) => {
        set({ apiKey: '' });
        setMessage({ text: done, problem: false });
        onSaved(next);
      })
      .catch((err: unknown) => failure(err, s.aiSaveFailed))
      .finally(() => setBusy(false));
  };

  const removeKey = () => {
    if (!window.confirm(s.aiRemoveConfirm)) return;
    save({ ...aiPayload({ ...form, apiKey: '' }, { answersToo: form.answersToo }), apiKey: '' }, s.aiKeyRemoved);
  };

  return (
    <form
      className="ai-form"
      onSubmit={(e) => {
        e.preventDefault();
        save(aiPayload(form, { answersToo: form.answersToo }), s.aiSaved);
      }}
    >
      <label className="ai-field">
        <span>{s.aiUrlLabel}</span>
        <input className="ai-input ai-url" value={form.baseUrl} maxLength={300} autoComplete="off" spellCheck={false} onChange={(e) => set({ baseUrl: e.target.value })} />
      </label>
      <label className="ai-field">
        <span>{s.aiModelLabel}</span>
        <input className="ai-input ai-model" value={form.model} maxLength={100} autoComplete="off" spellCheck={false} onChange={(e) => set({ model: e.target.value })} />
      </label>
      <label className="ai-field">
        <span>{s.aiKeyLabel}</span>
        <input
          className="ai-input ai-key"
          type="password"
          value={form.apiKey}
          maxLength={500}
          autoComplete="off"
          spellCheck={false}
          placeholder={settings.keySet ? s.aiKeyPlaceholderSet : ''}
          onChange={(e) => set({ apiKey: e.target.value })}
        />
      </label>
      <label className="ai-answers">
        <input type="checkbox" className="ai-answers-too" checked={form.answersToo} onChange={(e) => set({ answersToo: e.target.checked })} /> {s.aiAnswersToo}
      </label>
      <div className="rule-actions ai-actions">
        <button type="button" className="ai-check rule-add-button" disabled={busy} onClick={check}>
          {s.aiCheck}
        </button>
        <button type="submit" className="ai-save rule-add-button rule-save" disabled={busy}>
          {s.aiSave}
        </button>
        {settings.keySet ? (
          <button type="button" className="ai-remove-key link-button" disabled={busy} onClick={removeKey}>
            {s.aiRemoveKey}
          </button>
        ) : null}
      </div>
      {message ? (
        <p className={message.problem ? 'hint problem ai-message' : 'hint ai-message'} role="status">
          {message.text}
        </p>
      ) : null}
      <p className="hint">{s.aiHint}</p>
    </form>
  );
}
