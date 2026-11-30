import { type Lang, type AskMode, type AskSource, type ListItem } from '@workdesk/shared';
import { sanitize } from '../ai/prompt';
import { t } from '../i18n';
import { getLanguage } from '../settings/language';
import type { EmbedService } from '../embed/service';
import type { RecordsRepo } from '../records/repo';
import { searchRecords, type VectorHit } from '../search/hybrid';
import { parseQuery } from '../search/query';
import { matcher, snippetAround } from '../search/snippet';

/**
 * Источники вопроса для «Спросить AI»: гибридный поиск, отбрасывание приватных записей до сборки,
 * не больше 8 записей и 24 000 символов. Каждая запись уходит заголовком, хостом, типом, пересказом
 * и максимум двумя фрагментами по 1 200 символов; адрес страницы и текст целиком — нет.
 */

export const ASK_MAX_RECORDS = 8;
export const ASK_CONTEXT_CHARS = 24_000;
export const ASK_FRAGMENT_CHARS = 1_200;
export const ASK_FRAGMENTS_PER_RECORD = 2;
/** После простоя модель загружается заново: поиску вопроса ждём 15 с, а не 3. */
export const ASK_QUERY_TIMEOUT_MS = 15_000;
/** Сколько записей просить у поиска, чтобы после отбрасывания приватных осталось до 8. */
const ASK_SEARCH_LIMIT = 50;

export type AskContextSource = AskSource & {
  summary: string | null;
  fragments: string[];
  /** Готовый блок для сообщения модели (вместе с разделителями). */
  block: string;
};

export type AskContext = { mode: AskMode; sources: AskContextSource[]; chars: number };

export type AskContextDeps = {
  repo: RecordsRepo;
  embed: EmbedService | null;
  aiConfigured?: boolean;
  /** Строгий поиск без мягкого добора — для замера. */
  soft?: boolean;
  /** Язык подписей источника; по умолчанию — сохранённый в базе. */
  lang?: Lang;
};

const DELIMITERS: [RegExp, string][] = [
  [/<<<\s*QUESTION/gi, '<<QUESTION'],
  [/QUESTION\s*>>>/gi, 'QUESTION>>'],
  [/<<<\s*SOURCE/gi, '<<SOURCE'],
  [/SOURCE\s*\d*\s*>>>/gi, 'SOURCE>>'],
  [/<<<\s*PAGE/gi, '<<PAGE'],
  [/PAGE\s*>>>/gi, 'PAGE>>'],
];

/** Разделители внутри текста не могут «закрыть» блок данных. */
export function sanitizeAsk(value: string): string {
  let out = sanitize(value);
  for (const [re, replacement] of DELIMITERS) out = out.replace(re, replacement);
  return out;
}

function headChars(text: string, max: number): string {
  if (text.length <= max) return text;
  let cut = text.slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
  return cut;
}

function sourceBlock(s: Omit<AskContextSource, 'block'>, lang: Lang): string {
  const label = t(lang).askLabels;
  const lines = [`<<<SOURCE ${s.n}`, `${label.title}: ${sanitizeAsk(s.title)}`];
  if (s.host) lines.push(`${label.site}: ${sanitizeAsk(s.host)}`);
  if (s.type !== '') lines.push(`${label.type}: ${s.type}`);
  if (s.summary) lines.push(`${label.summary}: ${sanitizeAsk(s.summary)}`);
  s.fragments.forEach((fragment, i) => {
    lines.push(`${i === 0 ? label.fragment : label.fragment2}:`);
    lines.push(sanitizeAsk(fragment));
  });
  lines.push(`SOURCE ${s.n}>>>`);
  return lines.join('\n');
}

/** Фрагменты записи: лучшие из той же выборки KNN, а если запись нашлась только словами — вокруг совпадения. */
function fragmentsOf(item: ListItem, text: string, hits: VectorHit[], textMatch: ReturnType<typeof matcher> | null): string[] {
  const fragments: string[] = [];
  const seen = new Set<string>();
  // «Зачем» показано в строке выдачи, но фрагментом источника не становится. Поиск отдаёт на одну часть больше
  // (для фрагмента строки) — в контекст идут не больше ASK_FRAGMENTS_PER_RECORD лучших частей без «Зачем», как до этапа 10b.
  for (const hit of hits.filter((h) => h.part !== 'why').slice(0, ASK_FRAGMENTS_PER_RECORD)) {
    const text = headChars(hit.text.replace(/\s+/g, ' ').trim(), ASK_FRAGMENT_CHARS);
    if (text === '' || seen.has(text)) continue;
    seen.add(text);
    fragments.push(text);
  }
  if (fragments.length === 0 && textMatch) {
    const snippet = snippetAround(text, textMatch, ASK_FRAGMENT_CHARS);
    if (snippet) {
      fragments.push(snippet.text);
    } else if (item.description) {
      // Совпало только в заголовке или описании — фрагмент из описания.
      const fromDescription = snippetAround(item.description, textMatch, ASK_FRAGMENT_CHARS) ?? { text: headChars(item.description, ASK_FRAGMENT_CHARS) };
      fragments.push(fromDescription.text);
    }
  }
  return fragments;
}

/**
 * Перечитать кандидатов после ожидания эмбеддинга: пока считался вектор вопроса, запись могли
 * сделать приватной или удалить. До сборки блоков остаются только существующие и не приватные.
 */
function visibleIds(repo: RecordsRepo, ids: string[]): Set<string> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Set();
  const rows = repo.db
    .prepare(`SELECT id FROM records WHERE private = 0 AND id IN (${unique.map(() => '?').join(',')})`)
    .pluck()
    .all(...unique) as string[];
  return new Set(rows);
}

export async function buildAskContext(deps: AskContextDeps, question: string): Promise<AskContext> {
  const lang = deps.lang ?? getLanguage();
  const parsed = parseQuery(question);
  // Вопрос из одних служебных слов не о чем искать: источников нет, AI не вызывается.
  if (parsed.content.length === 0) return { mode: 'fts', sources: [], chars: 0 };
  const search = await searchRecords(
    { repo: deps.repo, embed: deps.embed, aiConfigured: deps.aiConfigured ?? true, queryTimeoutMs: ASK_QUERY_TIMEOUT_MS },
    question,
    { limit: ASK_SEARCH_LIMIT, filter: 'all', mode: 'hybrid', perRecord: ASK_FRAGMENTS_PER_RECORD, freshOnly: true, soft: deps.soft ?? true },
  );
  const candidates = [...search.items.map((item) => item.id), ...search.vector.map((hit) => hit.recordId)];
  const visible = visibleIds(deps.repo, candidates);
  const items = search.items.filter((item) => visible.has(item.id));
  const vector = search.vector.filter((hit) => visible.has(hit.recordId));
  // Фрагмент — вокруг содержательного слова вопроса, а не вокруг первого служебного.
  const textMatch = matcher(parsed.content, parsed.prefixStem);
  const hitsByRecord = new Map<string, VectorHit[]>();
  for (const hit of vector) {
    const list = hitsByRecord.get(hit.recordId);
    if (list) list.push(hit);
    else hitsByRecord.set(hit.recordId, [hit]);
  }

  const sources: AskContextSource[] = [];
  let chars = 0;
  for (const item of items) {
    if (sources.length >= ASK_MAX_RECORDS) break;
    // Приватность и существование уже перечитаны из базы после эмбеддинга вопроса.
    const summary = item.summary?.trim() || null;
    const text = deps.repo.text(item.id);
    const fragments = fragmentsOf(item, text, hitsByRecord.get(item.id) ?? [], textMatch);
    if (!summary && fragments.length === 0) continue;
    const partial = {
      n: sources.length + 1,
      recordId: item.id,
      title: item.title,
      host: item.host ?? null,
      kind: item.kind,
      // Тип не определён — строки «Тип:» в сообщении модели нет.
      type: item.type ? t(lang).typeLabels[item.type] : '',
      summary,
      fragments,
    };
    const block = sourceBlock(partial, lang);
    // Не помещается — запись не берётся, список обрывается.
    if (chars + block.length > ASK_CONTEXT_CHARS) break;
    chars += block.length;
    sources.push({ ...partial, block });
  }
  return { mode: search.mode === 'hybrid' ? 'hybrid' : 'fts', sources, chars };
}

/** Событие `sources`: только номера и то, что видно пользователю. */
export function publicSources(context: AskContext): AskSource[] {
  return context.sources.map(({ n, recordId, title, host, kind, type }) => ({ n, recordId, title, host, kind, type }));
}
