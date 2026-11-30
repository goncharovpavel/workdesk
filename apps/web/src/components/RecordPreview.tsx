import { useEffect, useRef, useState } from 'react';
import type { FullRecord } from '@workdesk/shared';
import { fetchRecord, patchRecord } from '../api';
import { cardDescription, listDate, listTags, recordMeta, safeHref, withoutTitleEcho } from '../format';
import { Tags } from './AiBlock';
import { Link } from './Link';
import { MetaParts } from './MetaParts';

/** Превью выбранной записи в правой колонке главной: заголовок-ссылка на карточку, действия (оригинал, прочитать позже), сведения, «Зачем», пересказ, теги и миниатюра. */

export type PreviewState = {
  status: 'idle' | 'loading' | 'ready' | 'error';
  id: string | null;
  record: FullRecord | null;
};

export const PREVIEW_HINT = '↑↓ — выбрать, Enter — открыть, Shift+Enter — оригинал, ⌘Enter — спросить AI';
export const PREVIEW_ERROR = 'Не удалось загрузить';
export const PREVIEW_SAVE_ERROR = 'Не сохранилось — повторите';

const nonEmpty = (value: string | null | undefined): string | null => (typeof value === 'string' && value.trim() !== '' ? value : null);

/**
 * Описание в превью: у заметки — `description` с сервера (как в строке списка), у закладки — пересказ AI
 * или описание карточки; если пусто — общий `summary`.
 */
export function previewDescription(r: Pick<FullRecord, 'kind' | 'description' | 'summary' | 'ai' | 'card'>): string | null {
  if (r.kind === 'note') return nonEmpty(r.description) ?? nonEmpty(r.summary);
  return nonEmpty(cardDescription(r)?.text) ?? nonEmpty(r.summary);
}

/**
 * Очередь загрузки превью: задержка ~120 мс при быстром листании, отмена предыдущего запроса,
 * результат применяется только для последнего выбора.
 */
export class PreviewLoader {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private controller: AbortController | null = null;
  private seq = 0;

  constructor(
    private readonly load: (id: string, signal: AbortSignal) => Promise<FullRecord>,
    private readonly onState: (state: PreviewState) => void,
    private readonly delayMs = 120,
  ) {}

  select(id: string | null): void {
    this.cancel();
    const seq = ++this.seq;
    if (id === null) {
      this.onState({ status: 'idle', id: null, record: null });
      return;
    }
    this.onState({ status: 'loading', id, record: null });
    this.timer = setTimeout(() => {
      this.timer = null;
      const controller = new AbortController();
      this.controller = controller;
      this.load(id, controller.signal)
        .then((record) => {
          if (seq === this.seq) this.onState({ status: 'ready', id, record });
        })
        .catch(() => {
          if (seq === this.seq && !controller.signal.aborted) this.onState({ status: 'error', id, record: null });
        });
    }, this.delayMs);
  }

  dispose(): void {
    this.cancel();
    this.seq++;
  }

  private cancel(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.controller?.abort();
    this.controller = null;
  }
}

export function RecordPreview({ id, onReadLaterChange }: { id: string | null; onReadLaterChange?: (id: string, readLater: boolean) => void }) {
  const [state, setState] = useState<PreviewState>({ status: 'idle', id: null, record: null });
  // Запрос и ошибка отметки — по ID записи: ответ по прежней записи не трогает кнопку текущей.
  const [saving, setSaving] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const loader = useRef<PreviewLoader | null>(null);
  if (loader.current === null) loader.current = new PreviewLoader(fetchRecord, setState);

  useEffect(() => {
    loader.current!.select(id);
  }, [id]);

  useEffect(
    () => () => {
      loader.current?.dispose();
    },
    [],
  );

  if (id === null) {
    return (
      <div className="record-preview preview-empty">
        <p className="preview-hint">{PREVIEW_HINT}</p>
      </div>
    );
  }
  // Пока загрузка относится к другой записи, прошлое превью не показываем даже на один кадр.
  if (state.id !== id) {
    return <div className="record-preview preview-loading" aria-busy="true" />;
  }
  if (state.status === 'error') {
    return (
      <div className="record-preview preview-empty">
        <p className="preview-state">{PREVIEW_ERROR}</p>
      </div>
    );
  }
  if (state.record === null || state.status !== 'ready') {
    return <div className="record-preview preview-loading" aria-busy="true" />;
  }

  const r = state.record;
  const description = previewDescription(r);
  const href = safeHref(r.url);
  const meta = recordMeta(r, listDate(r.createdAt, new Date(), { grouped: false }), { discussion: true });
  const toggleReadLater = () => {
    if (saving === r.id) return;
    const next = !r.readLater;
    setSaving(r.id);
    setSaveError((current) => (current === r.id ? null : current));
    patchRecord(r.id, { readLater: next })
      .then(() => {
        setState((s) => (s.record?.id === r.id ? { ...s, record: { ...s.record, readLater: next } } : s));
        onReadLaterChange?.(r.id, next);
      })
      .catch(() => setSaveError(r.id))
      .finally(() => setSaving((current) => (current === r.id ? null : current)));
  };

  return (
    <div className="record-preview" data-record={r.id}>
      <h2 className="preview-title">
        <Link to={`/r/${r.id}`}>{r.title}</Link>
      </h2>
      <div className="preview-actions">
        {href ? (
          <a className="preview-original" href={href} target="_blank" rel="noopener noreferrer">
            Оригинал ↗
          </a>
        ) : null}
        <button type="button" className="preview-read-later" aria-pressed={r.readLater} disabled={saving === r.id} onClick={toggleReadLater}>
          {r.readLater ? '✓ Прочитать позже' : 'Прочитать позже'}
        </button>
      </div>
      {saveError === r.id ? <p className="problem preview-save-error">{PREVIEW_SAVE_ERROR}</p> : null}
      {meta.length > 0 ? (
        <div className="preview-meta">
          <MetaParts parts={meta} />
        </div>
      ) : null}
      {r.why ? <div className="preview-why">Зачем: {r.why}</div> : null}
      {description ? <p className="preview-summary">{withoutTitleEcho(r.title, description)}</p> : null}
      <Tags tags={listTags(r.tags)} />
      {r.thumbUrl ? <img className="preview-shot" src={r.thumbUrl} alt="Миниатюра страницы" /> : null}
    </div>
  );
}
