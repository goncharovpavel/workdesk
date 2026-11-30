import { NOTE_FALLBACK_TITLE, PRICING_LABELS, TYPE_LABELS, noteTitle, type AiFields, type NoteSource, type ProcessingResponse, type Discussion, type FullRecord, type ListItem, type ProcessingState, type RecordFilter, type RecordType, type RecordsProcessingCounts, type RuleSuggestion, type RuleType, type SearchResponse, type Snippet, type TypeSource } from '@workdesk/shared';

export { noteTitle };

/** Заголовок страницы заметки: у заметки из выделения — серверный (AI или вкладка), у своей — живой по первой строке. */
export function noteHeading({ noteSource, recordTitle, text, isNew }: { noteSource: NoteSource | null; recordTitle: string | null; text: string; isNew: boolean }): string {
  if (noteSource === 'selection') return recordTitle?.trim() || NOTE_FALLBACK_TITLE;
  if (text.trim() === '') return isNew ? 'Новая заметка' : NOTE_FALLBACK_TITLE;
  return noteTitle(text);
}

/** Подписи, даты, «N из M». Чистые функции. */

/** Видимый h1 нужен заметке из выделения: её заголовок не совпадает с первой строкой текста. */
export function showsVisibleHeading(note: { noteSource: NoteSource | null } | null): boolean {
  return note?.noteSource === 'selection';
}

const DATE = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? '' : DATE.format(new Date(ms)).replace(/\s*г\.$/, '');
}

export type FeedGroup = string;

const TIME = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' });
const WEEKDAY = new Intl.DateTimeFormat('ru-RU', { weekday: 'short' });
const DAY_MONTH = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long' });
const DAY_MONTH_YEAR = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });
const MONTH = new Intl.DateTimeFormat('ru-RU', { month: 'long' });

const startOfDay = (d: Date): number => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
const daysBefore = (now: Date, days: number): number => new Date(now.getFullYear(), now.getMonth(), now.getDate() - days).getTime();

/** «ноябрь» → «Ноябрь». */
const capitalize = (value: string): string => (value === '' ? value : value[0]!.toUpperCase() + value.slice(1));

/**
 * Группа ленты по местному времени: сегодня, вчера, последние 7 дней, затем месяц записи
 * («Ноябрь»; у прошлых лет — «Сентябрь 2025»). Битая дата — «Без даты».
 */
export function feedGroup(iso: string, now: Date = new Date()): FeedGroup {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return 'Без даты';
  const today = startOfDay(now);
  if (ms >= today) return 'Сегодня';
  if (ms >= daysBefore(now, 1)) return 'Вчера';
  if (ms >= daysBefore(now, 6)) return 'На этой неделе';
  const date = new Date(ms);
  const month = capitalize(MONTH.format(date));
  return date.getFullYear() === now.getFullYear() ? month : `${month} ${date.getFullYear()}`;
}

/**
 * Ленту — в группы подряд идущих записей с одной подписью. Подпись может повториться
 * («Вчера», «Сегодня», «Вчера»), если порядок не по дате, поэтому ключ — с номером группы:
 * при повторном ключе React теряет блок, и он остаётся на странице «мёртвым».
 */
export function feedGroups<T extends { createdAt: string }>(items: T[], now: Date = new Date()): { key: string; label: string; items: T[] }[] {
  const groups: { key: string; label: string; items: T[] }[] = [];
  for (const item of items) {
    const label = feedGroup(item.createdAt, now);
    const last = groups[groups.length - 1];
    if (last?.label === label) last.items.push(item);
    else groups.push({ key: `${groups.length}:${label}`, label, items: [item] });
  }
  return groups;
}

/**
 * Дата в строке: время сегодня/вчера в ленте с группами и «сегодня,»/«вчера,» там, где групп нет
 * (поиск, «Похожие», «Прочитать позже»); на этой неделе — день недели, раньше — день и месяц.
 */
export function listDate(iso: string, now: Date = new Date(), options: { grouped?: boolean } = {}): string {
  const grouped = options.grouped ?? true;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return '';
  const date = new Date(ms);
  const group = feedGroup(iso, now);
  if (group === 'Сегодня' || group === 'Вчера') {
    const prefix = grouped ? '' : group === 'Сегодня' ? 'сегодня, ' : 'вчера, ';
    return `${prefix}${TIME.format(date)}`;
  }
  if (group === 'На этой неделе') return `${WEEKDAY.format(date)}, ${TIME.format(date)}`;
  return (date.getFullYear() === now.getFullYear() ? DAY_MONTH : DAY_MONTH_YEAR).format(date).replace(/\s*г\.$/, '');
}

/** Пересказ или описание в строке — без повтора заголовка в начале. */
const TITLE_QUOTES = /[«»"'“”„]/g;
const TITLE_MEANINGFUL = /[\p{L}\p{N}]/u;

/** Значимые символы для сравнения: без регистра, «ё»→«е», кавычек и пробелов. */
function titleKey(value: string): string {
  return value
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(TITLE_QUOTES, '')
    .replace(/\s+/g, '');
}

/**
 * Отрезать заголовок от пересказа, который начинается с него: «Заголовок — текст» → «Текст…»,
 * «Заголовок позволяет … Второе предложение» → «Второе предложение». Короткий остаток, короткий
 * заголовок и текст без повтора возвращаются как есть.
 */
export function withoutTitleEcho(title: string, text: string): string {
  if (title.trim().length < 3) return text;
  const wanted = titleKey(title);
  if (wanted === '') return text;
  let key = '';
  let end = 0;
  for (let i = 0; i < text.length; i++) {
    key += titleKey(text[i]!);
    if (key.length >= wanted.length) {
      if (key !== wanted) return text;
      end = i + 1;
      break;
    }
  }
  if (key !== wanted) return text;
  // Закрывающая кавычка после заголовка не мешает найти разделитель.
  const rest = text.slice(end).replace(/^[«»"'“”„]+/, '');
  // «Заголовок2» не считаем повтором заголовка: после него должен быть разделитель или пробел.
  if (rest !== '' && !/^[\s—–:,.-]/.test(rest) && TITLE_MEANINGFUL.test(rest[0]!)) return text;
  const separator = /^\s*[—–:,-]\s*/.exec(rest);
  let remainder: string;
  if (separator) {
    remainder = rest.slice(separator[0].length);
  } else if (/^\s+\p{L}/u.test(rest)) {
    const sentence = /[.!?]\s+/u.exec(rest);
    if (!sentence) return text;
    remainder = rest.slice(sentence.index + sentence[0].length);
  } else {
    return text;
  }
  if (remainder.trim().length < 40) return text;
  return remainder[0]!.toUpperCase() + remainder.slice(1);
}

/** Табличный текст: хотя бы в двух строках есть табуляция. */
export function isTabularText(text: string): boolean {
  return text.split(/\r?\n/).filter((line) => line.includes('\t')).length >= 2;
}

export type AnswerBlock = { type: 'p'; text: string } | { type: 'ul' | 'ol'; items: string[] };

const BULLET = /^\s*[-*•]\s+(.*)$/;
const NUMBERED = /^\s*\d+[.)]\s+(.*)$/;

/** Ответ AI → абзацы и маркированные/нумерованные списки. Только текст, без разметки. */
export function answerBlocks(text: string): AnswerBlock[] {
  const out: AnswerBlock[] = [];
  let paragraph: string[] = [];
  let list: { type: 'ul' | 'ol'; items: string[] } | null = null;
  const flushParagraph = () => {
    if (paragraph.length > 0) out.push({ type: 'p', text: paragraph.join('\n') });
    paragraph = [];
  };
  const flushList = () => {
    if (list) out.push(list);
    list = null;
  };
  for (const line of text.split(/\r?\n/)) {
    const bullet = BULLET.exec(line);
    const numbered = bullet ? null : NUMBERED.exec(line);
    if (bullet || numbered) {
      flushParagraph();
      const type = bullet ? 'ul' : 'ol';
      const item = (bullet ?? numbered)![1]!.trim();
      if (list && list.type === type) list.items.push(item);
      else {
        flushList();
        list = { type, items: [item] };
      }
      continue;
    }
    if (line.trim() === '') {
      flushParagraph();
      flushList();
      continue;
    }
    flushList();
    paragraph.push(line);
  }
  flushParagraph();
  flushList();
  return out;
}

/** 1 комментарий, 2 комментария, 5 комментариев. */
export function pluralComments(n: number): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return 'комментарий';
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'комментария';
  return 'комментариев';
}

/** После «из M»: из 1 комментария, из 21 комментария, из 5 комментариев. */
function genitiveComments(n: number): string {
  return n % 10 === 1 && n % 100 !== 11 ? 'комментария' : 'комментариев';
}

export function discussionLabel(d: Discussion | null): string | null {
  if (!d) return null;
  if (d.totalComments === null) return `сохранено ${d.savedComments} ${pluralComments(d.savedComments)}`;
  return `сохранено ${d.savedComments} из ${d.totalComments} ${genitiveComments(d.totalComments)}`;
}

type MarkFields = Pick<ListItem, 'cardOnly' | 'textTruncated' | 'discussion'> & Partial<Pick<ListItem, 'readLater' | 'kind' | 'private' | 'noteSource' | 'host'>>;

export function itemMarks(item: MarkFields): string[] {
  const marks: string[] = [];
  if (item.kind === 'note') {
    if (item.private) marks.push('приватная');
    if (item.noteSource === 'selection') marks.push(item.host ? `из выделения · ${item.host}` : 'из выделения');
    if (item.readLater) marks.push('прочитать позже');
    if (item.textTruncated) marks.push('текст обрезан');
    return marks;
  }
  if (item.readLater) marks.push('прочитать позже');
  if (item.cardOnly) marks.push('только карточка');
  if (item.textTruncated) marks.push('текст обрезан');
  const d = discussionLabel(item.discussion);
  if (d) marks.push(d);
  return marks;
}

export type MetaPart = { text: string; status?: boolean; danger?: boolean; host?: true };

type MetaFields = Pick<ListItem, 'kind' | 'type' | 'host' | 'noteSource' | 'createdAt'> &
  Partial<Pick<ListItem, 'private' | 'readLater' | 'cardOnly' | 'textTruncated' | 'discussion' | 'processing' | 'match'>>;

/**
 * Одна строка сведений для строки ленты, превью и «Похожих»: у закладки `сайт · тип · время`,
 * у заметки `заметка · время`, у заметки из выделения `заметка · из выделения · сайт · время`,
 * затем статусы словами. Часть с сайтом помечена `host: true`.
 * Отметка «прочитать позже» не повторяется в фильтре «Прочитать позже»; комментарии — только где разрешено.
 */
export function recordMeta(item: MetaFields, date: string, options: { filter?: RecordFilter; discussion?: boolean } = {}): MetaPart[] {
  const parts: MetaPart[] = [];
  const push = (text: string | null | undefined, status = false, danger = false, host = false) => {
    if (text) parts.push({ text, ...(status ? { status: true } : {}), ...(danger ? { danger: true } : {}), ...(host ? { host: true } : {}) });
  };
  if (item.kind === 'note') {
    push('заметка');
    if (item.noteSource === 'selection') push('из выделения', true);
    push(item.host, false, false, true);
  } else {
    push(item.host, false, false, true);
    push(typeLabel(item.type));
  }
  push(date);
  if (item.kind === 'note' && item.private === true) push('приватная', true);
  if (item.readLater === true && options.filter !== 'readLater') push('прочитать позже', true);
  if (item.match === 'meaning') push('по смыслу', true);
  if (item.processing === 'pending') push('обрабатывается', true);
  if (item.processing === 'error') push('ошибка обработки', true, true);
  if (item.kind !== 'note' && item.cardOnly === true) push('только карточка', true);
  if (item.textTruncated === true) push('текст обрезан', true);
  if (options.discussion === true && item.kind !== 'note') push(discussionLabel(item.discussion ?? null));
  return parts;
}

/** Текстовая строка сведений — для заголовков, подсказок и проверок. */
export function recordMetaText(item: MetaFields, date: string, options: { filter?: RecordFilter; discussion?: boolean } = {}): string {
  return recordMeta(item, date, options)
    .map((part) => part.text)
    .join(' · ');
}

/**
 * «Сохранено 1 марта 2026 · обновлено 3 марта 2026». «Обновлено» — только после «Обновить закладку»
 * (`refreshedAt`); правки «зачем» и «прочитать позже» метку не дают.
 */
export function savedLabel(createdAt: string, refreshedAt: string | null | undefined): string {
  const saved = `Сохранено ${formatDate(createdAt)}`;
  const refreshed = formatDate(refreshedAt);
  return refreshed ? `${saved} · обновлено ${refreshed}` : saved;
}

/** Строка статуса автосохранения заметки. */
export function autosaveLabel(status: 'idle' | 'pending' | 'saving' | 'saved' | 'error' | 'empty'): string {
  switch (status) {
    case 'pending':
    case 'saving':
      return 'Сохраняю…';
    case 'saved':
      return 'Сохранено';
    case 'error':
      return 'Не сохранено — повторю';
    default:
      return '';
  }
}

export const EMPTY_NOTE_HINT = 'Пустая заметка не сохраняется, чтобы убрать заметку — «Удалить»';

/** Ссылка на оригинал — только http/https. */
export function safeHref(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export type Segment = { text: string; hit: boolean };

/** Текст фрагмента → куски с пометкой совпадения. Диапазоны проверяются и сортируются, перекрытия склеиваются. */
export function splitByRanges(snippet: Snippet): Segment[] {
  const { text } = snippet;
  const ranges = snippet.ranges
    .filter(([a, b]) => Number.isInteger(a) && Number.isInteger(b) && a >= 0 && b > a && b <= text.length)
    .sort((x, y) => x[0] - y[0]);
  const out: Segment[] = [];
  let pos = 0;
  for (const [a, b] of ranges) {
    const start = Math.max(a, pos);
    if (b <= start) continue;
    if (start > pos) out.push({ text: text.slice(pos, start), hit: false });
    out.push({ text: text.slice(start, b), hit: true });
    pos = b;
  }
  if (pos < text.length) out.push({ text: text.slice(pos), hit: false });
  return out;
}

/** Сохранённый текст → абзацы (по пустой строке). */
export function paragraphs(text: string): string[] {
  return text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
}

// ---------- AI-обработка ----------

/** Тип по-русски: статья, обсуждение, сервис, инструмент, заметка, другое. */
export function typeLabel(type: RecordType | null | undefined): string | null {
  return type ? TYPE_LABELS[type] : null;
}

/** Откуда тип в карточке закладки. */
export function typeSourceLabel(source: TypeSource | null | undefined, type: RecordType | null | undefined): string {
  if (!type) return 'ещё не определён';
  switch (source) {
    case 'rule':
      return 'по правилу домена';
    case 'ai':
      return 'определил AI';
    case 'manual':
      return 'выбран вручную';
    case 'note':
      return 'заметка';
    default:
      return 'ещё не определён';
  }
}

/** «Всегда так для этого домена?» после ручной смены типа. */
export function ruleSuggestionText(s: RuleSuggestion): string {
  const type = TYPE_LABELS[s.type];
  if (s.kind === 'move') return `Всегда так для этого домена? Перенести ${s.domain} из «${TYPE_LABELS[s.from]}» в «${type}»?`;
  return `Всегда так для этого домена? Сделать ${s.domain} → ${type} правилом?`;
}

/** 1 записи, 2 записям, 5 записям, 11 записям, 21 записи. */
export function dativeRecords(n: number): string {
  return n % 10 === 1 && n % 100 !== 11 ? 'записи' : 'записям';
}

/** 1 запись получит, 3 записи получат, 5 записей получат. */
export function recordsWillGet(n: number): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return `${n} запись получит`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${n} записи получат`;
  return `${n} записей получат`;
}

/** У 1 записи, у 3 записей, у 5 записей, у 21 записи. */
export function genitiveRecords(n: number): string {
  return n % 10 === 1 && n % 100 !== 11 ? 'записи' : 'записей';
}

export function ruleApplyText(n: number, type: RuleType): string {
  return `Применить к остальным ${n} ${dativeRecords(n)} с этого домена? Они получат тип «${TYPE_LABELS[type]}» и обработаются заново.`;
}

export function ruleAppliedText(n: number): string {
  return `Готово: тип изменён у ${n} ${genitiveRecords(n)}.`;
}

export const RULE_SAVED_TEXT = 'Правило сохранено.';

export function ruleDismissedText(domain: string): string {
  return `Больше не предложу для ${domain}. Отменить отказ можно в настройках.`;
}

export function rulesEditorApplyText(n: number, domain: string, type: RuleType): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  const one = mod10 === 1 && mod100 !== 11;
  const few = mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14);
  const records = one ? 'сохранённая запись' : few ? 'сохранённые записи' : 'сохранённых записей';
  return `${n} ${records} с ${domain} ${one ? 'получит' : 'получат'} тип «${TYPE_LABELS[type]}». Применить?`;
}

export function rulesConflictText(domain: string, current: RuleType, next: RuleType): string {
  return `«${domain}» уже в «${TYPE_LABELS[current]}». Перенести в «${TYPE_LABELS[next]}»?`;
}

export function rulesExistsText(domain: string, current: RuleType): string {
  return `«${domain}» уже в «${TYPE_LABELS[current]}».`;
}

export function rulesDeleteText(domain: string): string {
  return `Удалить правило ${domain}? Тип уже сохранённых записей не изменится.`;
}

export const BAD_DOMAIN_TEXT = 'Неверный домен: нужен адрес вида example.com';

export const SIMILAR_TITLE = 'Похожие записи';
export const SIMILAR_PENDING_TEXT = 'Похожие подберутся через минуту';
export const SIMILAR_UNAVAILABLE_TEXT = 'Смысловой поиск недоступен — похожие не подобрать';
export const SIMILAR_EMPTY_TEXT = 'Похожих записей нет';

export const MAX_LIST_TAGS = 3;

/** До 3 тегов в списке. */
export function listTags(tags: string[] | undefined): string[] {
  return (tags ?? []).slice(0, MAX_LIST_TAGS);
}

/** Пометка обработки в списке: «обрабатывается» или «ошибка обработки». */
export function processingMark(state: ProcessingState | undefined): string | null {
  if (state === 'pending') return 'обрабатывается';
  if (state === 'error') return 'ошибка обработки';
  return null;
}

/** Пометка «по смыслу» — у найденных только по смыслу. */
export function matchMark(match: ListItem['match']): string | null {
  return match === 'meaning' ? 'по смыслу' : null;
}

export const FTS_FALLBACK_NOTICE = 'Смысловой поиск недоступен, показан полнотекстовый';
export const SEMANTIC_LOADING_NOTICE = 'Смысловой поиск загружается — пока по словам';
export const SEMANTIC_READY_TEXT = 'Смысловой поиск готов — обновить выдачу';

/** Плашка о смысловом поиске: только когда сервер сам сказал, что ответ полнотекстовый. */
export function semanticNotice(response: Pick<SearchResponse, 'semantic'> | null | undefined): string | null {
  if (response?.semantic === 'loading') return SEMANTIC_LOADING_NOTICE;
  if (response?.semantic === 'unavailable') return FTS_FALLBACK_NOTICE;
  return null;
}

/** Подсказка под переключателем «Приватная»: что будет с текстом при текущем состоянии. */
export function privateHint(isPrivate: boolean): string {
  return isPrivate
    ? 'Приватная: текст не уходит AI-провайдеру.'
    : 'Текст от 200 знаков уходит AI-провайдеру для пересказа. Если это личное — включите «Приватная».';
}

export type PrivacyNotice = { text: string; sent: boolean };

const SENT_DAY = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long' });
const SENT_TIME = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' });

/**
 * Подпись у включённого переключателя «Приватная»: получил ли AI текст и когда.
 * «Успели» — только если сервер в этом редакторе подтвердил включение (`confirmed`) и отправок нет:
 * у старых заметок пустое `aiSentAt` не доказывает, что текст не уходил (до миграции 008 это не записывалось).
 * `null` — подписи нет.
 */
export function privacyNotice(isPrivate: boolean, aiSentAt: string | null, confirmed = false): PrivacyNotice | null {
  if (!isPrivate) return null;
  if (aiSentAt === null) return confirmed ? { text: 'Успели: AI этот текст не получал.', sent: false } : null;
  const ms = Date.parse(aiSentAt);
  if (Number.isNaN(ms)) return { text: 'AI получил этот текст. Отозвать его нельзя.', sent: true };
  const date = new Date(ms);
  return { text: `AI получил этот текст ${SENT_DAY.format(date)} в ${SENT_TIME.format(date)}. Отозвать его нельзя.`, sent: true };
}

/** Статус обработки в карточке. Приватная заметка — отдельная подпись на странице заметки. */
export function processingStatus(r: Pick<FullRecord, 'processing' | 'processingError' | 'aiConfigured' | 'private' | 'ai'>): string | null {
  if (r.processing === 'pending') return 'Обрабатывается…';
  if (r.processing === 'error') return `Ошибка обработки: ${r.processingError ?? 'неизвестная причина'}`;
  if (r.processing === 'off' && !r.aiConfigured && !r.private && r.ai === null) return 'AI не настроен';
  return null;
}

const DAY_MONTH_LABEL = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long' });

/** «22 ноября» — день и месяц без года. */
export function formatDayMonth(iso: string | null | undefined): string {
  if (!iso) return '';
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? '' : DAY_MONTH_LABEL.format(new Date(ms)).replace(/\s*г\.$/, '');
}

/** Подпись над текстом страницы: «Текст страницы · сохранён 22 ноября», после обновления — «обновлён». */
export function pageTextLabel(r: Pick<FullRecord, 'cardOnly' | 'createdAt' | 'refreshedAt'>): string | null {
  if (r.cardOnly) return null;
  const refreshed = formatDayMonth(r.refreshedAt);
  if (refreshed) return `Текст страницы · обновлён ${refreshed}`;
  const saved = formatDayMonth(r.createdAt);
  return saved ? `Текст страницы · сохранён ${saved}` : 'Текст страницы';
}

/** У «сервиса» и «другого» (и записи без типа) текст страницы по умолчанию свёрнут. */
export function collapsesText(type: FullRecord['type']): boolean {
  return type === null || type === 'service' || type === 'other';
}

const WORDS = /[^\s]+/gu;

/** Слов в тексте — по пробелам. */
export function countWords(text: string): number {
  return text.match(WORDS)?.length ?? 0;
}

/** 1 слово, 2 слова, 5 слов; 11 — слов, 21 — слово. */
export function pluralWords(n: number): string {
  return pluralRu(n, ['слово', 'слова', 'слов']);
}

/** «~1 слово», «~104 → ~100 слов»: до 100 точно, от 100 — до десятков. */
export function wordCountLabel(n: number): string {
  const rounded = n >= 100 ? Math.round(n / 10) * 10 : n;
  return `~${rounded} ${pluralWords(rounded)}`;
}

/** Описание в карточке: пересказ AI, пока его нет — описание со страницы. */
export function cardDescription(r: Pick<FullRecord, 'ai' | 'card'>): { text: string; fromAi: boolean } | null {
  if (r.ai) return { text: r.ai.summary, fromAi: true };
  return r.card.description ? { text: r.card.description, fromAi: false } : null;
}

/** Поля по типу: «Что делает», «Для чего», «Распространение»; у обсуждения — «О чём тред». */
export function fieldRows(type: RecordType | null, fields: AiFields | undefined): [string, string][] {
  if (!fields) return [];
  const rows: [string, string | null | undefined][] = [];
  if (type === 'service' || type === 'tool') {
    rows.push(['Что делает', fields.what], ['Для чего', fields.useFor], ['Распространение', fields.pricing ? PRICING_LABELS[fields.pricing] : null]);
  } else if (type === 'discussion') {
    rows.push(['О чём тред', fields.about]);
  }
  return rows.filter((r): r is [string, string] => typeof r[1] === 'string' && r[1] !== '');
}

/** «Главные мысли» обсуждения. */
export function keyPoints(type: RecordType | null, fields: AiFields | undefined): string[] {
  return type === 'discussion' && Array.isArray(fields?.keyPoints) ? fields.keyPoints : [];
}

export const EMBED_STATE_LABELS = {
  idle: 'модель не загружена — загрузится при первом поиске',
  loading: 'модель загружается…',
  loaded: 'модель загружена',
  unavailable: 'модель недоступна',
} as const;

/** «Смысловой поиск»: состояние модели словами, название — в скобках; причина недоступности — после двоеточия. */
export function embedStateText(e: { model: string; state: keyof typeof EMBED_STATE_LABELS; reason: string | null }): string {
  const model = e.model.trim();
  const suffix = model === '' ? '' : ` (${model})`;
  if (e.state === 'unavailable') return `модель недоступна${suffix}${e.reason ? `: ${e.reason}` : ''}`;
  return `${EMBED_STATE_LABELS[e.state]}${suffix}`;
}

/** Подпись состояния AI: «Настроен (модель)» или подсказка, куда добавить ключ. */
export function aiStateLabel(ai: ProcessingResponse['ai'], configFile: string | null): string {
  if (ai.configured) return `Настроен (${ai.model})`;
  return `Не настроен: добавьте ключ в ai.processing.apiKey в ${configFile ?? '<папка>/config.json'} и перезапустите сервер`;
}

// ---------- размеры данных и снимки ----------

const BYTE_UNITS = ['Б', 'КБ', 'МБ', 'ГБ', 'ТБ'] as const;

/** Б, КБ, МБ, ГБ по основанию 1024: «512 Б», «1,5 КБ», «12 МБ», «1,2 ГБ». */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 Б';
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < BYTE_UNITS.length - 1) {
    value /= 1024;
    unit++;
  }
  if (unit === 0) return `${Math.round(value)} Б`;
  const rounded = value < 10 ? Math.round(value * 10) / 10 : Math.round(value);
  const text = Number.isInteger(rounded) ? String(rounded) : String(rounded).replace('.', ',');
  return `${text} ${BYTE_UNITS[unit]}`;
}

/** Общее склонение: 1 закладка, 3 закладки, 5 закладок; 11 — как 5, 21 — как 1. */
export function pluralRu(n: number, forms: readonly [string, string, string]): string {
  const mod10 = Math.abs(n) % 10;
  const mod100 = Math.abs(n) % 100;
  if (mod10 === 1 && mod100 !== 11) return forms[0];
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return forms[1];
  return forms[2];
}

/** «Смотрю 1 запись», «Смотрю 2 записи», «Смотрю 5 записей». */
export function lookingText(n: number): string {
  return `Смотрю ${n} ${pluralRu(n, ['запись', 'записи', 'записей'])}`;
}

/** «Ещё 1 просмотренная запись», «Ещё 2 просмотренные записи», «Ещё 5 просмотренных записей». */
export function moreSourcesText(n: number): string {
  return `Ещё ${n} ${pluralRu(n, ['просмотренная запись', 'просмотренные записи', 'просмотренных записей'])}`;
}

export const pluralBookmarks = (n: number): string => pluralRu(n, ['закладка', 'закладки', 'закладок']);
export const pluralNotes = (n: number): string => pluralRu(n, ['заметка', 'заметки', 'заметок']);
export const pluralFiles = (n: number): string => pluralRu(n, ['файл', 'файла', 'файлов']);

export type RecordsCountPart = { text: string; danger?: boolean };

/**
 * Строка о записях в «Обработке»: «26 записей (23 закладки, 3 заметки), все обработаны»;
 * с очередью или ошибками — «…: обработано 23, в очереди 2, с ошибками 1» (нулевые части не пишутся).
 * Пока `/api/storage` не ответил — без скобок.
 */
export function recordsLineParts(records: RecordsProcessingCounts, storage: { bookmarks: number; notes: number } | null): RecordsCountPart[] {
  const parts: RecordsCountPart[] = [{ text: `${records.total} ${pluralRu(records.total, ['запись', 'записи', 'записей'])}` }];
  // Скобки — только когда данные storage согласованы с общим числом записей; иначе следующий опрос вернёт их сам.
  if (storage && storage.bookmarks + storage.notes === records.total) {
    parts.push({ text: ` (${storage.bookmarks} ${pluralBookmarks(storage.bookmarks)}, ${storage.notes} ${pluralNotes(storage.notes)})` });
  }
  if (records.queued === 0 && records.failed === 0) {
    parts.push({ text: ', все обработаны' });
    return parts;
  }
  // Нулевые части не пишутся: «обработано 23, в очереди 2, с ошибками 1», при ready = 0 — «в очереди 1».
  const tail: RecordsCountPart[] = [];
  if (records.ready > 0) tail.push({ text: `обработано ${records.ready}` });
  if (records.queued > 0) tail.push({ text: `в очереди ${records.queued}` });
  if (records.failed > 0) tail.push({ text: `с ошибками ${records.failed}`, danger: true });
  parts.push({ text: ': ' });
  tail.forEach((part, i) => {
    if (i > 0) parts.push({ text: ', ' });
    parts.push(part);
  });
  return parts;
}

/** Текст строки о записях — для проверок и подсказок. */
export function recordsLineText(records: RecordsProcessingCounts, storage: { bookmarks: number; notes: number } | null): string {
  return recordsLineParts(records, storage)
    .map((part) => part.text)
    .join('');
}

export function storageSnapshotsText(bytes: number, count: number): string {
  return `Снимки — ${formatBytes(bytes)}, ${count} шт.`;
}

export const STORAGE_HINT =
  'Снимок базы делается раз в сутки, хранятся последние 3. Миниатюры в снимок не входят. Копию папки данных на другой диск (Time Machine) делайте сами.';

export const BACKUP_BUSY_TEXT = 'Делаю снимок…';
export const BACKUP_EMPTY_TEXT = 'Снимков ещё нет';

const DATE_TIME = new Intl.DateTimeFormat('ru-RU', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

/** «1 марта 2026, 14:05» — локальное время. */
export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? '' : DATE_TIME.format(new Date(ms)).replace(/\s*г\.\s*/, ', ').replace(', в ', ', ');
}

export function backupDoneText(name: string): string {
  return `Снимок сохранён: ${name}`;
}

/** 409 — уже идёт; 507 — мало места; остальное (сеть, 5xx) — сервер недоступен. */
export function backupFailureText(status: number, freeBytes?: number): string {
  if (status === 409) return 'Снимок уже делается';
  if (status === 507) return `Мало места на диске: свободно ${formatBytes(freeBytes ?? 0)}`;
  return 'Снимок не сделан: сервер недоступен';
}

/** Счётчики очереди по обоим видам задач: в очереди, в работе, с ошибками, готово. */
export function queueCounters(jobs: ProcessingResponse['jobs']): { label: string; value: number }[] {
  const sum = (s: 'pending' | 'running' | 'error' | 'done') => jobs.ai[s] + jobs.embed[s];
  return [
    { label: 'В очереди', value: sum('pending') },
    { label: 'В работе', value: sum('running') },
    { label: 'С ошибками', value: sum('error') },
    { label: 'Готово', value: sum('done') },
  ];
}


/** Строка «Версия плагина» в настройках: что прислал плагин и что собрано в `apps/extension/dist`. */
export function extensionVersionText(ext: ProcessingResponse['extension'] | undefined): { text: string; problem: boolean } {
  if (!ext) return { text: 'Версия плагина: неизвестна.', problem: false };
  const { version, seenAt, built } = ext;
  if (!version) {
    const builtPart = built ? ` Собрана версия ${built}.` : '';
    return { text: `Версия плагина: пока неизвестна — сохраните страницу или нажмите «Проверить соединение» в настройках плагина.${builtPart}`, problem: false };
  }
  const when = formatDateTime(seenAt);
  const seen = `Версия плагина: ${version}${when ? ` (запрос ${when})` : ''}.`;
  if (built && built !== version) return { text: `${seen} Собрана ${built} — перезагрузите плагин в about:debugging.`, problem: true };
  return { text: seen, problem: false };
}
