import { noteTitle as sharedNoteTitle, type AiFields, type NoteSource, type ProcessingResponse, type Discussion, type FullRecord, type ListItem, type ProcessingState, type RecordFilter, type RecordType, type RecordsProcessingCounts, type RuleSuggestion, type RuleType, type SearchResponse, type Snippet, type TypeSource } from '@workdesk/shared';

import { dateFormat, getLang, m, plural, type PluralForms } from './i18n';

/** Заголовок заметки по первой строке; пустой — «Заметка» на языке интерфейса. */
export function noteTitle(text: string): string {
  return sharedNoteTitle(text, m().record.noteFallback);
}

/** Заголовок страницы заметки: у заметки из выделения — серверный (AI или вкладка), у своей — живой по первой строке. */
export function noteHeading({ noteSource, recordTitle, text, isNew }: { noteSource: NoteSource | null; recordTitle: string | null; text: string; isNew: boolean }): string {
  if (noteSource === 'selection') return recordTitle?.trim() || m().record.noteFallback;
  if (text.trim() === '') return isNew ? m().record.newNote : m().record.noteFallback;
  return noteTitle(text);
}

/** Подписи, даты, «N из M». Чистые функции. */

/** Видимый h1 нужен заметке из выделения: её заголовок не совпадает с первой строкой текста. */
export function showsVisibleHeading(note: { noteSource: NoteSource | null } | null): boolean {
  return note?.noteSource === 'selection';
}

const DAY_MONTH_YEAR_OPTIONS: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'long', year: 'numeric' };
const DAY_MONTH_OPTIONS: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'long' };
const timeOptions = (): Intl.DateTimeFormatOptions => ({ hour: getLang() === 'ru' ? '2-digit' : 'numeric', minute: '2-digit' });
const TIME = { format: (d: Date): string => dateFormat(timeOptions()).format(d) };

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? '' : m().date.stripYear(dateFormat(DAY_MONTH_YEAR_OPTIONS).format(new Date(ms)));
}

export type FeedGroup = string;

const WEEKDAY = { format: (d: Date): string => dateFormat({ weekday: 'short' }).format(d) };
const MONTH = { format: (d: Date): string => dateFormat({ month: 'long' }).format(d) };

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
  if (Number.isNaN(ms)) return m().date.noDate;
  const today = startOfDay(now);
  if (ms >= today) return m().date.today;
  if (ms >= daysBefore(now, 1)) return m().date.yesterday;
  if (ms >= daysBefore(now, 6)) return m().date.thisWeek;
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
  const { today, yesterday, thisWeek, todayPrefix, yesterdayPrefix } = m().date;
  if (group === today || group === yesterday) {
    const prefix = grouped ? '' : group === today ? todayPrefix : yesterdayPrefix;
    return `${prefix}${TIME.format(date)}`;
  }
  if (group === thisWeek) return `${WEEKDAY.format(date)}, ${TIME.format(date)}`;
  return m().date.stripYear(dateFormat(date.getFullYear() === now.getFullYear() ? DAY_MONTH_OPTIONS : DAY_MONTH_YEAR_OPTIONS).format(date));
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

const pl = (n: number, forms: PluralForms): string => plural(getLang(), n, forms);
const fill = (text: string, n: number): string => text.replace('{n}', String(n));

/** 1 комментарий, 2 комментария, 5 комментариев. */
export function pluralComments(n: number): string {
  return pl(n, m().plural.comments);
}

export function discussionLabel(d: Discussion | null): string | null {
  if (!d) return null;
  if (d.totalComments === null) return m().marks.saved(d.savedComments, null, pluralComments(d.savedComments));
  return m().marks.saved(d.savedComments, d.totalComments, pl(d.totalComments, m().plural.commentsOf));
}

type MarkFields = Pick<ListItem, 'cardOnly' | 'textTruncated' | 'discussion'> & Partial<Pick<ListItem, 'readLater' | 'kind' | 'private' | 'noteSource' | 'host'>>;

export function itemMarks(item: MarkFields): string[] {
  const marks: string[] = [];
  const k = m().marks;
  if (item.kind === 'note') {
    if (item.private) marks.push(k.private);
    if (item.noteSource === 'selection') marks.push(item.host ? k.fromSelectionHost(item.host) : k.fromSelection);
    if (item.readLater) marks.push(k.readLater);
    if (item.textTruncated) marks.push(k.truncated);
    return marks;
  }
  if (item.readLater) marks.push(k.readLater);
  if (item.cardOnly) marks.push(k.cardOnly);
  if (item.textTruncated) marks.push(k.truncated);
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
  const k = m().marks;
  const push = (text: string | null | undefined, status = false, danger = false, host = false) => {
    if (text) parts.push({ text, ...(status ? { status: true } : {}), ...(danger ? { danger: true } : {}), ...(host ? { host: true } : {}) });
  };
  if (item.kind === 'note') {
    push(k.note);
    if (item.noteSource === 'selection') push(k.fromSelection, true);
    push(item.host, false, false, true);
  } else {
    push(item.host, false, false, true);
    push(typeLabel(item.type));
  }
  push(date);
  if (item.kind === 'note' && item.private === true) push(k.private, true);
  if (item.readLater === true && options.filter !== 'readLater') push(k.readLater, true);
  if (item.match === 'meaning') push(k.byMeaning, true);
  if (item.processing === 'pending') push(k.pending, true);
  if (item.processing === 'error') push(k.error, true, true);
  if (item.kind !== 'note' && item.cardOnly === true) push(k.cardOnly, true);
  if (item.textTruncated === true) push(k.truncated, true);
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
  const saved = m().record.savedOn(formatDate(createdAt));
  const refreshed = formatDate(refreshedAt);
  return refreshed ? m().record.refreshedOn(saved, refreshed) : saved;
}

/** Строка статуса автосохранения заметки. */
export function autosaveLabel(status: 'idle' | 'pending' | 'saving' | 'saved' | 'error' | 'empty'): string {
  switch (status) {
    case 'pending':
    case 'saving':
      return m().note.autosaveSaving;
    case 'saved':
      return m().note.autosaveSaved;
    case 'error':
      return m().note.autosaveError;
    default:
      return '';
  }
}

export const emptyNoteHint = (): string => m().note.emptyHint;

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
  return type ? m().types[type] : null;
}

/** Откуда тип в карточке закладки. */
export function typeSourceLabel(source: TypeSource | null | undefined, type: RecordType | null | undefined): string {
  const r = m().rules;
  if (!type) return r.typeUnknown;
  switch (source) {
    case 'rule':
      return r.sourceRule;
    case 'ai':
      return r.sourceAi;
    case 'manual':
      return r.sourceManual;
    case 'note':
      return r.sourceNote;
    default:
      return r.typeUnknown;
  }
}

/** «Всегда так для этого домена?» после ручной смены типа. */
export function ruleSuggestionText(s: RuleSuggestion): string {
  const types = m().types;
  if (s.kind === 'move') return m().rules.suggestMove(s.domain, types[s.from], types[s.type]);
  return m().rules.suggestAdd(s.domain, types[s.type]);
}

/** 1 записи, 2 записям, 5 записям, 11 записям, 21 записи. */
export function dativeRecords(n: number): string {
  return pl(n, m().plural.recordsDative);
}

/** 1 запись получит, 3 записи получат, 5 записей получат. */
export function recordsWillGet(n: number): string {
  return fill(pl(n, m().plural.recordsWillGet), n);
}

/** У 1 записи, у 3 записей, у 5 записей, у 21 записи. */
export function genitiveRecords(n: number): string {
  return pl(n, m().plural.recordsGenitive);
}

export function ruleApplyText(n: number, type: RuleType): string {
  return m().rules.apply(n, dativeRecords(n), m().types[type]);
}

export function ruleAppliedText(n: number): string {
  return m().rules.applied(n, genitiveRecords(n));
}

export const ruleSavedText = (): string => m().rules.saved;

export function ruleDismissedText(domain: string): string {
  return m().rules.dismissed(domain);
}

export function rulesEditorApplyText(n: number, domain: string, type: RuleType): string {
  const p = m().plural;
  return m().rules.editorApply(n, pl(n, p.savedRecords), domain, pl(n, p.willGet), m().types[type]);
}

export function rulesConflictText(domain: string, current: RuleType, next: RuleType): string {
  return m().rules.conflict(domain, m().types[current], m().types[next]);
}

export function rulesExistsText(domain: string, current: RuleType): string {
  return m().rules.exists(domain, m().types[current]);
}

export function rulesDeleteText(domain: string): string {
  return m().rules.deleteConfirm(domain);
}

export const badDomainText = (): string => m().rules.badDomain;

export const similarTitle = (): string => m().similar.title;
export const similarPendingText = (): string => m().similar.pending;
export const similarUnavailableText = (): string => m().similar.unavailable;
export const similarEmptyText = (): string => m().similar.empty;

export const MAX_LIST_TAGS = 3;

/** До 3 тегов в списке. */
export function listTags(tags: string[] | undefined): string[] {
  return (tags ?? []).slice(0, MAX_LIST_TAGS);
}

/** Пометка обработки в списке: «обрабатывается» или «ошибка обработки». */
export function processingMark(state: ProcessingState | undefined): string | null {
  if (state === 'pending') return m().marks.pending;
  if (state === 'error') return m().marks.error;
  return null;
}

/** Пометка «по смыслу» — у найденных только по смыслу. */
export function matchMark(match: ListItem['match']): string | null {
  return match === 'meaning' ? m().marks.byMeaning : null;
}

export const ftsFallbackNotice = (): string => m().search.ftsFallback;
export const semanticLoadingNotice = (): string => m().search.semanticLoading;
export const semanticReadyText = (): string => m().search.semanticReady;

/** Плашка о смысловом поиске: только когда сервер сам сказал, что ответ полнотекстовый. */
export function semanticNotice(response: Pick<SearchResponse, 'semantic'> | null | undefined): string | null {
  if (response?.semantic === 'loading') return semanticLoadingNotice();
  if (response?.semantic === 'unavailable') return ftsFallbackNotice();
  return null;
}

/** Подсказка под переключателем «Приватная»: что будет с текстом при текущем состоянии. */
export function privateHint(isPrivate: boolean): string {
  return isPrivate ? m().note.privateOn : m().note.privateOff;
}

export type PrivacyNotice = { text: string; sent: boolean };


/**
 * Подпись у включённого переключателя «Приватная»: получил ли AI текст и когда.
 * «Успели» — только если сервер в этом редакторе подтвердил включение (`confirmed`) и отправок нет:
 * у старых заметок пустое `aiSentAt` не доказывает, что текст не уходил (до миграции 008 это не записывалось).
 * `null` — подписи нет.
 */
export function privacyNotice(isPrivate: boolean, aiSentAt: string | null, confirmed = false): PrivacyNotice | null {
  if (!isPrivate) return null;
  if (aiSentAt === null) return confirmed ? { text: m().note.notSent, sent: false } : null;
  const ms = Date.parse(aiSentAt);
  if (Number.isNaN(ms)) return { text: m().note.sentUnknown, sent: true };
  const date = new Date(ms);
  return { text: m().note.sentAt(dateFormat(DAY_MONTH_OPTIONS).format(date), TIME.format(date)), sent: true };
}

/** Статус обработки в карточке. Приватная заметка — отдельная подпись на странице заметки. */
export function processingStatus(r: Pick<FullRecord, 'processing' | 'processingError' | 'aiConfigured' | 'private' | 'ai'>): string | null {
  if (r.processing === 'pending') return m().record.processing;
  if (r.processing === 'error') return m().record.processingError(r.processingError ?? m().record.unknownReason);
  if (r.processing === 'off' && !r.aiConfigured && !r.private && r.ai === null) return m().record.aiOff;
  return null;
}

/** «22 ноября» — день и месяц без года. */
export function formatDayMonth(iso: string | null | undefined): string {
  if (!iso) return '';
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? '' : m().date.stripYear(dateFormat(DAY_MONTH_OPTIONS).format(new Date(ms)));
}

/** Подпись над текстом страницы: «Текст страницы · сохранён 22 ноября», после обновления — «обновлён». */
export function pageTextLabel(r: Pick<FullRecord, 'cardOnly' | 'createdAt' | 'refreshedAt'>): string | null {
  if (r.cardOnly) return null;
  const refreshed = formatDayMonth(r.refreshedAt);
  if (refreshed) return m().record.pageTextRefreshed(refreshed);
  const saved = formatDayMonth(r.createdAt);
  return saved ? m().record.pageTextSaved(saved) : m().record.pageText;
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
  return pl(n, m().plural.words);
}

/** «~1 слово», «~104 → ~100 слов»: до 100 точно, от 100 — до десятков. */
export function wordCountLabel(n: number): string {
  const rounded = n >= 100 ? Math.round(n / 10) * 10 : n;
  return m().record.approxWords(rounded, pluralWords(rounded));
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
    const r = m().record;
    rows.push([r.fieldWhat, fields.what], [r.fieldUseFor, fields.useFor], [r.fieldPricing, fields.pricing ? m().pricing[fields.pricing] : null]);
  } else if (type === 'discussion') {
    rows.push([m().record.fieldAbout, fields.about]);
  }
  return rows.filter((r): r is [string, string] => typeof r[1] === 'string' && r[1] !== '');
}

/** «Главные мысли» обсуждения. */
export function keyPoints(type: RecordType | null, fields: AiFields | undefined): string[] {
  return type === 'discussion' && Array.isArray(fields?.keyPoints) ? fields.keyPoints : [];
}

export type EmbedState = 'idle' | 'loading' | 'loaded' | 'unavailable';

export function embedStateLabel(state: EmbedState): string {
  const t = m().settings;
  return { idle: t.embedIdle, loading: t.embedLoading, loaded: t.embedLoaded, unavailable: t.embedUnavailable }[state];
}

/** «Смысловой поиск»: состояние модели словами, название — в скобках; причина недоступности — после двоеточия. */
export function embedStateText(e: { model: string; state: EmbedState; reason: string | null }): string {
  const model = e.model.trim();
  const suffix = model === '' ? '' : ` (${model})`;
  if (e.state === 'unavailable') return `${m().settings.embedUnavailable}${suffix}${e.reason ? `: ${e.reason}` : ''}`;
  return `${embedStateLabel(e.state)}${suffix}`;
}

/** Подпись состояния AI: «Настроен (модель)» или подсказка, куда добавить ключ. */
export function aiStateLabel(ai: ProcessingResponse['ai'], configFile: string | null): string {
  if (ai.configured) return m().settings.aiConfigured(ai.model);
  return m().settings.aiNotConfigured(configFile ?? m().settings.defaultConfigPath);
}

// ---------- размеры данных и снимки ----------

/** Б, КБ, МБ, ГБ по основанию 1024: «512 Б», «1,5 КБ», «12 МБ», «1,2 ГБ». */
export function formatBytes(bytes: number): string {
  const units = m().settings.bytes;
  if (!Number.isFinite(bytes) || bytes <= 0) return `0 ${units[0]}`;
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  if (unit === 0) return `${Math.round(value)} ${units[0]}`;
  const rounded = value < 10 ? Math.round(value * 10) / 10 : Math.round(value);
  const text = Number.isInteger(rounded) ? String(rounded) : String(rounded).replace('.', m().settings.decimal);
  return `${text} ${units[unit]}`;
}

/** «Смотрю 1 запись», «Смотрю 2 записи», «Смотрю 5 записей». */
export function lookingText(n: number): string {
  return m().ask.looking(n, pl(n, m().plural.records));
}

/** «Ещё 1 просмотренная запись», «Ещё 2 просмотренные записи», «Ещё 5 просмотренных записей». */
export function moreSourcesText(n: number): string {
  return m().ask.moreSources(n, pl(n, m().plural.viewedRecords));
}

export const pluralBookmarks = (n: number): string => pl(n, m().plural.bookmarks);
export const pluralNotes = (n: number): string => pl(n, m().plural.notes);
export const pluralFiles = (n: number): string => pl(n, m().plural.files);

export type RecordsCountPart = { text: string; danger?: boolean };

/**
 * Строка о записях в «Обработке»: «26 записей (23 закладки, 3 заметки), все обработаны»;
 * с очередью или ошибками — «…: обработано 23, в очереди 2, с ошибками 1» (нулевые части не пишутся).
 * Пока `/api/storage` не ответил — без скобок.
 */
export function recordsLineParts(records: RecordsProcessingCounts, storage: { bookmarks: number; notes: number } | null): RecordsCountPart[] {
  const parts: RecordsCountPart[] = [{ text: `${records.total} ${pl(records.total, m().plural.records)}` }];
  // Скобки — только когда данные storage согласованы с общим числом записей; иначе следующий опрос вернёт их сам.
  if (storage && storage.bookmarks + storage.notes === records.total) {
    parts.push({ text: ` (${storage.bookmarks} ${pluralBookmarks(storage.bookmarks)}, ${storage.notes} ${pluralNotes(storage.notes)})` });
  }
  if (records.queued === 0 && records.failed === 0) {
    parts.push({ text: m().settings.recordsAllDone });
    return parts;
  }
  // Нулевые части не пишутся: «обработано 23, в очереди 2, с ошибками 1», при ready = 0 — «в очереди 1».
  const tail: RecordsCountPart[] = [];
  if (records.ready > 0) tail.push({ text: m().settings.recordsReady(records.ready) });
  if (records.queued > 0) tail.push({ text: m().settings.recordsQueued(records.queued) });
  if (records.failed > 0) tail.push({ text: m().settings.recordsFailed(records.failed), danger: true });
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
  return m().settings.snapshots(formatBytes(bytes), count);
}

export const storageHint = (): string => m().settings.storageHint;

export const backupBusyText = (): string => m().settings.backupBusy;
export const backupEmptyText = (): string => m().settings.backupEmpty;

/** «1 марта 2026, 14:05» — локальное время. */
export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? '' : m().date.dateTime(dateFormat({ ...DAY_MONTH_YEAR_OPTIONS, ...timeOptions() }).format(new Date(ms)));
}

export function backupDoneText(name: string): string {
  return m().settings.backupDone(name);
}

/** 409 — уже идёт; 507 — мало места; остальное (сеть, 5xx) — сервер недоступен. */
export function backupFailureText(status: number, freeBytes?: number): string {
  if (status === 409) return m().settings.backupRunning;
  if (status === 507) return m().settings.backupNoSpace(formatBytes(freeBytes ?? 0));
  return m().settings.backupFailed;
}

/** Счётчики очереди по обоим видам задач: в очереди, в работе, с ошибками, готово. */
export function queueCounters(jobs: ProcessingResponse['jobs']): { label: string; value: number }[] {
  const sum = (s: 'pending' | 'running' | 'error' | 'done') => jobs.ai[s] + jobs.embed[s];
  return [
    { label: m().settings.queuePending, value: sum('pending') },
    { label: m().settings.queueRunning, value: sum('running') },
    { label: m().settings.queueError, value: sum('error') },
    { label: m().settings.queueDone, value: sum('done') },
  ];
}


/** Строка «Версия плагина» в настройках: что прислал плагин и что собрано в `apps/extension/dist`. */
export function extensionVersionText(ext: ProcessingResponse['extension'] | undefined): { text: string; problem: boolean } {
  if (!ext) return { text: m().settings.versionUnknown, problem: false };
  const { version, seenAt, built } = ext;
  if (!version) {
    return { text: m().settings.versionPending(built ?? ''), problem: false };
  }
  const when = formatDateTime(seenAt);
  const seen = m().settings.versionSeen(version, when);
  if (built && built !== version) return { text: m().settings.versionStale(seen, built), problem: true };
  return { text: seen, problem: false };
}
