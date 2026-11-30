import path from 'node:path';
import type { FullRecord, SearchResponse } from '@workdesk/shared';
import { Browser, SCREENS, SERVER, api, testSet, type PageResult } from './context';

/** Поиск по фразам из сохранённых текстов, исходная точка на наборе запросов, скриншоты интерфейса. */

function middlePhrase(text: string, words = 5): string | null {
  const tokens = text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
  if (tokens.length < words + 4) return null;
  const start = Math.floor(tokens.length / 2) - Math.floor(words / 2);
  return tokens.slice(start, start + words).join(' ');
}

export async function phraseSearch(saved: PageResult[]): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  for (const p of saved) {
    if (!p.recordId || seen.has(p.recordId) || p.cardOnly) continue;
    seen.add(p.recordId);
    const rec = await api<FullRecord>(`/api/records/${p.recordId}`).catch(() => null);
    if (!rec) continue;
    const phrase = middlePhrase(rec.text);
    if (!phrase) continue;
    const res = await api<SearchResponse>(`/api/search?q=${encodeURIComponent(phrase)}&limit=20`);
    const rank = res.items.findIndex((i) => i.id === rec.id) + 1;
    out.push({ id: p.id, phrase, rank: rank || null, top3: rank >= 1 && rank <= 3 });
  }
  return out;
}

export async function baseline(pageRecords: Map<string, string>): Promise<Record<string, unknown>> {
  type Agg = { n: number; hit1: number; hit5: number; rr: number };
  const total: Agg = { n: 0, hit1: 0, hit5: 0, rr: 0 };
  const byKind: Record<string, Agg> = {};
  const rows: Record<string, unknown>[] = [];
  for (const q of testSet.queries) {
    const expected = pageRecords.get(q.expect) ?? null;
    let rank = 0;
    if (expected) {
      const res = await api<SearchResponse>(`/api/search?q=${encodeURIComponent(q.q)}&limit=20`);
      rank = res.items.findIndex((i) => i.id === expected) + 1;
    }
    const agg = (byKind[q.kind] ??= { n: 0, hit1: 0, hit5: 0, rr: 0 });
    for (const a of [total, agg]) {
      a.n += 1;
      if (rank === 1) a.hit1 += 1;
      if (rank >= 1 && rank <= 5) a.hit5 += 1;
      if (rank >= 1) a.rr += 1 / rank;
    }
    rows.push({ q: q.q, kind: q.kind, expect: q.expect, saved: expected !== null, rank: rank || null });
  }
  const fmt = (a: Agg) => ({ n: a.n, hit1: +(a.hit1 / a.n).toFixed(3), hit5: +(a.hit5 / a.n).toFixed(3), mrr: +(a.rr / a.n).toFixed(3) });
  return { total: fmt(total), byKind: Object.fromEntries(Object.entries(byKind).map(([k, a]) => [k, fmt(a)])), queries: rows };
}

export async function screenshots(b: Browser, whyRecordId: string | null, query: string): Promise<string[]> {
  const shots: string[] = [];
  const shoot = async (name: string, url: string): Promise<void> => {
    const handle = await b.openTab(url, 1500);
    try {
      shots.push(await b.screenshotPage(path.join(SCREENS, name)));
    } finally {
      await b.closeTab(handle);
    }
  };
  await shoot('search.png', `${SERVER}/?q=${encodeURIComponent(query)}`);
  await shoot('feed.png', `${SERVER}/`);
  if (whyRecordId) await shoot('record-why.png', `${SERVER}/r/${whyRecordId}`);
  return shots;
}
