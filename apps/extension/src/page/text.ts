import { Readability, isProbablyReaderable } from '@mozilla/readability';
import { truncateBlocks, truncateUtf8, type Discussion, type TextBlock, type TextSource } from '@workdesk/shared';
import { blocksText } from './blocks';
import { extractorsFor } from './extractors/index';
import { isJunk, normalizeText, removeJunk, visibleText } from './visible-text';

/** Короче этого — «только карточка»: текст не сохраняется. */
export const MIN_TEXT_CHARS = 200;

export type PageText = {
  text: string;
  /** Разметка поверх `text`; null — плоский текст (экстрактор, старая запись, битые блоки). */
  blocks: TextBlock[] | null;
  textSource: TextSource;
  extractor: string | null;
  textTruncated: boolean;
  discussion: Discussion | null;
  /** Заголовок, который нашёл экстрактор сайта (пост Reddit), — для сверки карточки. */
  pageTitle?: string | null;
};

function readabilityText(doc: Document): { text: string; blocks: TextBlock[] | null } {
  const clone = doc.cloneNode(true) as Document;
  removeJunk(clone);
  if (!isProbablyReaderable(clone)) return { text: '', blocks: null };
  const article = new Readability(clone).parse();
  if (!article?.content) return { text: normalizeText(article?.textContent ?? ''), blocks: null };
  // HTML статьи разбирается в инертном документе: без загрузки картинок и выполнения скриптов.
  const Parser = (doc.defaultView as (Window & typeof globalThis) | null)?.DOMParser ?? DOMParser;
  const parsed = new Parser().parseFromString(article.content, 'text/html');
  if (!parsed.body) return { text: normalizeText(article.textContent ?? ''), blocks: null };
  const built = blocksText(parsed.body);
  return { text: built.text, blocks: built.blocks };
}

function finish(
  raw: { text: string; blocks: TextBlock[] | null },
  source: Exclude<TextSource, 'none'>,
  extractor: string | null,
  discussion: Discussion | null,
): PageText {
  if (raw.text.length < MIN_TEXT_CHARS) return { text: '', blocks: null, textSource: 'none', extractor, textTruncated: false, discussion };
  const cut = truncateUtf8(raw.text);
  return { text: cut.text, blocks: truncateBlocks(raw.blocks, cut.text.length), textSource: source, extractor, textTruncated: cut.truncated, discussion };
}

/** Экстракторы сайта по порядку → Readability (на клоне без мусора, если страница похожа на статью) → видимый текст. */
export function pageText(doc: Document, url: string): PageText {
  let parsed: URL | null = null;
  try {
    parsed = new URL(url);
  } catch {
    parsed = null;
  }
  for (const extractor of parsed ? extractorsFor(parsed) : []) {
    const result = extractor.extract(doc);
    if (result) return { ...finish({ text: normalizeText(result.text), blocks: null }, 'extractor', extractor.name, result.discussion), pageTitle: result.title ?? null };
  }
  let article: { text: string; blocks: TextBlock[] | null } = { text: '', blocks: null };
  try {
    article = readabilityText(doc);
  } catch {
    article = { text: '', blocks: null };
  }
  if (article.text.length >= MIN_TEXT_CHARS) return finish(article, 'readability', null, null);
  const visible = doc.body
    ? blocksText(doc.body, {
        skip: (el) => el.matches('nav, footer, aside, [role="navigation"], [hidden], [aria-hidden="true"]') || isJunk(el),
        visibleOnly: true,
      })
    : { text: '', blocks: null };
  return finish(visible.text === '' ? { text: visibleText(doc), blocks: null } : visible, 'visible', null, null);
}
