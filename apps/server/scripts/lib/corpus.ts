/** Корпус для замера эмбеддингов: тексты страниц из прогона захвата. */

type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

function commentBodies(children: unknown, out: string[]): number {
  let count = 0;
  if (!Array.isArray(children)) return 0;
  for (const node of children) {
    if (!isObject(node) || node.kind !== 't1' || !isObject(node.data)) continue;
    count += 1;
    if (typeof node.data.body === 'string' && node.data.body.trim()) out.push(node.data.body.trim());
    const replies = node.data.replies;
    if (isObject(replies) && isObject(replies.data)) count += commentBodies(replies.data.children, out);
  }
  return count;
}

/** Заголовок, текст поста и все тела комментариев из `.json` треда Reddit. null — это не тред. */
export function redditJsonToText(json: unknown): { text: string; comments: number } | null {
  if (!Array.isArray(json) || json.length < 2) return null;
  const postListing = json[0];
  const commentListing = json[1];
  if (!isObject(postListing) || !isObject(postListing.data) || !Array.isArray(postListing.data.children)) return null;
  const post = postListing.data.children.find((c): c is Json => isObject(c) && c.kind === 't3');
  const parts: string[] = [];
  if (post && isObject(post.data)) {
    if (typeof post.data.title === 'string') parts.push(post.data.title);
    if (typeof post.data.selftext === 'string' && post.data.selftext.trim()) parts.push(post.data.selftext.trim());
  }
  const bodies: string[] = [];
  let comments = 0;
  if (isObject(commentListing) && isObject(commentListing.data)) comments = commentBodies(commentListing.data.children, bodies);
  parts.push(...bodies);
  return { text: parts.join('\n\n'), comments };
}
