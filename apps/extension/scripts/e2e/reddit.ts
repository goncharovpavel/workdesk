import type { Discussion } from '@workdesk/shared';
import { Browser, api, log, type PageResult } from './context';
import type { FullRecord } from '@workdesk/shared';

/**
 * Те же треды на old.reddit.com после www.reddit.com: одна запись, ожидается «Уже в памяти» с N из M нового Reddit,
 * затем «Обновить» → у записи N из M старого Reddit. Без входа old.reddit.com может показать страницу входа:
 * тогда кнопка не нажимается (иначе сохранилась бы страница входа).
 */

export type RedditRow = {
  id: string;
  newReddit: string;
  oldReddit: string;
  popupExists: string | null;
  popupComments: string | null;
  updated: string | null;
  extractorAfter: string | null;
  note?: string;
};

const nm = (d: Discussion | null | undefined): string => (d ? `${d.savedComments} из ${d.totalComments ?? '?'}` : '—');
const THREAD = /^\/(r\/[^/]+\/)?comments\/[a-z0-9]+/i;

export async function oldRedditCheck(b: Browser, pages: PageResult[]): Promise<RedditRow[]> {
  const rows: RedditRow[] = [];
  for (const p of pages.filter((x) => x.url.includes('www.reddit.com'))) {
    const row: RedditRow = { id: p.id, newReddit: nm(p.discussion as Discussion | null), oldReddit: '—', popupExists: null, popupComments: null, updated: null, extractorAfter: null };
    rows.push(row);
    const oldUrl = p.url.replace('://www.reddit.com', '://old.reddit.com');
    const handle = await b.openTab(oldUrl, 4000);
    try {
      const landed = new URL(await b.currentUrl());
      if (landed.hostname !== 'old.reddit.com' || !THREAD.test(landed.pathname)) {
        row.oldReddit = 'страница входа';
        row.note = `old.reddit.com без входа → ${landed.pathname}${landed.search.slice(0, 40)}`;
        log(`reddit ${p.id}: ${row.note}`);
        continue;
      }
      await b.clickButton();
      const exists = await b.waitPopup(60_000);
      row.popupExists = exists.status;
      row.popupComments = exists.comments || null;
      if (exists.status === 'Уже в памяти' && exists.updateVisible) {
        await b.popupClick('update');
        const done = await b.waitPopup(60_000);
        row.updated = done.status;
      }
      if (p.recordId) {
        const rec = await api<FullRecord>(`/api/records/${p.recordId}`);
        row.oldReddit = nm(rec.discussion);
        row.extractorAfter = rec.extractor;
      }
      log(`reddit ${p.id}: ${JSON.stringify(row)}`);
    } finally {
      await b.closePopup().catch(() => undefined);
      await b.closeTab(handle);
    }
  }
  return rows;
}
