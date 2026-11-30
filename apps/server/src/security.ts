import crypto from 'node:crypto';
import type { Context, MiddlewareHandler } from 'hono';
import { TOKEN_HEADER } from '@workdesk/shared';

type Denial = { status: 401 | 403; error: 'forbidden_host' | 'bad_token' | 'forbidden_origin' | 'token_not_allowed' };

const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "frame-ancestors 'self'",
};

function applySecurityHeaders(res: Response): Response {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.headers.set(name, value);
  return res;
}

function tokenMatches(actual: string, expected: Buffer): boolean {
  const actualBuf = Buffer.from(actual);
  if (actualBuf.length !== expected.length) return false;
  return crypto.timingSafeEqual(actualBuf, expected);
}

function isApiPath(path: string): boolean {
  return path === '/api' || path.startsWith('/api/');
}

/** Приём от плагина: `/api/capture` и `/api/capture/*`. */
function isCapturePath(path: string): boolean {
  return path === '/api/capture' || path.startsWith('/api/capture/');
}

type Rules = { allowedHosts: Set<string>; expectedToken: Buffer };

function check(c: Context, { allowedHosts, expectedToken }: Rules): Denial | null {
  // 1. Host: защита от DNS rebinding.
  const host = (c.req.header('host') ?? new URL(c.req.url).host).toLowerCase();
  if (!allowedHosts.has(host)) return { status: 403, error: 'forbidden_host' };

  const fetchSite = c.req.header('sec-fetch-site');

  const provided = c.req.header(TOKEN_HEADER);

  // 2. Приём от плагина: только с верным токеном.
  if (isCapturePath(c.req.path)) {
    return provided !== undefined && tokenMatches(provided, expectedToken) ? null : { status: 401, error: 'bad_token' };
  }

  // 3. Остальное API — только интерфейс с нашего origin; токен плагина сюда не пускает.
  if (isApiPath(c.req.path)) {
    if (provided !== undefined) return { status: 403, error: 'token_not_allowed' };
    return fetchSite === 'same-origin' ? null : { status: 403, error: 'forbidden_origin' };
  }

  // 4. Страницы, статика и /thumbs/*: закладка, адресная строка или переход внутри приложения.
  if (fetchSite === undefined || fetchSite === 'none' || fetchSite === 'same-origin') return null;
  return { status: 403, error: 'forbidden_origin' };
}

export function accessControl({ port, token }: { port: number; token: string }): MiddlewareHandler {
  const rules: Rules = {
    allowedHosts: new Set([`localhost:${port}`, `127.0.0.1:${port}`]),
    expectedToken: Buffer.from(token),
  };

  return async (c, next) => {
    const denial = check(c, rules);
    if (denial) return applySecurityHeaders(c.json({ error: denial.error }, denial.status));
    await next();
    applySecurityHeaders(c.res);
  };
}
