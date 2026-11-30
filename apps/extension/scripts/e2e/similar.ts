import path from 'node:path';
import type { FeedResponse, FullRecord, SimilarResponse } from '@workdesk/shared';
import { sleep } from '../lib/procs';
import { Browser, SCREENS, SERVER, api, captureByButton, log, until, type Checks } from './context';
import { textOf } from './notes';
import { waitEmbedIdle } from './ai';
import { allBooleans, similarUiIds } from './types';

/**
 * Сценарий 6: «Похожие записи» настоящей моделью. article.html находит новую фикстуру на ту же тему,
 * не находит landing.html и не показывает копии article.html, сохранённые другими сценариями.
 */

export type SimilarCheck = { ok: boolean; checks: Checks; screenshot: string | null; sourceId: string | null };

export async function similarCheck(b: Browser): Promise<SimilarCheck> {
  const checks: Checks = {};
  let screenshot: string | null = null;
  const source = await captureByButton(b, 'fixture-similar-source', b.fx.url('article.html?variant=similar-source'));
  const twin = await captureByButton(b, 'fixture-similar-twin', b.fx.url('article-twin.html'));
  const landing = await captureByButton(b, 'fixture-similar-landing', b.fx.url('landing.html?variant=similar-landing'));
  const sourceId = source.recordId ?? null;
  const twinId = twin.recordId ?? null;
  const landingId = landing.recordId ?? null;
  checks.saved = Boolean(sourceId && twinId && landingId);
  if (!sourceId || !twinId || !landingId) return { ok: false, checks, screenshot, sourceId };

  checks.embed = (await waitEmbedIdle()).ok;
  const res = await api<SimilarResponse>(`/api/records/${sourceId}/similar`);
  checks.state = res.state;
  const ids = res.items.map((i) => i.id);
  checks.twin = ids.includes(twinId);
  checks.landing = !ids.includes(landingId);
  checks.self = !ids.includes(sourceId);
  checks.limit = res.items.length <= 5;

  // Копии article.html из других сценариев: тот же текст, другой адрес — их быть не должно.
  const feed = await api<FeedResponse>('/api/records?limit=100');
  const copies = feed.items.filter((i) => i.id !== sourceId && i.url !== null && i.url.includes('/article.html'));
  checks.noCopies = copies.every((c) => !ids.includes(c.id));
  checks.copies = copies.length;

  const card = await b.openTab(`${SERVER}/r/${sourceId}`, 1200);
  try {
    checks.title = (await textOf(b, '.similar h2')) === 'Похожие записи';
    checks.uiTwin = await until(async () => {
      const ui = await similarUiIds(b);
      return ui.includes(twinId) ? true : null;
    }, 30_000, 500);
    checks.uiTwin = checks.uiTwin === true;
    const twinRecord = await api<FullRecord>(`/api/records/${twinId}`);
    checks.uiTitle = await b.content<boolean>(
      `return [...document.querySelectorAll('.similar-item a.title')].some((a) => a.textContent === arguments[0]);`,
      [twinRecord.title],
    );
    const landingRecord = await api<FullRecord>(`/api/records/${landingId}`);
    checks.uiNoLanding = !(await b.content<boolean>(
      `return [...document.querySelectorAll('.similar-item a.title')].some((a) => a.textContent === arguments[0]);`,
      [landingRecord.title],
    ));
    // В карточке длинный текст: скриншот — у самого блока «Похожие записи».
    await b.content(`const el = document.querySelector('.similar'); if (el) el.scrollIntoView({ block: 'start' });`);
    await sleep(300);
    screenshot = await b.screenshotPage(path.join(SCREENS, 'card-similar.png'));
  } finally {
    await b.closeTab(card);
  }

  const ok = allBooleans(checks) && checks.state === 'ok' && typeof checks.copies === 'number';
  log(`похожие: ${JSON.stringify(checks)}`);
  return { ok, checks, screenshot, sourceId };
}
