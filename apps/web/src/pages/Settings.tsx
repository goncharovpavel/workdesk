import { useCallback, useEffect, useState } from 'react';
import type { ProcessingResponse, StorageResponse } from '@workdesk/shared';
import { fetchProcessing, fetchStorage, retryProcessing } from '../api';
import { BackLink, Link, useEscapeBack } from '../components/Link';
import { HomeLogo } from '../components/HomeLogo';
import { RulesEditor } from '../components/RulesEditor';
import { StorageSection } from '../components/StorageSection';
import { ThemeSection } from '../components/ThemeSection';
import { aiStateLabel, embedStateText, extensionVersionText, formatDate, recordsLineParts } from '../format';

const POLL_MS = 5000;
const STORAGE_POLL_MS = 30_000;
const KIND_LABELS = { ai: 'AI', embed: 'эмбеддинги' } as const;

export function Settings() {
  const [status, setStatus] = useState<ProcessingResponse | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [storage, setStorage] = useState<StorageResponse | null>(null);
  const [storageFailed, setStorageFailed] = useState(false);

  useEscapeBack();

  const load = useCallback((signal?: AbortSignal) => {
    fetchProcessing(signal)
      .then((s) => {
        setStatus(s);
        setFailed(false);
      })
      .catch(() => {
        if (!signal?.aborted) setFailed(true);
      });
  }, []);

  // Один запрос «Данных» на страницу: строка о записях и раздел «Данные» берут его отсюда.
  const loadStorage = useCallback((signal?: AbortSignal) => {
    fetchStorage(signal)
      .then((value) => {
        setStorage(value);
        setStorageFailed(false);
      })
      .catch(() => {
        if (!signal?.aborted) setStorageFailed(true);
      });
  }, []);

  // Обновление раз в 5 секунд, пока страница открыта.
  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    const timer = setInterval(() => load(controller.signal), POLL_MS);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [load]);

  // Размеры и счётчики «Данных» — раз в 30 секунд, как раньше.
  useEffect(() => {
    const controller = new AbortController();
    loadStorage(controller.signal);
    const timer = setInterval(() => loadStorage(controller.signal), STORAGE_POLL_MS);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [loadStorage]);

  const retry = (req: { recordId?: string; kind?: 'ai' | 'embed' } = {}) => {
    setBusy(true);
    retryProcessing(req)
      .then(() => load())
      .catch(() => setFailed(true))
      .finally(() => setBusy(false));
  };

  return (
    <main className="settings">
      <div className="top page-top">
        <HomeLogo />
      </div>
      <BackLink />
      <h1>Настройки</h1>
      {failed ? <p className="hint problem">Сервер недоступен</p> : null}

      <ThemeSection />

      <section className="settings-section">
        <h2>Обработка</h2>
        {status ? (
          <>
            <dl className="facts settings-facts">
              <div>
                <dt>AI</dt>
                <dd className="ai-state" data-configured={status.ai.configured}>
                  {aiStateLabel(status.ai, status.configFile)}
                </dd>
              </div>
              <div>
                <dt>Смысловой поиск</dt>
                <dd className="embed-state" data-state={status.embeddings.state}>
                  {embedStateText(status.embeddings)}
                </dd>
              </div>
            </dl>
            <p className="records-count" data-records={status.records.total}>
              {recordsLineParts(status.records, storage?.records ?? null).map((part) =>
                part.danger ? (
                  <span key={part.text} className="meta-danger">
                    {part.text}
                  </span>
                ) : (
                  <span key={part.text}>{part.text}</span>
                ),
              )}
            </p>
            {status.errors.length > 0 ? (
              <>
                <h3>Ошибки</h3>
                <ul className="errors">
                  {status.errors.map((e) => (
                    <li key={`${e.recordId}:${e.kind}`} className="error-item" data-record={e.recordId}>
                      <Link to={`/r/${e.recordId}`} className="title">
                        {e.title}
                      </Link>
                      <div className="meta">
                        {KIND_LABELS[e.kind]} · попыток: {e.attempts} · {formatDate(e.at)}
                      </div>
                      <p className="error-reason">{e.error}</p>
                      <button type="button" className="retry" disabled={busy} onClick={() => retry({ recordId: e.recordId, kind: e.kind })}>
                        Повторить
                      </button>
                    </li>
                  ))}
                </ul>
                <button type="button" className="retry-all" disabled={busy} onClick={() => retry()}>
                  Повторить все ошибки
                </button>
              </>
            ) : null}
          </>
        ) : failed ? null : (
          <p className="hint">Загружаю…</p>
        )}
      </section>

      <StorageSection storage={storage} failed={storageFailed} reload={loadStorage} />

      <section className="settings-section">
        <h2>Правила по доменам</h2>
        <RulesEditor />
      </section>

      <section className="settings-section settings-plugin">
        <h2>Плагин</h2>
        {status ? (
          <>
            <p className="plugin-address">
              Адрес сервера: <code className="storage-path">{location.origin}</code>
            </p>
            <p className="plugin-token">
              Токен — поле "token" в {status.configFile ?? 'config.json в папке Workdesk'}. Скопируйте его в настройки плагина Workdesk в Firefox.
            </p>
            {(() => {
              const v = extensionVersionText(status.extension);
              return <p className={v.problem ? 'plugin-version problem' : 'plugin-version'}>{v.text}</p>;
            })()}
          </>
        ) : (
          <p className="hint">Загружаю…</p>
        )}
      </section>
    </main>
  );
}
