import { parseRecordFilter, type RecordFilter } from '@workdesk/shared';

/** Фильтр в адресе: `?f=article`, `?f=notes`, `?f=later`; без параметра — все записи. */
export const FILTER_PARAM: Record<RecordFilter, string | null> = {
  all: null,
  article: 'article',
  discussion: 'discussion',
  service: 'service',
  tool: 'tool',
  other: 'other',
  notes: 'notes',
  readLater: 'later',
};

export function filterFromParam(value: string | null): RecordFilter {
  if (value === 'later') return 'readLater';
  return parseRecordFilter(value) ?? 'all';
}

export const FILTER_LABELS: [RecordFilter, string][] = [
  ['all', 'Все'],
  ['article', 'Статьи'],
  ['discussion', 'Обсуждения'],
  ['service', 'Сервисы'],
  ['tool', 'Инструменты'],
  ['other', 'Другое'],
  ['notes', 'Заметки'],
  ['readLater', 'Прочитать позже'],
];

const TYPE_FILTERS = FILTER_LABELS.filter(([f]) => !['notes', 'readLater'].includes(f));
const OTHER_FILTERS = FILTER_LABELS.filter(([f]) => ['notes', 'readLater'].includes(f));

export function filterLabel(filter: RecordFilter): string {
  return FILTER_LABELS.find(([f]) => f === filter)?.[1] ?? '';
}

/** «Прочитать позже · 4»; ноль — без счётчика, больше 99 — «99+». */
export function filterButtonText(filter: RecordFilter, readLaterCount = 0): string {
  const label = filterLabel(filter);
  if (filter !== 'readLater' || readLaterCount <= 0) return label;
  return `${label} · ${readLaterCount > 99 ? '99+' : readLaterCount}`;
}

function FilterGroup({
  label,
  items,
  value,
  onChange,
  readLaterCount,
}: {
  label: string;
  items: [RecordFilter, string][];
  value: RecordFilter;
  onChange(filter: RecordFilter): void;
  readLaterCount: number;
}) {
  return (
    <div className="filter-group" role="group" aria-label={label}>
      {items.map(([filter]) => (
        <button key={filter} type="button" className={filter === value ? 'filter active' : 'filter'} aria-pressed={filter === value} data-filter={filter} onClick={() => onChange(filter)}>
          {filterButtonText(filter, readLaterCount)}
        </button>
      ))}
    </div>
  );
}

export function Filters({ value, onChange, readLaterCount = 0 }: { value: RecordFilter; onChange(filter: RecordFilter): void; readLaterCount?: number }) {
  return (
    <div className="filters">
      <FilterGroup label="Тип записи" items={TYPE_FILTERS} value={value} onChange={onChange} readLaterCount={readLaterCount} />
      <FilterGroup label="Отбор" items={OTHER_FILTERS} value={value} onChange={onChange} readLaterCount={readLaterCount} />
    </div>
  );
}
