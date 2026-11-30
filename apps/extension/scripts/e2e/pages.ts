import { Browser, PAGES, captureByButton, testSet, type PageResult } from './context';

/** Захват кнопкой (окошко): оставшиеся фикстуры и страницы набора `eval/test-set.json`. */

export async function fixturePages(b: Browser): Promise<PageResult[]> {
  const out: PageResult[] = [];
  for (const file of ['short.html', 'cookie-only.html', 'canvas-app.html']) {
    out.push(await captureByButton(b, `fixture-${file.replace('.html', '')}`, b.fx.url(file)));
  }
  return out;
}

export function realPageList(): typeof testSet.pages {
  return testSet.pages.filter((p) => PAGES === 'all' || (PAGES === 'no-reddit' && !p.url.includes('reddit.com')));
}

export async function realPages(b: Browser): Promise<{ pages: PageResult[]; records: Map<string, string> }> {
  const pages: PageResult[] = [];
  const records = new Map<string, string>();
  for (const p of realPageList()) {
    const r = await captureByButton(b, p.id, p.url, 90_000);
    r.url = p.url;
    if (r.recordId) records.set(p.id, r.recordId);
    pages.push(r);
  }
  return { pages, records };
}
