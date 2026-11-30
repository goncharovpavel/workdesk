import { useCallback, useEffect, useState } from 'react';
import type { ProcessingResponse, StorageResponse } from '@workdesk/shared';
import { fetchAiSettings, fetchProcessing, fetchStorage, retryProcessing, type AiSettings } from '../api';
import { BackLink, Link, useEscapeBack } from '../components/Link';
import { HomeLogo } from '../components/HomeLogo';
import { AiForm } from '../components/AiForm';
import { PluginToken } from '../components/PluginToken';
import { RulesEditor } from '../components/RulesEditor';
import { StorageSection } from '../components/StorageSection';
import { ThemeSection } from '../components/ThemeSection';
import { m } from '../i18n';
import { aiStateLabel, embedStateText, extensionVersionText, formatDate, recordsLineParts } from '../format';

const POLL_MS = 5000;
const STORAGE_POLL_MS = 30_000;
const kindLabel = (kind: 'ai' | 'embed'): string => (kind === 'ai' ? 'AI' : m().settings.kindEmbed);

export function Settings() {
  const [status, setStatus] = useState<ProcessingResponse | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [storage, setStorage] = useState<StorageResponse | null>(null);
  const [storageFailed, setStorageFailed] = useState(false);
  const [aiSettings, setAiSettings] = useState<AiSettings | null>(null);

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

  // Настройки AI грузятся один раз; после сохранения форма сама отдаёт новые.
  useEffect(() => {
    const controller = new AbortController();
    fetchAiSettings(controller.signal)
      .then(setAiSettings)
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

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
      <h1>{m().settings.title}</h1>
      {failed ? <p className="hint problem">{m().common.serverUnavailable}</p> : null}

      <ThemeSection />

      <section className="settings-section">
        <h2>{m().settings.processing}</h2>
        {status ? (
          <>
            <dl className="facts settings-facts">
              <div>
                <dt>AI</dt>
                <dd className="ai-state" data-configured={status.ai.configured}>
                  {aiStateLabel(status.ai)}
                </dd>
              </div>
              <div>
                <dt>{m().settings.semantic}</dt>
                <dd className="embed-state" data-state={status.embeddings.state}>
                  {embedStateText(status.embeddings)}
                </dd>
              </div>
            </dl>
            {aiSettings ? (
              <AiForm
                settings={aiSettings}
                onSaved={(next) => {
                  setAiSettings(next);
                  load();
                }}
              />
            ) : null}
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
                <h3>{m().settings.errors}</h3>
                <ul className="errors">
                  {status.errors.map((e) => (
                    <li key={`${e.recordId}:${e.kind}`} className="error-item" data-record={e.recordId}>
                      <Link to={`/r/${e.recordId}`} className="title">
                        {e.title}
                      </Link>
                      <div className="meta">
                        {m().settings.attempts(kindLabel(e.kind), e.attempts)} · {formatDate(e.at)}
                      </div>
                      <p className="error-reason">{e.error}</p>
                      <button type="button" className="retry" disabled={busy} onClick={() => retry({ recordId: e.recordId, kind: e.kind })}>
                        {m().common.retry}
                      </button>
                    </li>
                  ))}
                </ul>
                <button type="button" className="retry-all" disabled={busy} onClick={() => retry()}>
                  {m().settings.retryAll}
                </button>
              </>
            ) : null}
          </>
        ) : failed ? null : (
          <p className="hint">{m().common.loading}</p>
        )}
      </section>

      <StorageSection storage={storage} failed={storageFailed} reload={loadStorage} />

      <section className="settings-section">
        <h2>{m().settings.rulesTitle}</h2>
        <RulesEditor />
      </section>

      <section className="settings-section settings-plugin">
        <h2>{m().settings.plugin}</h2>
        {status ? (
          <>
            <p className="plugin-address">
              {m().settings.serverAddress}<code className="storage-path">{location.origin}</code>
            </p>
            <PluginToken />
            {(() => {
              const v = extensionVersionText(status.extension);
              return <p className={v.problem ? 'plugin-version problem' : 'plugin-version'}>{v.text}</p>;
            })()}
          </>
        ) : (
          <p className="hint">{m().common.loading}</p>
        )}
      </section>
    </main>
  );
}
