import { blockText } from '../visible-text';
import type { Extractor, ExtractorResult } from './index';
import { isRedditThread } from './reddit-url';

/**
 * Тред нового Reddit (`shreddit-post`, `shreddit-comment`): только то, что загружено на странице, без запросов.
 * Каждый комментарий один раз по `thingid`, из собственного `[slot="comment"]`, без вложенных ответов.
 */
const isNestedComment = (el: Element): boolean => el.tagName.toLowerCase() === 'shreddit-comment';

function ownBody(comment: Element): Element | null {
  for (const holder of comment.querySelectorAll('[slot="comment"]')) {
    if (holder.closest('shreddit-comment') === comment) return holder;
  }
  return null;
}

function parseCount(value: string | null): number | null {
  if (value === null) return null;
  const n = Number.parseInt(value.replace(/[^\d]/g, ''), 10);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export function extractRedditNew(doc: Document): ExtractorResult | null {
  const post = doc.querySelector('shreddit-post');
  if (!post) return null;
  const parts: string[] = [];
  const title = post.getAttribute('post-title')?.trim();
  if (title) parts.push(title);
  const body = post.querySelector('[slot="text-body"]');
  if (body) {
    const text = blockText(body);
    if (text) parts.push(text);
  }
  const seen = new Set<string>();
  let saved = 0;
  doc.querySelectorAll('shreddit-comment').forEach((comment, index) => {
    const id = comment.getAttribute('thingid') ?? `#${index}`;
    if (seen.has(id)) return;
    seen.add(id);
    const holder = ownBody(comment);
    if (!holder) return;
    const text = blockText(holder, { skip: isNestedComment });
    if (!text) return;
    parts.push(text);
    saved += 1;
  });
  return {
    text: parts.join('\n\n'),
    discussion: { savedComments: saved, totalComments: parseCount(post.getAttribute('comment-count')) },
    title: title || null,
  };
}

export const redditNew: Extractor = {
  name: 'reddit-new',
  // Только страница треда; ленты, главная и профили идут общим путём. Старый дизайн — reddit-old (по разметке).
  matches: isRedditThread,
  extract: extractRedditNew,
};
