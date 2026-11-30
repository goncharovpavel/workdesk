import { useEffect, useRef, useState } from 'react';
import type { SimilarResponse } from '@workdesk/shared';
import { fetchSimilar } from '../api';
import { SIMILAR_EMPTY_TEXT, SIMILAR_PENDING_TEXT, SIMILAR_TITLE, SIMILAR_UNAVAILABLE_TEXT, listDate, recordMeta } from '../format';
import { Link } from './Link';
import { MetaParts } from './MetaParts';

const POLL_MS = 5000;
const PENDING_MAX_MS = 120_000;

/** «Похожие записи» в карточке: локальные векторы, без внешнего AI. Пока идёт индексация — опрос до 2 минут. */
export function Similar({ recordId }: { recordId: string }) {
  const [result, setResult] = useState<SimilarResponse | null>(null);
  const [attempt, setAttempt] = useState(0);
  const started = useRef(Date.now());

  useEffect(() => {
    const controller = new AbortController();
    fetchSimilar(recordId, controller.signal)
      .then((r) => setResult(r))
      .catch(() => {
        // Ошибка во время индексации не должна навсегда останавливать опрос: обновляем pending-объект,
        // и таймер ниже назначит следующую попытку в тех же двух минутах.
        setResult((prev) => (prev?.state === 'pending' ? { ...prev } : prev));
      });
    return () => controller.abort();
  }, [recordId, attempt]);

  useEffect(() => {
    if (result?.state !== 'pending' || Date.now() - started.current >= PENDING_MAX_MS) return;
    const timer = window.setTimeout(() => setAttempt((n) => n + 1), POLL_MS);
    return () => window.clearTimeout(timer);
  }, [result]);

  return (
    <section className="similar">
      <h2>{SIMILAR_TITLE}</h2>
      {result === null ? null : result.state === 'pending' ? (
        <p className="hint similar-state">{SIMILAR_PENDING_TEXT}</p>
      ) : result.state === 'unavailable' ? (
        <p className="hint similar-state">{SIMILAR_UNAVAILABLE_TEXT}</p>
      ) : result.items.length === 0 ? (
        <p className="hint similar-state">{SIMILAR_EMPTY_TEXT}</p>
      ) : (
        <ul className="similar-list">
          {result.items.map((item) => {
            const meta = recordMeta(item, listDate(item.createdAt, new Date(), { grouped: false }));
            return (
              <li key={item.id} className="similar-item">
                <Link to={`/r/${item.id}`} className="title">
                  {item.title}
                </Link>
                {meta.length > 0 ? (
                  <div className="meta">
                    <MetaParts parts={meta} />
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
