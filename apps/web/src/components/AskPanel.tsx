import { useCallback, useEffect, useRef, useState } from 'react';
import type { AskSource, RecordFilter } from '@workdesk/shared';
import {
  askConnectionLost,
  askFtsNotice,
  askNotFound,
  askTruncated,
  INITIAL_ASK_STATE,
  answerCopyText,
  answerParts,
  applyEventFor,
  askErrorText,
  askSourcesView,
  askPanelView,
  askStateLabel,
  beginAnswer,
  cachedAnswerFor,
  citationOrder,
  inlineCode,
  clearAnswer,
  isAnswerActive,
  readAskStream,
  rememberAnswer,
  savedAnswer,
  type AskState,
} from '../ask';
import { answerBlocks, moreSourcesText } from '../format';
import { m } from '../i18n';
import { Link } from './Link';

/** Блок ответа «Спросить AI»: вопрос, состояние, текст по мере прихода, ссылки и источники. */

function Cited({ part, shown }: { part: ReturnType<typeof answerParts>[number]; shown: Map<number, number> }) {
  if (part.type === 'text') return <>{inlineCode(part.text).map((t, i) => (t.code ? <code key={i}>{t.text}</code> : t.text))}</>;
  return (
    <Link to={`/r/${part.recordId}`} className="cite" title={part.title} dataN={part.n}>
      {shown.get(part.n) ?? part.n}
    </Link>
  );
}

function SourceList({ sources, cited, title, shown }: { sources: AskSource[]; cited: number[]; title: string; shown: Map<number, number> }) {
  const [expanded, setExpanded] = useState(false);
  const number = (s: AskSource): number => shown.get(s.n) ?? s.n;
  const citedSources = sources.filter((s) => cited.includes(s.n)).sort((a, b) => number(a) - number(b));
  const otherSources = sources.filter((s) => !cited.includes(s.n)).sort((a, b) => number(a) - number(b));
  const hidden = citedSources.length > 0 ? otherSources.length : 0;
  const list = hidden > 0 && !expanded ? citedSources : [...citedSources, ...otherSources];
  if (sources.length === 0) return null;
  return (
    <div className="ask-sources-block">
      <div className="ask-sources-title">{title}</div>
      <ul className="ask-sources">
        {list.map((s) => (
          <li key={s.n} className={cited.includes(s.n) ? 'ask-source cited' : 'ask-source'} data-n={s.n} data-shown={number(s)}>
            <span className="ask-source-n">[{number(s)}]</span> <Link to={`/r/${s.recordId}`} dataN={s.n}>{s.title}</Link>
            {s.host ? <span className="ask-source-host"> · {s.host}</span> : null}
          </li>
        ))}
      </ul>
      {hidden > 0 && !expanded ? (
        <button type="button" className="ask-more-sources" onClick={() => setExpanded(true)}>
          {moreSourcesText(hidden)}
        </button>
      ) : null}
    </div>
  );
}

function copyFallback(text: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.append(area);
    area.select();
    try {
      document.execCommand('copy') ? resolve() : reject(new Error('copy failed'));
    } catch (err) {
      reject(err);
    } finally {
      area.remove();
    }
  });
}

async function copyText(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      /* нет разрешения — ниже запасной путь */
    }
  }
  return copyFallback(text);
}

export function AskPanel({
  question,
  start,
  filter,
  onVisibleChange,
  onRun,
}: {
  question: string;
  start: number;
  filter: RecordFilter;
  /** Виден ли блок: на главной от этого зависит, показывать ли превью записи справа. */
  onVisibleChange?: (visible: boolean) => void;
  /** Начался запрос ответа — с кнопки, «Повторить» или «Спросить ещё раз» (главная сворачивает выдачу). */
  onRun?: () => void;
}) {
  const [state, setState] = useState<AskState>(() => cachedAnswerFor(savedAnswer(), question)?.answer ?? INITIAL_ASK_STATE);
  const [copied, setCopied] = useState(false);
  const stateRef = useRef(state);
  stateRef.current = state;
  const questionRef = useRef(question);
  questionRef.current = question;
  const controller = useRef<AbortController | null>(null);
  const request = useRef(0);
  const copyTimer = useRef<number | null>(null);

  const run = useCallback(
    (text: string) => {
      const q = text.trim();
      if (q === '') return;
      controller.current?.abort();
      const current = new AbortController();
      controller.current = current;
      const id = ++request.current;
      const live = () => id === request.current && !current.signal.aborted;
      setCopied(false);
      onRun?.();
      // Новый вопрос сразу стирает прежний кэш: старый ответ не вернётся при возврате.
      setState(beginAnswer(q, filter));
      fetch('/api/ask', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/x-ndjson' },
        body: JSON.stringify({ question: q }),
        signal: current.signal,
      })
        .then(async (res) => {
          if (!res.ok) {
            const body: unknown = await res.json().catch(() => null);
            if (live()) setState((s) => ({ ...s, phase: 'error', error: askErrorText(res.status, body) }));
            return;
          }
          if (!res.body) throw new Error('no response body');
          const end = await readAskStream(res.body, (event) => {
            if (live()) setState((s) => applyEventFor(s, event, id, request.current));
          });
          if (live() && end === 'lost') {
            setState((s) => (s.phase === 'done' || s.phase === 'error' ? s : { ...s, phase: 'error', error: askConnectionLost() }));
          }
        })
        .catch(() => {
          if (live()) setState((s) => ({ ...s, phase: 'error', error: m().common.serverUnavailable }));
        });
    },
    [filter, onRun],
  );

  useEffect(() => {
    if (start > 0) run(question);
    // Новый вопрос запускается только нажатием кнопки, не при наборе текста.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [start]);

  // Правка вопроса и смена фильтра ответ не прячут и поток не прерывают.
  // Пустое поле закрывает панель и забывает ответ из кэша.
  useEffect(() => {
    if (question.trim() !== '') return;
    controller.current?.abort();
    clearAnswer();
    if (stateRef.current.phase !== 'idle') setState(INITIAL_ASK_STATE);
  }, [question]);

  // Последний законченный ответ хранится вне компонента: возврат на главную не делает новый запрос.
  // Если поле уже очищено, ответ не сохраняем снова.
  useEffect(() => {
    if (questionRef.current.trim() === '') return;
    if (state.phase === 'done' || state.phase === 'error' || state.phase === 'stopped') rememberAnswer(state);
  }, [state]);

  const view = askPanelView(state, question);
  useEffect(() => {
    onVisibleChange?.(view.visible);
  }, [view.visible, onVisibleChange]);

  // Переход на карточку во время ответа размонтирует блок — поток обрывается, при возврате видно пришедшее.
  useEffect(
    () => () => {
      controller.current?.abort();
      const s = stateRef.current;
      if (isAnswerActive(s.phase)) rememberAnswer({ ...s, phase: 'stopped', interrupted: true });
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
    },
    [],
  );

  const stop = () => {
    controller.current?.abort();
    setState((s) => (isAnswerActive(s.phase) ? { ...s, phase: 'stopped' } : s));
  };

  const copy = () => {
    void copyText(answerCopyText(state, location.origin)).then(() => {
      setCopied(true);
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopied(false), 2000);
    });
  };

  const close = () => {
    controller.current?.abort();
    clearAnswer();
    setState(INITIAL_ASK_STATE);
  };

  if (!view.visible) return null;
  const active = isAnswerActive(state.phase);
  const status = askStateLabel(state.phase);
  const shown = state.notFound ? askNotFound() : state.answer;
  const blocks = answerBlocks(shown);
  const interrupted = state.phase === 'stopped' && state.interrupted;
  const sourcesView = askSourcesView(state.phase, state.sources);
  const order = citationOrder(state.answer, state.sources);

  return (
    <section className={view.stale ? 'ask-panel stale' : 'ask-panel'} data-phase={state.phase}>
      {state.mode === 'fts' ? <p className="hint mode-notice ask-fts">{askFtsNotice()}</p> : null}
      {status ? <p className="ask-state">{status}</p> : null}
      {view.stale ? (
        <p className="ask-stale">{m().ask.stale(state.question)}</p>
      ) : null}
      {state.error ? (
        <div className="ask-error">
          <p className="problem">{state.error}</p>
          <button type="button" className="ask-retry" onClick={() => run(state.question)}>
            {m().common.retry}
          </button>
        </div>
      ) : null}
      {!state.error && (state.answer !== '' || state.notFound) ? (
        <div className="ask-answer" data-not-found={state.notFound}>
          {blocks.map((block, i) =>
            block.type === 'p' ? (
              <p key={i}>
                {answerParts(block.text, state.sources).map((part, j) => (
                  <Cited key={j} part={part} shown={order} />
                ))}
              </p>
            ) : block.type === 'ul' ? (
              <ul key={i} className="ask-list">
                {block.items.map((item, j) => (
                  <li key={j}>
                    {answerParts(item, state.sources).map((part, k) => (
                      <Cited key={k} part={part} shown={order} />
                    ))}
                  </li>
                ))}
              </ul>
            ) : (
              <ol key={i} className="ask-list">
                {block.items.map((item, j) => (
                  <li key={j}>
                    {answerParts(item, state.sources).map((part, k) => (
                      <Cited key={k} part={part} shown={order} />
                    ))}
                  </li>
                ))}
              </ol>
            ),
          )}
        </div>
      ) : null}
      {state.truncated && !state.notFound ? <p className="ask-truncated">{askTruncated()}</p> : null}
      {interrupted ? <p className="ask-stopped">{m().ask.interrupted}</p> : null}
      {!interrupted && state.phase === 'stopped' ? <p className="ask-stopped">{m().ask.stopped}</p> : null}
      {interrupted ? (
        <button type="button" className="ask-retry" onClick={() => run(state.question)}>
          {m().ask.askAgain}
        </button>
      ) : null}
      {active ? (
        <button type="button" className="ask-stop" onClick={stop}>
          {m().ask.stop}
        </button>
      ) : null}
      {!active && !state.error ? (
        <div className="ask-actions">
          <button type="button" className="ask-copy" onClick={copy}>
            {copied ? m().ask.copied : m().ask.copy}
          </button>
          <button type="button" className="ask-close" onClick={close}>
            {m().common.close}
          </button>
        </div>
      ) : null}
      {/* Пока идёт ответ, список источников не показываем: только «Смотрю N записей». */}
      {sourcesView.looking ? <p className="ask-looking">{sourcesView.looking}</p> : null}
      {sourcesView.showSources ? (
        <SourceList sources={state.sources} cited={state.cited} title={state.notFound ? m().ask.sourcesViewed : m().ask.sources} shown={order} />
      ) : null}
    </section>
  );
}
