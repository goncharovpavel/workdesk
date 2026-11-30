import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { MiddlewareHandler } from 'hono';
import { EXTENSION_VERSION_HEADER } from '@workdesk/shared';

const VERSION_RE = /^\d{1,4}(\.\d{1,4}){0,3}$/;

export type ExtensionSeen = { version: string; seenAt: string };

/** Последняя версия плагина, приславшая запрос (только в памяти: после перезапуска сервера — до первого запроса). */
export class ExtensionTracker {
  private seen: ExtensionSeen | null = null;

  constructor(private readonly now: () => number = Date.now) {}

  note(version: string | undefined): void {
    if (version === undefined || !VERSION_RE.test(version)) return;
    this.seen = { version, seenAt: new Date(this.now()).toISOString() };
  }

  get(): ExtensionSeen | null {
    return this.seen;
  }
}

/** Ставится после `accessControl`: сюда доходят только запросы к `/api/capture*` с верным токеном. */
export function trackExtension(tracker: ExtensionTracker): MiddlewareHandler {
  return async (c, next) => {
    if (c.req.path === '/api/capture' || c.req.path.startsWith('/api/capture/')) tracker.note(c.req.header(EXTENSION_VERSION_HEADER));
    await next();
  };
}

const BUILT_MANIFEST = fileURLToPath(new URL('../../extension/dist/manifest.json', import.meta.url));

/** Версия собранного плагина в `apps/extension/dist`; null — не собран или не читается. */
export function builtExtensionVersion(manifestPath: string = BUILT_MANIFEST): string | null {
  try {
    const version: unknown = JSON.parse(fs.readFileSync(manifestPath, 'utf8')).version;
    return typeof version === 'string' && VERSION_RE.test(version) ? version : null;
  } catch {
    return null;
  }
}
