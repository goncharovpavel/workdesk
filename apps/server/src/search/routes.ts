import type { Hono } from 'hono';
import type { SearchResponse } from '@workdesk/shared';
import type { EmbedService } from '../embed/service';
import { filterParam } from '../records/routes';
import type { RecordsRepo } from '../records/repo';
import { searchRecords } from './hybrid';

export { ftsHits, search } from './fts';

export type SearchRouteDeps = { repo: RecordsRepo; embed: EmbedService | null; aiConfigured: () => boolean };

/** Поддельная задержка эмбеддинга запроса (e2e): только первый запрос после старта сервера. */
const QUERY_DELAY_MS = Math.max(0, Number.parseInt(process.env.WORKDESK_QUERY_DELAY_MS ?? '0', 10) || 0);
let delayedQueries = QUERY_DELAY_MS > 0 ? 1 : 0;

export function registerSearch(app: Hono, { repo, embed, aiConfigured }: SearchRouteDeps): void {
  // Прогрев модели при открытии веб-интерфейса: ответ сразу, загрузка идёт в фоне.
  app.post('/api/search/warm', (c) => {
    if (!embed || !embed.available()) return c.json({ state: 'unavailable' });
    embed.warm();
    const state = embed.status().state;
    return c.json({ state: state === 'loaded' ? 'loaded' : state === 'unavailable' ? 'unavailable' : 'loading' });
  });

  app.get('/api/search', async (c) => {
    const q = (c.req.query('q') ?? '').slice(0, 500);
    const rawLimit = Number.parseInt(c.req.query('limit') ?? '20', 10);
    const limit = Number.isFinite(rawLimit) ? Math.min(50, Math.max(1, rawLimit)) : 20;
    const filter = filterParam(c);
    if (filter === null) return c.json({ error: 'bad_filter' }, 400);
    const rawMode = c.req.query('mode') ?? 'hybrid';
    if (rawMode !== 'hybrid' && rawMode !== 'fts') return c.json({ error: 'bad_mode' }, 400);
    const queryDelayMs = delayedQueries > 0 ? QUERY_DELAY_MS : 0;
    if (queryDelayMs > 0) delayedQueries--;
    const result = await searchRecords({ repo, embed, aiConfigured: aiConfigured() }, q, { limit, filter, mode: rawMode, queryDelayMs });
    const body: SearchResponse = { q, items: result.items, mode: result.mode === 'hybrid' ? 'hybrid' : 'fts' };
    if (result.semantic) body.semantic = result.semantic;
    return c.json(body);
  });
}
