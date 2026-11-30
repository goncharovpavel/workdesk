import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { FullRecord } from '@workdesk/shared';
import { KEEPALIVE_MAX_BYTES, createNote, deleteRecord, fetchRecord, patchNote, patchRecord } from '../api';
import { clearAnswer } from '../ask';
import { Autosave, type AutosaveStatus } from '../autosave';
import { Tags } from '../components/AiBlock';
import { BackLink, useEscapeBack } from '../components/Link';
import { HomeLogo } from '../components/HomeLogo';
import { Menu } from '../components/Menu';
import { Similar } from '../components/Similar';
import { EMPTY_NOTE_HINT, autosaveLabel, formatDate, isTabularText, noteHeading, privacyNotice, privateHint, safeHref, showsVisibleHeading } from '../format';
import { navigate, searchPath } from '../router';

/**
 * id заметки, созданной в открытом сейчас редакторе. После создания адрес меняется на `/r/:id`,
 * и App по этому id оставляет тот же редактор (без перезагрузки и потери ввода).
 */
let liveNoteId: string | null = null;
export const liveNote = (): string | null => liveNoteId;

const utf8 = new TextEncoder();
/** Как часто страница заметки спрашивает, готов ли пересказ AI. */
const AI_POLL_MS = 5_000;
export const NOTE_AI_PENDING_TEXT = 'Через минуту после последней правки текст уйдёт AI-провайдеру.';

/** Текст подсказки, где «AI-провайдеру» не рвётся по дефису (в обоих состояниях), без HTML из строки. */
function PrivateHint({ text }: { text: string }) {
  return (
    <>
      {text.split(/(AI-провайдеру\.?)/g).map((part, i) =>
        part.startsWith('AI-провайдеру') ? (
          <span key={i} className="nowrap">
            {part}
          </span>
        ) : (
          part
        ),
      )}
    </>
  );
}

/** Страница заметки: `/n/new` (initial = null) и `/r/:id` для заметки. */
export function Note({ initial }: { initial: FullRecord | null }) {
  const [text, setText] = useState(initial?.text ?? '');
  const [status, setStatus] = useState<AutosaveStatus>('idle');
  const [isPrivate, setIsPrivate] = useState(initial?.private ?? false);
  const [readLater, setReadLater] = useState(initial?.readLater ?? false);
  const [id, setId] = useState<string | null>(initial?.id ?? null);
  const [problem, setProblem] = useState<string | null>(null);
  /** Заголовок записи с сервера: у заметки из выделения он не зависит от правок текста и обновляется после AI. */
  const [recordTitle, setRecordTitle] = useState(initial?.title ?? null);
  /** Пересказ AI к текущему тексту: правка его прячет, новый подтягивается опросом. */
  const [ai, setAi] = useState(initial?.processing === 'done' ? (initial.ai ?? null) : null);
  /** Состояние AI-обработки с сервера: по нему видна строка «текст уйдёт AI-провайдеру». */
  const [processing, setProcessing] = useState(initial?.processing ?? 'off');
  /** Когда текст последний раз уходил AI; null — не уходил. */
  const [aiSentAt, setAiSentAt] = useState<string | null>(initial?.aiSentAt ?? null);
  /** Сервер подтвердил включение «Приватная», сделанное в этом редакторе: только тогда можно сказать «Успели». */
  const [privateConfirmed, setPrivateConfirmed] = useState(false);
  /** Номер последнего переключения: ответ на устаревшее переключение не учитывается. */
  const privateEpoch = useRef(0);
  const [edits, setEdits] = useState(0);
  /** Версия сохранённого текста: по ней список «Похожих» перезапрашивается после автосохранения. */
  const [savedVersion, setSavedVersion] = useState(0);
  useEscapeBack();
  const idRef = useRef<string | null>(initial?.id ?? null);
  const privateRef = useRef(initial?.private ?? false);
  const mounted = useRef(true);
  const saver = useRef<Autosave | null>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  /** Заметка из выделения: по умолчанию цитата, поле — после «Редактировать». */
  const [editing, setEditing] = useState(false);
  const editButton = useRef<HTMLButtonElement>(null);
  const returnToEdit = useRef(false);

  if (saver.current === null) {
    saver.current = new Autosave({
      initial: initial?.text ?? null,
      onStatus: (s) => {
        if (mounted.current) setStatus(s);
      },
      save: async (value) => {
        const existing = idRef.current;
        if (existing !== null) {
          await patchNote(existing, { text: value });
          if (mounted.current) setSavedVersion((n) => n + 1);
          return;
        }
        const sentPrivate = privateRef.current;
        const created = await createNote(value, sentPrivate);
        idRef.current = created.id;
        if (mounted.current) {
          liveNoteId = created.id;
          setId(created.id);
          setSavedVersion((n) => n + 1);
          navigate(`/r/${created.id}`, { replace: true });
        }
        // «Приватная» переключили, пока заметка создавалась. Не сохранилось — галочка возвращается, иначе AI получит заметку, которую считают приватной.
        const wanted = privateRef.current;
        if (wanted !== sentPrivate) {
          const epoch = privateEpoch.current;
          await patchNote(created.id, { private: wanted })
            .then((r) => {
              if (!mounted.current || epoch !== privateEpoch.current) return;
              setAiSentAt(r.aiSentAt);
              setPrivateConfirmed(r.private);
            })
            .catch(() => {
            if (privateRef.current !== wanted) return;
            privateRef.current = sentPrivate;
            if (!mounted.current) return;
            setIsPrivate(sentPrivate);
            setProblem('Не удалось сохранить «Приватная»');
          });
        }
      },
    });
  }

  useEffect(() => {
    mounted.current = true;
    const s = saver.current!;
    // Закрытие вкладки или перезагрузка: недосохранённое уходит с keepalive (тело до 64 КБ, иначе — обычный запрос).
    const onHide = () => {
      const value = s.unsaved();
      if (value === null) return;
      const body = idRef.current ? { text: value } : { text: value, private: privateRef.current };
      const init: RequestInit = utf8.encode(JSON.stringify(body)).length <= KEEPALIVE_MAX_BYTES ? { keepalive: true } : {};
      const request = idRef.current ? patchNote(idRef.current, { text: value }, init) : createNote(value, privateRef.current, init);
      void request.catch(() => undefined);
      s.markSaved(value);
    };
    window.addEventListener('pagehide', onHide);
    return () => {
      window.removeEventListener('pagehide', onHide);
      mounted.current = false;
      // Уход внутри приложения: недосохранённое отправляется сразу.
      void s.flush();
      if (liveNoteId !== null && liveNoteId === idRef.current) liveNoteId = null;
    };
  }, []);

  // Поле растёт по тексту: высота по scrollHeight после ввода, после загрузки шрифта и при смене ширины.
  const resizeText = useCallback(() => {
    const el = textarea.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, []);

  useLayoutEffect(() => {
    resizeText();
  }, [text, editing, resizeText]);

  // Вход в правку: фокус в поле, курсор в конце; возврат — фокус на «Редактировать».
  useEffect(() => {
    if (!editing) return;
    const el = textarea.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, [editing]);

  useLayoutEffect(() => {
    if (editing || !returnToEdit.current) return;
    returnToEdit.current = false;
    editButton.current?.focus();
  }, [editing]);

  useEffect(() => {
    const el = textarea.current;
    if (!el) return;
    let cancelled = false;
    void document.fonts.ready.then(() => {
      if (!cancelled) resizeText();
    });
    let lastWidth = el.getBoundingClientRect().width;
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? el.getBoundingClientRect().width;
      if (Math.abs(width - lastWidth) <= 0.5) return;
      lastWidth = width;
      resizeText();
    });
    observer.observe(el);
    return () => {
      cancelled = true;
      observer.disconnect();
    };
    // Поле появляется после «Редактировать»: наблюдатель подключается к новому textarea.
  }, [editing, resizeText]);

  const onText = (value: string) => {
    setText(value);
    saver.current!.change(value);
    setAi(null);
    setEdits((n) => n + 1);
  };

  /** «Готово» и Esc: пустой текст остаётся в поле — подсказка пустой заметки уже видна. */
  const finishEdit = () => {
    if (text.trim() === '') return;
    returnToEdit.current = true;
    setEditing(false);
  };

  // Пересказ появляется без перезагрузки: пока его нет, раз в 5 с спросить запись. Старый пересказ не показывается,
  // пока правка не сохранена и новая обработка не закончилась (processing снова 'done').
  useEffect(() => {
    if (id === null || isPrivate || ai !== null) return;
    const ctrl = new AbortController();
    const timer = window.setInterval(() => {
      fetchRecord(id, ctrl.signal)
        .then((r) => {
          if (saver.current!.unsaved() !== null) return;
          setProcessing(r.processing);
          setAiSentAt(r.aiSentAt);
          if (r.processing === 'done' && r.ai) {
            setAi(r.ai);
            setRecordTitle(r.title);
          } else if (r.processing === 'off' || r.processing === 'error') window.clearInterval(timer);
        })
        .catch(() => undefined);
    }, AI_POLL_MS);
    // Сразу после сохранения спрашиваем состояние, не дожидаясь первого интервала.
    fetchRecord(id, ctrl.signal)
      .then((r) => {
        if (saver.current!.unsaved() !== null) return;
        setProcessing(r.processing);
        setAiSentAt(r.aiSentAt);
        if (r.processing === 'done' && r.ai) {
          setAi(r.ai);
          setRecordTitle(r.title);
        }
      })
      .catch(() => undefined);
    return () => {
      window.clearInterval(timer);
      ctrl.abort();
    };
  }, [id, isPrivate, ai, edits, savedVersion]);

  const onPrivate = (value: boolean) => {
    setIsPrivate(value);
    privateRef.current = value;
    setProblem(null);
    // Приватная запись не должна оставаться в сохранённом ответе AI.
    if (value) {
      clearAnswer();
      setAi(null);
      setProcessing('off');
    } else {
      setAi(null);
      setProcessing('pending');
    }
    const epoch = ++privateEpoch.current;
    setPrivateConfirmed(false);
    const current = idRef.current;
    if (current === null) return;
    patchNote(current, { private: value })
      .then((r) => {
        if (!mounted.current || epoch !== privateEpoch.current) return;
        setAiSentAt(r.aiSentAt);
        setPrivateConfirmed(r.private);
      })
      .catch(() => {
        setIsPrivate(!value);
        privateRef.current = !value;
        setProblem('Не удалось сохранить «Приватная»');
      });
  };

  const onReadLater = () => {
    if (id === null) return;
    patchRecord(id, { readLater: !readLater })
      .then((r) => setReadLater(r.readLater))
      .catch(() => setProblem('Не удалось сохранить отметку'));
  };

  const onDelete = () => {
    if (!window.confirm('Удалить заметку? Текст удалится без возможности восстановления.')) return;
    saver.current!.stop();
    const current = idRef.current;
    if (current === null) {
      navigate(searchPath());
      return;
    }
    deleteRecord(current)
      .then(() => {
        if (liveNoteId === current) liveNoteId = null;
        clearAnswer();
        navigate(searchPath());
      })
      .catch(() => {
        // Удаление не удалось — автосохранение снова работает, незаписанная правка уходит.
        saver.current!.resume();
        setProblem('Не удалось удалить заметку');
      });
  };

  const fromSelection = initial?.noteSource === 'selection';
  const visibleHeading = showsVisibleHeading(initial);
  const sourceHref = fromSelection ? safeHref(initial?.url) : null;
  const sourceLabel = initial?.tabTitle || initial?.host || initial?.url || '';
  const title = noteHeading({ noteSource: initial?.noteSource ?? null, recordTitle, text, isNew: id === null });
  const created = initial ? formatDate(initial.createdAt) : '';
  const privateNotice = id === null ? null : privacyNotice(isPrivate, aiSentAt, privateConfirmed);
  const aiPending = !isPrivate && id !== null && ai === null && processing === 'pending';

  // Заголовок вкладки — заголовок заметки: у своей это первая строка, у выделения — серверный.
  const documentTitle = useRef(document.title);
  useEffect(() => {
    document.title = title;
    return () => {
      document.title = documentTitle.current;
    };
  }, [title]);

  return (
    <main className="record note-page">
      <div className="top page-top">
        <HomeLogo />
      </div>
      <BackLink />
      <h1 className={visibleHeading ? undefined : 'visually-hidden'}>{title}</h1>
      <div className="note-head">
        <span className="meta">
          {fromSelection ? 'Из выделения' : 'Заметка'}
          {created ? ` · сохранено ${created}` : null}
        </span>
        <label className="private">
          <input type="checkbox" role="switch" checked={isPrivate} onChange={(e) => onPrivate(e.target.checked)} />
          <span>Приватная</span>
        </label>
        <Menu
          items={[
            { label: readLater ? 'Убрать из «Прочитать позже»' : 'Прочитать позже', disabled: id === null, onSelect: onReadLater },
            { label: 'Удалить', danger: true, onSelect: onDelete },
          ]}
        />
      </div>
      {fromSelection && !isPrivate && ai ? (
        <section className="ai-block note-ai">
          <p className="summary">{ai.summary}</p>
          <Tags tags={ai.tags} />
        </section>
      ) : null}
      <p className="hint private-hint" aria-live="polite">
        <PrivateHint text={privateHint(isPrivate)} />
      </p>
      {aiPending ? <p className="hint note-ai-pending">{NOTE_AI_PENDING_TEXT}</p> : null}
      {privateNotice ? <p className={privateNotice.sent ? 'hint private-late' : 'hint private-late private-safe'}>{privateNotice.text}</p> : null}
      {fromSelection ? (
        editing ? (
          <>
            <textarea
              ref={textarea}
              className={isPrivate ? 'note-text private-note' : 'note-text'}
              value={text}
              onChange={(e) => onText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Escape') return;
                e.preventDefault();
                finishEdit();
              }}
              placeholder="Текст заметки. Первая строка — заголовок."
              aria-label="Текст заметки"
              rows={8}
            />
            <button type="button" className="quote-done" onClick={finishEdit}>
              Готово
            </button>
          </>
        ) : (
          <>
            <figure className={isPrivate ? 'selection-quote private-note' : 'selection-quote'}>
              <blockquote className={isTabularText(text) ? 'quote-text quote-tabular' : 'quote-text'}>{text}</blockquote>
              <figcaption className="source">
                {'Источник: '}
                {sourceHref ? (
                  <a href={sourceHref} target="_blank" rel="noopener noreferrer">
                    {sourceLabel} ↗
                  </a>
                ) : (
                  <span>{sourceLabel}</span>
                )}
              </figcaption>
            </figure>
            <button ref={editButton} type="button" className="quote-edit" onClick={() => setEditing(true)}>
              Редактировать
            </button>
          </>
        )
      ) : (
        <>
          {!isPrivate && ai ? (
            <section className="ai-block note-ai">
              <p className="summary">{ai.summary}</p>
              <Tags tags={ai.tags} />
            </section>
          ) : null}
          <textarea
            ref={textarea}
            className={isPrivate ? 'note-text private-note' : 'note-text'}
            value={text}
            onChange={(e) => onText(e.target.value)}
            placeholder="Текст заметки. Первая строка — заголовок."
            aria-label="Текст заметки"
            autoFocus={initial === null}
            rows={8}
          />
        </>
      )}
      <p className="autosave" aria-live="polite" data-status={status}>
        {status === 'empty' ? EMPTY_NOTE_HINT : autosaveLabel(status)}
      </p>
      {problem ? <p className="hint problem">{problem}</p> : null}
      {id ? <Similar key={`${id}:${savedVersion}`} recordId={id} /> : null}
    </main>
  );
}
