import type { RecordFilter } from '@workdesk/shared';

/**
 * Единственная карта условий фильтра ленты и поиска. Условие применяется в SQL до LIMIT
 * и до обрезки векторного списка. `other` включает закладки без определённого типа.
 */
export const FILTER_SQL: Record<RecordFilter, string> = {
  all: '1 = 1',
  notes: "r.kind = 'note'",
  readLater: 'r.read_later_at IS NOT NULL',
  article: "r.type = 'article'",
  discussion: "r.type = 'discussion'",
  service: "r.type = 'service'",
  tool: "r.type = 'tool'",
  other: "r.kind = 'bookmark' AND (r.type = 'other' OR r.type IS NULL)",
};
