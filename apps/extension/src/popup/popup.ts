import type { BackgroundMessage, SaveResult } from '../background/messages';
import { LANGUAGE_KEY, getLang, initLanguage, setLang, translateDocument } from '../i18n';
import type { Lang } from '@workdesk/shared';
import { pageLine, popupView, type Phase } from './view';

/**
 * Окошко кнопки и клавиши. При загрузке, до отрисовки, берёт активную вкладку и просит фон сохранить её:
 * захват делает фон, окошко может закрыться в любой момент. Поля уходят фону сразу (только тронутые),
 * фон придерживает их, пока не дойдёт сама закладка.
 */

export type PopupEnv = {
  doc: Document;
  activeTab(): Promise<{ id?: number; windowId?: number; title?: string; url?: string } | undefined>;
  send(message: BackgroundMessage): Promise<unknown>;
  openTab(url: string): Promise<unknown>;
  openOptions(): Promise<unknown>;
  close(): void;
  randomId(): string;
  /** Язык плагина (из `storage.local` или языка Firefox). Без него остаётся текущий. */
  language?(): Promise<Lang>;
  /** Вызвать, когда язык в хранилище сменился (фон получил его из ответа сервера). Возвращает отписку. */
  onLanguageChange?(listener: () => void): void;
};

function isSaveResult(value: unknown): value is SaveResult {
  return typeof value === 'object' && value !== null && typeof (value as SaveResult).outcome === 'string';
}

export async function startPopup(env: PopupEnv): Promise<void> {
  const $ = <T extends HTMLElement>(id: string): T => {
    const el = env.doc.getElementById(id);
    if (!el) throw new Error(`no #${id}`);
    return el as T;
  };

  if (env.language) setLang(await env.language());
  translateDocument(env.doc);
  const tab = await env.activeTab();
  const pageText = pageLine(tab?.title, tab?.url);
  const captureId = env.randomId();
  let saving: Promise<unknown> | null = null;
  if (tab?.id !== undefined && tab.windowId !== undefined) {
    saving = env.send({ type: 'save', tabId: tab.id, windowId: tab.windowId, captureId });
  }

  const status = $<HTMLDivElement>('status');
  const statusIcon = $<HTMLSpanElement>('status-icon');
  const statusText = $<HTMLSpanElement>('status-text');
  const page = $<HTMLDivElement>('page');
  const note = $<HTMLDivElement>('note');
  const since = $<HTMLDivElement>('since');
  const comments = $<HTMLDivElement>('comments');
  const why = $<HTMLTextAreaElement>('why');
  const whyField = $<HTMLLabelElement>('why-field');
  const readLater = $<HTMLInputElement>('read-later');
  const readLaterField = $<HTMLLabelElement>('read-later-field');
  const open = $<HTMLAnchorElement>('open');
  const update = $<HTMLButtonElement>('update');
  const settings = $<HTMLButtonElement>('settings');

  let result: SaveResult | null = null;
  let phase: Phase = 'saving';
  const touched = { why: false, readLater: false };

  const render = (): void => {
    const v = popupView(result, phase);
    statusText.textContent = v.status;
    status.dataset.tone = v.tone;
    statusIcon.textContent = v.icon ?? '';
    statusIcon.hidden = v.icon === null;
    page.textContent = pageText ?? '';
    page.hidden = pageText === null || v.hidePage;
    note.textContent = v.note ?? '';
    note.hidden = !v.note;
    since.textContent = v.since ?? '';
    since.hidden = !v.since;
    comments.textContent = v.comments ?? '';
    comments.hidden = !v.comments;
    why.hidden = !v.showFields;
    whyField.hidden = !v.showFields;
    readLater.hidden = !v.showFields;
    readLaterField.hidden = !v.showFields;
    why.disabled = !v.fieldsEnabled;
    readLater.disabled = !v.fieldsEnabled;
    update.hidden = !v.showUpdate;
    settings.hidden = !v.showSettings;
    open.hidden = !v.openUrl;
    open.dataset.url = v.openUrl ?? '';
  };

  /** После первой отрисовки — в «Зачем?»; если поля скрыты — на «Открыть настройки». */
  const focusFirst = (): void => {
    if (!why.hidden) why.focus();
    else if (!settings.hidden) settings.focus();
  };

  const meta = (fields: { why?: string | null; readLater?: boolean }): Promise<unknown> =>
    env.send({ type: 'meta', captureId, ...fields }).catch(() => undefined);

  // Каждое изменение — сразу в фон: окошко может исчезнуть в любой момент. Паузу перед сервером держит фон.
  let whySent: Promise<unknown> = Promise.resolve();

  why.addEventListener('input', () => {
    touched.why = true;
    whySent = meta({ why: why.value });
  });
  // Enter: значение уже ушло с последним изменением — закрыть, когда фон его принял.
  why.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    void whySent.finally(() => env.close());
  });
  readLater.addEventListener('change', () => {
    touched.readLater = true;
    void meta({ readLater: readLater.checked });
  });
  update.addEventListener('click', () => {
    phase = 'updating';
    render();
    void env
      .send({ type: 'replace', captureId })
      .then((reply) => {
        if (isSaveResult(reply)) result = { ...reply, stored: undefined };
      })
      .catch(() => {
        result = { outcome: 'error', captureId, recordId: null, serverUrl: null, reason: 'failed' };
      })
      .finally(() => {
        phase = 'done';
        render();
      });
  });
  settings.addEventListener('click', () => void env.openOptions().finally(() => env.close()));
  open.addEventListener('click', (event) => {
    event.preventDefault();
    const url = open.dataset.url;
    if (url) void env.openTab(url).finally(() => env.close());
  });

  // Язык мог смениться в приложении после того, как окошко прочитало его: ответ сервера на это сохранение
  // приходит позже. Перерисовываем текст, не трогая поля «Зачем?» и «Прочитать позже».
  const applyLanguage = async (): Promise<void> => {
    if (!env.language) return;
    const previous = getLang();
    const next = await env.language();
    if (next === previous) return;
    setLang(next);
    translateDocument(env.doc);
    render();
  };
  env.onLanguageChange?.(() => void applyLanguage());

  render();
  focusFirst();
  // Firefox порой отдаёт фокус окну окошка позже первой отрисовки, и фокус из focusFirst теряется.
  // Повторяем, когда окно получило фокус, и несколько раз в первые полсекунды — только если фокус ещё нигде.
  const refocus = (): void => {
    const active = env.doc.activeElement;
    if (!active || active === env.doc.body) focusFirst();
  };
  const win = env.doc.defaultView;
  win?.addEventListener('focus', refocus, { once: true });
  for (const ms of [50, 150, 400]) win?.setTimeout(refocus, ms);
  if (!saving) {
    result = { outcome: 'error', captureId, recordId: null, serverUrl: null, reason: 'restricted' };
  } else {
    try {
      const reply = await saving;
      result = isSaveResult(reply) ? reply : { outcome: 'error', captureId, recordId: null, serverUrl: null, reason: 'failed' };
    } catch {
      result = { outcome: 'error', captureId, recordId: null, serverUrl: null, reason: 'failed' };
    }
  }
  await applyLanguage();
  // Текущие значения записи — только в нетронутые поля.
  if (!touched.why && typeof result.why === 'string') why.value = result.why;
  if (!touched.readLater && typeof result.readLater === 'boolean') readLater.checked = result.readLater;
  phase = 'done';
  render();
  // Фокус переносим, только если он был на скрытом теперь поле (или нигде): иначе не уводим его, например, с «Прочитать позже».
  const active = env.doc.activeElement as HTMLElement | null;
  if (!active || active === env.doc.body || active.hidden || active.closest('[hidden]')) focusFirst();
}

if (typeof browser !== 'undefined' && document.getElementById('status')) {
  void startPopup({
    doc: document,
    activeTab: async () => (await browser.tabs.query({ active: true, currentWindow: true }))[0],
    send: (message) => browser.runtime.sendMessage(message),
    openTab: (url) => browser.tabs.create({ url }),
    openOptions: () => browser.runtime.openOptionsPage(),
    close: () => window.close(),
    randomId: () => crypto.randomUUID(),
    language: () => initLanguage(browser.storage.local, () => browser.i18n.getUILanguage()),
    onLanguageChange: (listener) =>
      browser.storage.onChanged.addListener((changes, area) => {
        if (area === 'local' && LANGUAGE_KEY in changes) listener();
      }),
  });
}
