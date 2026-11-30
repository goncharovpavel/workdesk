import type { MouseEvent } from 'react';
import type { ListItem, RecordFilter } from '@workdesk/shared';
import { formatDate, recordMeta, withoutTitleEcho } from '../format';
import { m } from '../i18n';
import { Highlight } from './Highlight';
import { Link } from './Link';
import { MetaParts } from './MetaParts';

/** Клик по строке (не по ссылке или кнопке и не при выделении текста) — выбор записи. */
export function rowClickSelects(target: EventTarget | null, selectionText: string): boolean {
  if (selectionText.trim() !== '') return false;
  const closest = (target as { closest?: (selector: string) => unknown } | null)?.closest;
  return typeof closest !== 'function' || closest.call(target, 'a, button, input, textarea') === null;
}

/**
 * Строка ленты: заголовок, мета, «Зачем» и фрагмент в одну строку (в поиске — до двух).
 * Теги, комментарии и пилюли живут в превью и карточке.
 */
export function RecordItem({
  item,
  date,
  selected,
  option,
  search,
  filter,
  onSelect,
  onOpen,
}: {
  item: ListItem;
  date?: string;
  selected?: boolean;
  option?: boolean;
  /** Выдача поиска: фрагмент до двух строк, чтобы подсветка была видна. */
  search?: boolean;
  /** Текущий фильтр: совпадающая с ним отметка в мета не повторяется. */
  filter?: RecordFilter;
  onSelect?: (id: string) => void;
  onOpen?: (id: string) => void;
}) {
  const note = item.kind === 'note';
  const shownDate = date ?? formatDate(item.createdAt);
  const meta = recordMeta(item, shownDate, { filter });
  const onClick = (event: MouseEvent<HTMLLIElement>) => {
    if (onSelect && event.button === 0 && rowClickSelects(event.target, window.getSelection()?.toString() ?? '')) onSelect(item.id);
  };
  const onDoubleClick = (event: MouseEvent<HTMLLIElement>) => {
    if (onOpen && rowClickSelects(event.target, '')) onOpen(item.id);
  };
  return (
    <li
      id={`feed-item-${item.id}`}
      className={['item', note ? 'note' : '', selected ? 'selected' : '', onSelect ? 'clickable' : ''].filter(Boolean).join(' ')}
      onClick={onSelect ? onClick : undefined}
      onDoubleClick={onOpen ? onDoubleClick : undefined}
      data-kind={item.kind}
      role={option ? 'option' : undefined}
      aria-selected={option ? selected === true : undefined}
    >
      <div className={note ? 'thumb note-thumb' : 'thumb'}>
        {note ? (
          <span className="note-glyph" aria-hidden="true">
            {item.noteSource === 'selection' ? '❝' : '✎'}
          </span>
        ) : item.thumbUrl ? (
          <img src={item.thumbUrl} alt="" loading="lazy" />
        ) : null}
      </div>
      <div className="body">
        <Link to={`/r/${item.id}`} className="title">
          {item.title}
        </Link>
        {meta.length > 0 ? (
          <div className="meta">
            <MetaParts parts={meta} />
          </div>
        ) : null}
        {item.why ? <div className="item-why">{m().search.why(item.why)}</div> : null}
        {item.snippet ? (
          <p className={search ? 'snippet snippet-search' : 'snippet'}>
            {item.snippet.ranges.length === 0 ? withoutTitleEcho(item.title, item.snippet.text) : <Highlight snippet={item.snippet} />}
          </p>
        ) : item.description ? (
          <p className={search ? 'snippet snippet-search' : 'snippet'}>{withoutTitleEcho(item.title, item.description)}</p>
        ) : null}
      </div>
    </li>
  );
}
