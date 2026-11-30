import { blockText } from '../visible-text';
import type { Extractor, ExtractorResult } from './index';
import { isRedditThread } from './reddit-url';

/**
 * Тред старого Reddit: обычная HTML-разметка (`.thing.link`, `.commentarea .thing.comment`). Она приходит и с
 * old.reddit.com, и с www.reddit.com при старом дизайне в настройках, поэтому выбор — по разметке, а не по хосту.
 * Только загруженное на странице: «load more comments» не нажимается, запросов нет.
 */

const GONE = new Set(['[deleted]', '[removed]']);

/** Тело самого комментария: `.entry .usertext-body .md`, не из ответов в `.child`. */
function ownBody(comment: Element): Element | null {
  for (const md of comment.querySelectorAll('.entry .usertext-body .md')) {
    if (md.closest('.thing') === comment) return md;
  }
  return null;
}

function parseCount(value: string | null | undefined): number | null {
  if (!value) return null;
  const digits = value.replace(/[^\d]/g, '');
  if (digits === '') return null;
  const n = Number.parseInt(digits, 10);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** M из заголовка блока комментариев: «all 4327 comments»; «top 200 comments» — это не всего, а показано. */
function countFromHeading(area: Element): number | null {
  const heading = area.querySelector('.panestack-title')?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
  const all = /\ball\s+([\d,.\s]+)\s+comments?\b/i.exec(heading) ?? /\bshow all\s+([\d,.\s]+)\b/i.exec(heading);
  if (all) return parseCount(all[1]);
  return /\btop\b/i.test(heading) ? null : parseCount(/(\d[\d,.\s]*)\s+comments?\b/i.exec(heading)?.[1]);
}

export function extractRedditOld(doc: Document): ExtractorResult | null {
  const area = doc.querySelector('.commentarea');
  const post = doc.querySelector('#siteTable > .thing.link[data-fullname^="t3_"]') ?? doc.querySelector('.thing.link[data-fullname^="t3_"]');
  // Без блока комментариев это не страница треда (лента сабреддита и т. п.).
  if (!post || !area) return null;
  const parts: string[] = [];
  const title = post.querySelector('a.title')?.textContent?.replace(/\s+/g, ' ').trim();
  if (title) parts.push(title);
  const body = post.querySelector('.expando .usertext-body .md');
  if (body) {
    const text = blockText(body);
    if (text) parts.push(text);
  }
  const seen = new Set<string>();
  let saved = 0;
  area.querySelectorAll('.thing.comment').forEach((comment, index) => {
    const id = comment.getAttribute('data-fullname') ?? `#${index}`;
    if (seen.has(id)) return;
    seen.add(id);
    const md = ownBody(comment);
    if (!md) return;
    const text = blockText(md);
    if (!text || GONE.has(text)) return;
    parts.push(text);
    saved += 1;
  });
  const total = parseCount(post.getAttribute('data-comments-count')) ?? countFromHeading(area);
  return { text: parts.join('\n\n'), discussion: { savedComments: saved, totalComments: total }, title: title || null };
}

export const redditOld: Extractor = {
  name: 'reddit-old',
  matches: isRedditThread,
  extract: extractRedditOld,
};
