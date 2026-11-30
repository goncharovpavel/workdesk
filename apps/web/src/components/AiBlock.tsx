import type { FullRecord } from '@workdesk/shared';
import { m } from '../i18n';
import { cardDescription, discussionLabel, fieldRows, keyPoints, processingStatus } from '../format';

/** Теги записи — только текст через « · », без рамок и фона. */
export function Tags({ tags, className = 'tags' }: { tags: string[]; className?: string }) {
  if (tags.length === 0) return null;
  return (
    <div className={className}>
      {tags.map((t, i) => (
        <span key={t} className="tag">
          {i > 0 ? ' · ' : ''}
          {t}
        </span>
      ))}
    </div>
  );
}

/**
 * Результат AI в карточке закладки: тип, пересказ (пока его нет — описание со страницы), теги, поля по типу
 * и статус обработки. Ответ AI выводится только как текст.
 */
export function AiBlock({ record, showTags = true }: { record: FullRecord; showTags?: boolean }) {
  const r = record;
  const description = cardDescription(r);
  const rows = fieldRows(r.type, r.ai?.fields);
  const points = keyPoints(r.type, r.ai?.fields);
  const comments = r.type === 'discussion' ? discussionLabel(r.discussion) : null;
  const status = processingStatus(r);
  return (
    <section className="ai-block">
      {description ? <p className={description.fromAi ? 'summary' : 'description'}>{description.text}</p> : null}
      {showTags ? <Tags tags={r.tags} /> : null}
      {rows.length > 0 || comments ? (
        <dl className="ai-fields">
          {rows.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
          {comments ? (
            <div>
              <dt>{m().record.comments}</dt>
              <dd>{comments}</dd>
            </div>
          ) : null}
        </dl>
      ) : null}
      {points.length > 0 ? (
        <div className="key-points">
          <div className="key-points-title">{m().record.keyPoints}</div>
          <ul>
            {points.map((p, i) => (
              <li key={i}>{p}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {status ? (
        <p className="processing-status" data-processing={r.processing}>
          {status}
        </p>
      ) : null}
    </section>
  );
}
