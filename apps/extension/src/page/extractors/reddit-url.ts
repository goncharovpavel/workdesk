/** Страница треда Reddit: `/r/<sub>/comments/<id>/…` или `/comments/<id>`, на любом поддомене reddit.com. */
export function isRedditThread(url: URL): boolean {
  return /(^|\.)reddit\.com$/i.test(url.hostname) && /^(\/r\/[^/]+)?\/comments\/[a-z0-9]+(\/|$)/i.test(url.pathname);
}
