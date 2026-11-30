import type { MetaPart } from '../format';

/** Части строки сведений через ` · `: домен — `meta-host`, статус — `mark`, ошибка — красным. Обёртку задаёт вызывающий. */
export function MetaParts({ parts }: { parts: MetaPart[] }) {
  return (
    <>
      {parts.map((part, i) => (
        <span key={i}>
          {i > 0 ? ' · ' : ''}
          {part.host ? (
            <span className="meta-host">{part.text}</span>
          ) : part.status ? (
            <span className={part.danger ? 'mark meta-danger' : 'mark'}>{part.text}</span>
          ) : (
            part.text
          )}
        </span>
      ))}
    </>
  );
}
