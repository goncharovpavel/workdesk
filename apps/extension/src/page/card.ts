import type { RawCard } from '@workdesk/shared';

/**
 * Карточка страницы из Document: Open Graph → Twitter Cards → JSON-LD → meta description.
 * Чистые функции; нормализация и лимиты — `normalizeCard` из shared.
 */

const JSON_LD_MAX_CHARS = 1_000_000;

type Node = Record<string, unknown>;

function isNode(value: unknown): value is Node {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function firstMeta(doc: Document, attr: 'property' | 'name', key: string): string | null {
  for (const el of doc.querySelectorAll<HTMLMetaElement>(`meta[${attr}]`)) {
    if ((el.getAttribute(attr) ?? '').trim().toLowerCase() !== key) continue;
    const content = el.getAttribute('content');
    if (content && content.trim() !== '') return content;
  }
  return null;
}

/** OG читается и из `property`, и из `name`; первое непустое. */
function og(doc: Document, key: string): string | null {
  for (const el of doc.querySelectorAll<HTMLMetaElement>('meta[property], meta[name]')) {
    const name = (el.getAttribute('property') ?? el.getAttribute('name') ?? '').trim().toLowerCase();
    if (name !== key) continue;
    const content = el.getAttribute('content');
    if (content && content.trim() !== '') return content;
  }
  return null;
}

const twitter = (doc: Document, key: string): string | null => firstMeta(doc, 'name', key);

/** Все узлы JSON-LD: массивы и `@graph` раскрываются; битые и слишком большие блоки пропускаются. */
export function jsonLdNodes(doc: Document): Node[] {
  const out: Node[] = [];
  const visit = (value: unknown, depth: number): void => {
    if (depth > 6) return;
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }
    if (!isNode(value)) return;
    const graph = value['@graph'];
    // Обёртка `{@context, @graph}` без своего типа — не сущность.
    if (!Array.isArray(graph) || value['@type'] !== undefined) out.push(value);
    if (Array.isArray(graph)) visit(graph, depth + 1);
  };
  for (const script of doc.querySelectorAll('script[type]')) {
    if ((script.getAttribute('type') ?? '').trim().toLowerCase() !== 'application/ld+json') continue;
    const source = script.textContent ?? '';
    if (source.length > JSON_LD_MAX_CHARS) continue;
    try {
      visit(JSON.parse(source), 0);
    } catch {
      /* битый блок пропускается */
    }
  }
  return out;
}

function types(node: Node): string[] {
  const t = node['@type'];
  if (typeof t === 'string') return [t];
  if (Array.isArray(t)) return t.filter((x): x is string => typeof x === 'string');
  return [];
}

function str(value: unknown): string | null {
  if (typeof value === 'string' && value.trim() !== '') return value;
  return null;
}

function sameUrl(a: string, b: string): boolean {
  try {
    const x = new URL(a, b);
    const y = new URL(b);
    x.hash = '';
    y.hash = '';
    const strip = (u: URL): string => u.toString().replace(/\/+$/, '');
    return strip(x) === strip(y);
  } catch {
    return false;
  }
}

function nodeUrls(node: Node): string[] {
  const urls: string[] = [];
  for (const key of ['url', '@id']) {
    const v = node[key];
    if (typeof v === 'string') urls.push(v);
  }
  const main = node.mainEntityOfPage;
  if (typeof main === 'string') urls.push(main);
  else if (isNode(main)) {
    for (const key of ['@id', 'url']) {
      const v = main[key];
      if (typeof v === 'string') urls.push(v);
    }
  }
  return urls;
}

const PAGE_TYPES = /^(\w*Article|BlogPosting|SocialMediaPosting|DiscussionForumPosting|Posting|QAPage|Question|Product|SoftwareApplication|\w+Application|SoftwareSourceCode|WebPage|AboutPage|ItemPage|ProfilePage|CollectionPage)$/;

/** Сущность страницы: совпадение адреса → тип статьи/поста/продукта/WebPage → первый узел с headline/name. */
export function pickPageEntity(nodes: Node[], pageUrl: string): Node | null {
  const byUrl = nodes.find((n) => nodeUrls(n).some((u) => sameUrl(u, pageUrl)) && types(n).some((t) => t !== 'WebSite' && t !== 'Organization' && t !== 'Person'));
  if (byUrl) return byUrl;
  const byType = nodes.find((n) => types(n).some((t) => PAGE_TYPES.test(t)));
  if (byType) return byType;
  return nodes.find((n) => str(n.headline) !== null || str(n.name) !== null) ?? null;
}

function imageOf(value: unknown): string | null {
  if (typeof value === 'string') return str(value);
  if (Array.isArray(value)) return value.length > 0 ? imageOf(value[0]) : null;
  if (isNode(value)) return str(value.url) ?? str(value.contentUrl);
  return null;
}

function nameOf(value: unknown): string | null {
  if (typeof value === 'string') return str(value);
  if (Array.isArray(value)) return value.length > 0 ? nameOf(value[0]) : null;
  if (isNode(value)) return str(value.name);
  return null;
}

const first = (...values: (string | null | undefined)[]): string | null => {
  for (const v of values) if (v !== null && v !== undefined && v.trim() !== '') return v;
  return null;
};

export function extractCard(doc: Document, pageUrl: string): RawCard {
  const nodes = jsonLdNodes(doc);
  const entity = pickPageEntity(nodes, pageUrl);
  const website = nodes.find((n) => types(n).includes('WebSite'));
  const publisher = entity ? nameOf(entity.publisher) : null;
  const entityType = entity ? (types(entity)[0] ?? null) : null;

  return {
    title: first(og(doc, 'og:title'), twitter(doc, 'twitter:title'), entity ? first(str(entity.headline), str(entity.name)) : null),
    description: first(og(doc, 'og:description'), twitter(doc, 'twitter:description'), entity ? str(entity.description) : null, firstMeta(doc, 'name', 'description')),
    siteName: first(og(doc, 'og:site_name'), publisher, website ? str(website.name) : null),
    pageType: first(og(doc, 'og:type'), entityType),
    publishedAt: first(og(doc, 'article:published_time'), entity ? str(entity.datePublished) : null),
    imageUrl: first(og(doc, 'og:image'), og(doc, 'og:image:url'), og(doc, 'og:image:secure_url'), twitter(doc, 'twitter:image'), entity ? imageOf(entity.image) : null),
  };
}

/**
 * Сверка карточки с заголовком, который экстрактор нашёл на самой странице. Сайты-приложения (Reddit) при переходе
 * внутри вкладки не обновляют `<head>`: там остаются OG-теги предыдущей страницы (например, главной: «reddit»).
 * Если заголовок карточки не совпадает с заголовком страницы, карточка чужая: берётся заголовок страницы,
 * описание, картинка, тип и дата отбрасываются; имя сайта остаётся.
 */
export function reconcileCard(card: RawCard, pageTitle: string | null | undefined): RawCard {
  const title = pageTitle?.replace(/\s+/g, ' ').trim();
  if (!title) return card;
  const norm = (v: unknown): string => (typeof v === 'string' ? v : '').replace(/\s+/g, ' ').trim().toLowerCase();
  if (norm(card.title) === norm(title)) return card;
  return { title, description: null, siteName: card.siteName ?? null, pageType: null, publishedAt: null, imageUrl: null };
}
