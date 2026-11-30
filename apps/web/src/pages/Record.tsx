import { useEffect, useRef, useState } from 'react';
import type { FullRecord } from '@workdesk/shared';
import { deleteRecord, fetchRecord, patchRecord } from '../api';
import { clearAnswer } from '../ask';
import { AiBlock, Tags } from '../components/AiBlock';
import { BackLink, useEscapeBack } from '../components/Link';
import { HomeLogo } from '../components/HomeLogo';
import { Menu } from '../components/Menu';
import { SavedText } from '../components/SavedText';
import { Similar } from '../components/Similar';
import { TypeControl } from '../components/TypeControl';
import { collapsesText, countWords, formatDate, pageTextLabel, recordMeta, safeHref, wordCountLabel } from '../format';
import { m } from '../i18n';
import { navigate } from '../router';
import { Note } from './Note';

type FieldState = 'idle' | 'saving' | 'saved' | 'error';
const fieldText = (state: FieldState): string => ({ idle: '', saving: m().record.fieldSaving, saved: m().record.fieldSaved, error: m().record.fieldError })[state];

/** «Зачем» в карточке: пустое — видимое поле, заполненное — текст на маркере; Enter и потеря фокуса сохраняют. */
function WhyField({ id, initial, onSaved }: { id: string; initial: string | null; onSaved(why: string | null): void }) {
  const [value, setValue] = useState(initial ?? '');
  const [editing, setEditing] = useState(false);
  const [state, setState] = useState<FieldState>('idle');
  const sent = useRef(initial ?? '');
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (editing) input.current?.focus();
  }, [editing]);

  const commit = () => {
    const next = value.trim();
    if (next === sent.current) {
      setEditing(false);
      return;
    }
    sent.current = next;
    setState('saving');
    patchRecord(id, { why: next === '' ? null : next })
      .then((r) => {
        sent.current = r.why ?? '';
        setValue(r.why ?? '');
        setState('saved');
        setEditing(false);
        onSaved(r.why);
      })
      .catch(() => {
        sent.current = initial ?? '';
        setState('error');
      });
  };

  if (!editing) {
    return (
      <div className="why-row">
        {sent.current ? (
          <button
            type="button"
            className="why why-filled"
            onClick={() => {
              setValue(sent.current);
              setState('idle');
              setEditing(true);
            }}
          >
            {m().record.whyFilled(sent.current)}
          </button>
        ) : (
          <button
            type="button"
            className="why-add"
            onClick={() => {
              setValue(sent.current);
              setState('idle');
              setEditing(true);
            }}
          >
            {m().record.whyAdd}
          </button>
        )}
        <span className="field-status" data-status={state}>
          {fieldText(state)}
        </span>
      </div>
    );
  }

  return (
    <div className="why why-edit">
      <span className="why-label">{m().record.whyLabel}</span>
      <input
        ref={input}
        className="why-input"
        value={value}
        maxLength={1000}
        placeholder={m().record.whyPlaceholder}
        onChange={(e) => {
          setValue(e.target.value);
          setState('idle');
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            e.currentTarget.blur();
          }
        }}
        onBlur={commit}
      />
      <span className="field-status" data-status={state}>
        {fieldText(state)}
      </span>
    </div>
  );
}

const POLL_MS = 5000;

type State = { status: 'loading' } | { status: 'ready'; record: FullRecord } | { status: 'missing' } | { status: 'error' };

export function Record({ id }: { id: string }) {
  const [state, setState] = useState<State>({ status: 'loading' });
  const [bigThumb, setBigThumb] = useState(false);
  const [laterSaving, setLaterSaving] = useState(false);
  const [laterError, setLaterError] = useState(false);
  /** Раскрыт ли свёрнутый по типу текст; null — ещё не трогали. */
  const [textOpen, setTextOpen] = useState<boolean | null>(null);
  const thumbButton = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const refocusThumb = useRef(false);

  // Крупная миниатюра — диалог: фокус на «×», Esc и фон закрывают, фокус возвращается на кнопку.
  useEffect(() => {
    if (!bigThumb) {
      if (refocusThumb.current) {
        refocusThumb.current = false;
        thumbButton.current?.focus();
      }
      return;
    }
    closeButton.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Tab') {
        // В диалоге единственный элемент — «×»: Tab и Shift+Tab не уводят фокус на страницу под ним.
        event.preventDefault();
        closeButton.current?.focus();
        return;
      }
      if (event.key !== 'Escape') return;
      event.preventDefault();
      refocusThumb.current = true;
      setBigThumb(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [bigThumb]);

  const recordType = state.status === 'ready' ? state.record.type : null;
  const recordId = state.status === 'ready' ? state.record.id : null;
  // Смена типа сразу меняет поведение текста: у статьи он развёрнут, у сервиса снова свёрнут.
  useEffect(() => {
    setTextOpen(null);
  }, [recordType, recordId]);

  useEscapeBack(bigThumb);

  useEffect(() => {
    const controller = new AbortController();
    fetchRecord(id, controller.signal)
      .then((record) => setState({ status: 'ready', record }))
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setState({ status: String(err).includes('404') ? 'missing' : 'error' });
      });
    return () => controller.abort();
  }, [id]);

  // Пока идёт обработка — перечитываем запись раз в 5 секунд: пересказ появится без перезагрузки.
  const pending = state.status === 'ready' && state.record.processing === 'pending';
  useEffect(() => {
    if (!pending) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      fetchRecord(id, controller.signal)
        .then((record) => setState((s) => (s.status === 'ready' ? { status: 'ready', record: { ...record, why: s.record.why, readLater: s.record.readLater } } : s)))
        .catch(() => undefined);
    }, POLL_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [id, pending, state]);

  if (state.status === 'loading') return <main><div className="top page-top"><HomeLogo /></div><BackLink /></main>;
  if (state.status === 'missing') return <main><div className="top page-top"><HomeLogo /></div><BackLink /><p className="hint">{m().record.notFound}</p></main>;
  if (state.status === 'error') return <main><div className="top page-top"><HomeLogo /></div><BackLink /><p className="hint">{m().common.serverUnavailable}</p></main>;

  const r = state.record;
  if (r.kind === 'note') return <Note initial={r} />;
  const update = (change: Partial<FullRecord>) => setState((s) => (s.status === 'ready' ? { status: 'ready', record: { ...s.record, ...change } } : s));
  const href = safeHref(r.url);
  const site = r.card.siteName || r.host;
  const published = formatDate(r.card.publishedAt);
  const refreshed = formatDate(r.refreshedAt);
  const meta = [site, published ? m().record.metaPublished(published) : '', m().record.metaSaved(formatDate(r.createdAt)), refreshed ? m().record.metaRefreshed(refreshed) : ''].filter(Boolean).join(' · ');
  // Статусы карточки — словами в конце мета; «прочитать позже» показывает переключатель, а не мета.
  const statuses = recordMeta({ ...r, readLater: false, discussion: null }, '').filter((part) => part.status === true);
  const collapsible = collapsesText(r.type);
  const words = countWords(r.text);
  const expanded = !collapsible || textOpen === true;
  const textLabel = pageTextLabel(r);

  const toggleReadLater = () => {
    if (laterSaving) return;
    const next = !r.readLater;
    setLaterSaving(true);
    setLaterError(false);
    patchRecord(r.id, { readLater: next })
      .then((x) => update({ readLater: x.readLater }))
      .catch(() => setLaterError(true))
      .finally(() => setLaterSaving(false));
  };

  const closeThumb = () => {
    refocusThumb.current = true;
    setBigThumb(false);
  };

  const onDelete = () => {
    if (!window.confirm(m().record.deleteConfirm)) return;
    deleteRecord(r.id)
      .then(() => {
        clearAnswer();
        navigate('/');
      })
      .catch(() => setState({ status: 'error' }));
  };

  return (
    <main className="record">
      <div className="top page-top">
        <HomeLogo />
      </div>
      <BackLink />
      <div className="record-layout">
        <div className="record-intro">
          <h1>{r.title}</h1>
          <p className="record-meta">
            {meta}
            {statuses.map((part) => (
              <span key={part.text}>
                {' · '}
                <span className={part.danger ? 'meta-danger' : undefined}>{part.text}</span>
              </span>
            ))}
          </p>
          <div className="record-actions">
            {href ? (
              <a className="record-original" href={href} target="_blank" rel="noopener noreferrer">
                {m().record.openOriginal}
              </a>
            ) : null}
            <button type="button" className="read-later" aria-pressed={r.readLater} disabled={laterSaving} onClick={toggleReadLater}>
              {r.readLater ? m().common.readLaterOn : m().common.readLater}
            </button>
            <Menu items={[{ label: m().common.delete, danger: true, onSelect: onDelete }]} />
            {laterError ? <span className="read-later-error problem">{m().record.laterError}</span> : null}
          </div>
          <WhyField id={r.id} initial={r.why} onSaved={(why) => update({ why })} />
          <AiBlock record={r} showTags={false} />
          {r.cardOnly ? <p className="hint">{m().record.cardOnlyHint}</p> : null}
        </div>
        <aside className="record-side" aria-label={m().record.sideLabel}>
          <TypeControl record={r} onChange={(change) => update({ type: change.type, typeSource: change.typeSource, processing: change.processing })} />
          <Tags tags={r.tags} />
          {r.thumbUrl ? (
            <button ref={thumbButton} type="button" className="shot-toggle" aria-expanded={bigThumb} onClick={() => setBigThumb(true)}>
              <img className="shot" src={r.thumbUrl} alt={m().common.thumbAlt} />
            </button>
          ) : null}
          {bigThumb && r.thumbUrl ? (
            <div
              className="thumb-dialog"
              role="dialog"
              aria-modal="true"
              aria-label={m().common.thumbAlt}
              onClick={(e) => {
                if (e.target === e.currentTarget) closeThumb();
              }}
            >
              <button ref={closeButton} type="button" className="thumb-close" aria-label={m().common.close} onClick={closeThumb}>
                ×
              </button>
              <img className="thumb-dialog-image" src={r.thumbUrl} alt={m().common.thumbAlt} />
            </div>
          ) : null}
          <Similar recordId={r.id} />
        </aside>
        {textLabel ? <p className="text-label">{textLabel}</p> : null}
        {!r.cardOnly && collapsible && words > 0 ? (
          <button type="button" className="text-toggle" aria-expanded={expanded} onClick={() => setTextOpen(!expanded)}>
            {expanded ? m().record.hideText : m().record.showText(wordCountLabel(words))}
          </button>
        ) : null}
        {!r.cardOnly && expanded ? (
          <article className="text">
            <SavedText text={r.text} blocks={r.blocks} />
          </article>
        ) : null}
      </div>
    </main>
  );
}
