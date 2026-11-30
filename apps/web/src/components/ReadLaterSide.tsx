import type { MouseEvent } from 'react';
import type { ListItem } from '@workdesk/shared';
import { listDate, recordMeta } from '../format';
import { Link } from './Link';
import { MetaParts } from './MetaParts';
import { rowClickSelects } from './RecordItem';
import { m } from '../i18n';

/** Правая колонка в покое: до пяти записей «Прочитать позже» и подсказка о клавишах одной строкой. */
export function ReadLaterSide({
  items,
  count,
  onSelect,
  onShowAll,
}: {
  items: ListItem[];
  count: number;
  /** Клик — превью; двойной клик открывает карточку на уровне правой колонки (строка к тому времени уже заменена превью). */
  onSelect: (id: string) => void;
  onShowAll: () => void;
}) {
  const shown = items.slice(0, 5);
  const click = (event: MouseEvent<HTMLLIElement>, id: string) => {
    if (event.button === 0 && event.detail <= 1 && rowClickSelects(event.target, window.getSelection()?.toString() ?? '')) onSelect(id);
  };
  // Подсказка о клавишах видна и без записей «Прочитать позже».
  if (shown.length === 0) return <p className="read-later-hint">{m().search.previewHint}</p>;
  return (
    <section className="read-later-side" aria-label={m().common.readLater}>
      <h2 className="read-later-title">{m().common.readLater}</h2>
      <ul className="read-later-list">
        {shown.map((item) => {
          const meta = recordMeta(item, listDate(item.createdAt, new Date(), { grouped: false }), { filter: 'readLater' });
          return (
            <li key={item.id} className="read-later-item" data-record={item.id} onClick={(event) => click(event, item.id)}>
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
      {count > shown.length ? (
        <button type="button" className="read-later-all" onClick={onShowAll}>
          {m().search.readLaterAll(count > 99 ? '99+' : String(count))}
        </button>
      ) : null}
      <p className="read-later-hint">{m().search.previewHint}</p>
    </section>
  );
}
