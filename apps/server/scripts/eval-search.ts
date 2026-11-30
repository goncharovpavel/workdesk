import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { acquireHeavyLock } from '@workdesk/shared/heavy-lock';
import type { Config } from '../src/config';
import { openDb } from '../src/db';
import { newRecordId } from '../src/capture/intake';
import { buildAskContext } from '../src/ask/context';
import { buildAskMessages } from '../src/ask/prompt';
import { searchRecords, vectorHits, VECTOR_MAX_DISTANCE, type SearchRunMode } from '../src/search/hybrid';
import { createServices } from '../src/services';
import { SIMILAR_MAX_DISTANCE, similarRecords } from '../src/similar/similar';

/**
 * Замер поиска. Режим корпуса — eval/test-set.json: новый <tmp>/eval-home, страницы eval/corpus.json закладками,
 * эмбеддинги — настоящими задачами embed. Режим снимка (`--db`) — копия настоящей базы онлайн-бэкапом:
 * эмбеддинги не пересчитываются, в отчёте только ID, места и расстояния. Строгий (`soft: false`) и мягкий
 * (`soft: true`) полнотекстовый поиск и гибрид идут на одних данных.
 * Запуск: pnpm --filter @workdesk/server eval:search -- --tmp <TMP> [--db <workdesk.db> --queries <файл.json> --report <файл.json>].
 */

const argv = process.argv.slice(2);
const arg = (name: string): string | undefined => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const TMP = arg('tmp');
if (!TMP) {
  console.error('нужен --tmp <папка>');
  process.exit(2);
}
const MODELS_DIR = process.env.WORKDESK_MODELS_DIR;
if (!MODELS_DIR) {
  console.error('нужна переменная WORKDESK_MODELS_DIR (папка моделей, только чтение)');
  process.exit(2);
}

const REPO = fileURLToPath(new URL('../../../', import.meta.url));
const REPORT_DIR = path.join(REPO, 'reports');

type Page = { id: string; url: string; title: string; text: string; why?: string | null };
type Query = { q: string; expect: string; kind: string };
type DbQuery = { q: string; expect: string[]; kind: string };
type Negative = { q: string; kind?: string };

const RUNS = ['ftsStrict', 'ftsSoft', 'vector', 'hybridStrict', 'hybridSoft'] as const;
type Run = (typeof RUNS)[number];

type Rank = number | null;
type Metrics = { n: number; hit1: number; hit5: number; mrr: number };
type Metrics3 = { n: number; hit1: number; hit3: number; mrr: number };

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length === 0 ? 0 : s.length % 2 ? s[(s.length - 1) / 2]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2;
};
const r3 = (x: number) => Math.round(x * 1000) / 1000;
const cell = (m: Metrics) => `${m.hit1.toFixed(2)} / ${m.hit5.toFixed(2)} / ${m.mrr.toFixed(3)}`;
const cell3 = (m: Metrics3) => `${m.hit1.toFixed(2)} / ${m.hit3.toFixed(2)} / ${m.mrr.toFixed(3)}`;

function metrics(ranks: Rank[]): Metrics {
  const n = ranks.length;
  if (n === 0) return { n: 0, hit1: 0, hit5: 0, mrr: 0 };
  return {
    n,
    hit1: r3(ranks.filter((rank) => rank === 1).length / n),
    hit5: r3(ranks.filter((rank) => rank !== null && rank <= 5).length / n),
    mrr: r3(ranks.reduce<number>((sum, rank) => sum + (rank === null ? 0 : 1 / rank), 0) / n),
  };
}

function metrics3(ranks: Rank[]): Metrics3 {
  const n = ranks.length;
  if (n === 0) return { n: 0, hit1: 0, hit3: 0, mrr: 0 };
  return {
    n,
    hit1: r3(ranks.filter((rank) => rank === 1).length / n),
    hit3: r3(ranks.filter((rank) => rank !== null && rank <= 3).length / n),
    mrr: r3(ranks.reduce<number>((sum, rank) => sum + (rank === null ? 0 : 1 / rank), 0) / n),
  };
}

function modeOf(run: Run): SearchRunMode {
  return run === 'vector' ? 'vector' : run.startsWith('fts') ? 'fts' : 'hybrid';
}

function softOf(run: Run): boolean {
  return run === 'ftsSoft' || run === 'hybridSoft';
}

function reportPath(name: string): string {
  fs.mkdirSync(REPORT_DIR, { recursive: true });
  return path.join(REPORT_DIR, name);
}

/** Путь из аргумента: относительный — от корня репозитория (pnpm запускает скрипт из папки пакета). */
function argumentPath(file: string): string {
  return path.isAbsolute(file) ? file : path.join(REPO, file);
}

function writeJson(file: string, body: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(body, null, 2) + '\n');
}

function configFor(dataDir: string): Config {
  return {
    port: 1,
    dataDir,
    token: 'eval',
    ai: { processing: { baseUrl: '', apiKey: '', model: 'deepseek-flash' }, answers: { baseUrl: '', apiKey: '', model: '' } },
    embeddings: { modelsDir: MODELS_DIR!, model: 'gemma-q4', idleUnloadSec: 300 },
  };
}

function readJson<T>(file: string): T {
  return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
}

/** Реальный путь; для ещё не созданного файла — реальный путь папки + имя. */
function realPath(file: string): string {
  const resolved = path.resolve(file);
  try {
    return fs.realpathSync(resolved);
  } catch {
    try {
      return path.join(fs.realpathSync(path.dirname(resolved)), path.basename(resolved));
    } catch {
      return resolved;
    }
  }
}

// ---------- Режим корпуса ----------

const EXTRA_WORD = 'гиперболоид';
const EXTRA_WORD_BASES = ['AI Labs Pro', 'приложение в строке меню мака, показывает лимиты Claude Code и Codex', 'навык для агента, который убирает типичный ИИ-шный вид интерфейса', 'бесплатный тайлсет подземелья 16x16', 'security checklist before vibe coding an app with an AI agent'];

async function corpusMain(): Promise<void> {
  const testSet = readJson<{ queries: Query[]; negative: { q: string }[] }>(path.join(REPO, 'eval/test-set.json'));
  const corpus = readJson<{ pages: Page[] }>(path.join(REPO, 'eval/corpus.json'));
  const similarSet = readJson<{ groups: Record<string, string[]>; loners: string[] }>(path.join(REPO, 'eval/similar.json'));
  const mainReport = arg('report') ? argumentPath(arg('report')!) : reportPath('search-eval.json');
  const sideReport = (name: string): string => path.join(path.dirname(mainReport), name);

  const corpusText = corpus.pages.map((page) => page.text).join('\n').toLowerCase();
  if (corpusText.includes(EXTRA_WORD)) throw new Error(`слово «${EXTRA_WORD}» есть в корпусе — добавь к запросам другое`);
  const extraQueries: Query[] = EXTRA_WORD_BASES.map((base) => ({
    q: `${base} взять ${EXTRA_WORD}`,
    expect: testSet.queries.find((query) => query.q === base)?.expect ?? '',
    kind: 'extra-word',
  }));
  for (const query of extraQueries) if (!query.expect) throw new Error(`нет ожидаемой записи для «${query.q}»`);
  // Отрицательные с одним общим словом: строгий AND пуст, мягкий находит страницы с этим словом.
  const negativeOverlap: Negative[] = [
    { q: 'аквариум для testers', kind: 'negative-overlap' },
    { q: 'кофеварка production', kind: 'negative-overlap' },
  ];
  for (const overlap of ['testers', 'production']) {
    if (!corpusText.includes(overlap)) throw new Error(`слова «${overlap}» нет в корпусе`);
  }
  const queries: Query[] = [...testSet.queries, ...extraQueries];
  const negatives: Negative[] = [...testSet.negative.map((negative) => ({ q: negative.q, kind: 'negative' })), ...negativeOverlap];

  const lock = await acquireHeavyLock({ label: 'stage8-eval-search' });
  const home = path.join(path.resolve(TMP!), 'eval-home');
  fs.rmSync(home, { recursive: true, force: true });
  fs.mkdirSync(path.join(home, 'data'), { recursive: true });
  const db = openDb(path.join(home, 'data', 'workdesk.db'));
  const s = createServices(db, configFor(path.join(home, 'data')));
  let peakRss = process.memoryUsage().rss;
  const sampler = setInterval(() => (peakRss = Math.max(peakRss, process.memoryUsage().rss)), 200);
  try {
    // 1. Страницы — закладками.
    const idOf = new Map<string, string>();
    const now = new Date().toISOString();
    for (const page of corpus.pages) {
      const id = newRecordId();
      idOf.set(page.id, id);
      s.repo.insertBookmark(
        {
          id,
          url: page.url,
          urlKey: `eval:${page.id}`,
          host: new URL(page.url).hostname,
          tabTitle: page.title,
          capturedAt: now,
          createdAt: now,
          textSource: 'readability',
          extractor: null,
          textTruncated: false,
          thumbName: null,
          discussion: null,
          card: { title: page.title, description: null, siteName: null, pageType: null, publishedAt: null, imageUrl: null },
          text: page.text,
          blocks: null,
        },
        crypto.randomUUID(),
      );
      // «Зачем» — тем же путём, что из плагина: после сохранения, отдельной сменой мета.
      if (page.why) s.repo.setMeta(id, { why: page.why }, now);
    }
    // 2. Эмбеддинги — настоящими задачами embed.
    const t0 = Date.now();
    await s.embedRunner.drain();
    const indexMs = Date.now() - t0;
    const st = s.embed!.status();
    if (st.state === 'unavailable') throw new Error(`эмбеддинги недоступны: ${st.reason}`);
    const counts = s.jobs.counts().embed;
    const chunks = db.prepare('SELECT part, count(*) AS n FROM chunks GROUP BY part').all();
    console.log(`индексация: ${(indexMs / 1000).toFixed(1)} с, задачи embed ${JSON.stringify(counts)}, фрагменты ${JSON.stringify(chunks)}`);

    // 3. Запросы: строгий и мягкий fts и hybrid рядом, векторный — один.
    const seqOf = new Map<string, string>([...idOf].map(([key, value]) => [value, key]));
    const deps = { repo: s.repo, embed: s.embed, aiConfigured: false, queryTimeoutMs: 30_000 };
    await searchRecords(deps, 'прогрев', { mode: 'vector' });
    const times: Record<string, number[]> = Object.fromEntries(RUNS.map((run) => [run, []]));
    const rows: { q: string; kind: string; expect: string; rank: Record<string, Rank>; expectedDistance: number | null; bestOtherDistance: number | null; bestOther: string | null }[] = [];
    for (const query of queries) {
      const rank: Record<string, Rank> = {};
      for (const run of RUNS) {
        const started = performance.now();
        const result = await searchRecords(deps, query.q, { limit: 20, mode: modeOf(run), soft: softOf(run) });
        times[run]!.push(performance.now() - started);
        if (result.mode !== modeOf(run)) throw new Error(`режим ${run} не сработал: ${result.mode}`);
        const i = result.items.findIndex((item) => seqOf.get(item.id) === query.expect);
        rank[run] = i >= 0 ? i + 1 : null;
      }
      const qv = await s.embed!.embedQuery(query.q);
      const hits = vectorHits(s.repo, qv, 'all', { maxDistance: 2, limit: 100 });
      const expected = hits.find((hit) => seqOf.get(hit.recordId) === query.expect);
      const other = hits.find((hit) => seqOf.get(hit.recordId) !== query.expect);
      rows.push({ q: query.q, kind: query.kind, expect: query.expect, rank, expectedDistance: expected ? r3(expected.distance) : null, bestOtherDistance: other ? r3(other.distance) : null, bestOther: other ? (seqOf.get(other.recordId) ?? null) : null });
    }

    // 4. Отрицательные запросы: сколько выдачи в каждом режиме.
    const negative: { q: string; kind: string; results: Record<string, number>; bestDistance: number | null }[] = [];
    for (const query of negatives) {
      const results: Record<string, number> = {};
      for (const run of RUNS) results[run] = (await searchRecords(deps, query.q, { limit: 20, mode: modeOf(run), soft: softOf(run) })).items.length;
      const qv = await s.embed!.embedQuery(query.q);
      const best = vectorHits(s.repo, qv, 'all', { maxDistance: 2, limit: 1 })[0];
      negative.push({ q: query.q, kind: query.kind ?? 'negative', results, bestDistance: best ? r3(best.distance) : null });
    }

    // 4a. «Спросить AI»: источники строгого и мягкого поиска тем же кодом, что в приложении, без модели.
    const askRows: { q: string; kind: string; expect: string; found: Record<'strict' | 'soft', boolean>; n: Record<'strict' | 'soft', number | null>; sources: Record<'strict' | 'soft', number> }[] = [];
    const askNegatives: { q: string; kind: string; sources: Record<'strict' | 'soft', number> }[] = [];
    let askContextChars = 0;
    let askPromptChars = 0;
    for (const query of queries) {
      const contexts: Record<'strict' | 'soft', Awaited<ReturnType<typeof buildAskContext>>> = {
        strict: await buildAskContext({ repo: s.repo, embed: s.embed, aiConfigured: false, soft: false }, query.q),
        soft: await buildAskContext({ repo: s.repo, embed: s.embed, aiConfigured: false, soft: true }, query.q),
      };
      const found = { strict: false, soft: false };
      const n = { strict: null as number | null, soft: null as number | null };
      for (const kind of ['strict', 'soft'] as const) {
        const expected = contexts[kind].sources.find((source) => seqOf.get(source.recordId) === query.expect);
        found[kind] = expected !== undefined;
        n[kind] = expected?.n ?? null;
      }
      const prompt = buildAskMessages(query.q, contexts.soft.sources);
      askContextChars += contexts.soft.chars;
      askPromptChars += prompt[0]!.content.length + prompt[1]!.content.length;
      askRows.push({ q: query.q, kind: query.kind, expect: query.expect, found, n, sources: { strict: contexts.strict.sources.length, soft: contexts.soft.sources.length } });
    }
    for (const query of negatives) {
      askNegatives.push({
        q: query.q,
        kind: query.kind ?? 'negative',
        sources: {
          strict: (await buildAskContext({ repo: s.repo, embed: s.embed, aiConfigured: false, soft: false }, query.q)).sources.length,
          soft: (await buildAskContext({ repo: s.repo, embed: s.embed, aiConfigured: false, soft: true }, query.q)).sources.length,
        },
      });
    }
    const askKinds = [...new Set(askRows.map((row) => row.kind))];
    const originalAskRows = askRows.filter((row) => row.kind !== 'extra-word');
    const originalAskNegatives = askNegatives.filter((row) => row.kind !== 'negative-overlap');
    const extraAskRows = askRows.filter((row) => row.kind === 'extra-word');
    const negativeOverlapRows = askNegatives.filter((row) => row.kind === 'negative-overlap');
    const softHit = (subset: typeof askRows) => subset.filter((row) => row.found.soft).length / subset.length;
    const askSummary = {
      n: askRows.length,
      strict: {
        expectedInSources: r3(askRows.filter((row) => row.found.strict).length / askRows.length),
        byKind: Object.fromEntries(askKinds.map((kind) => {
          const subset = askRows.filter((row) => row.kind === kind);
          return [kind, { n: subset.length, expectedInSources: r3(subset.filter((row) => row.found.strict).length / subset.length) }];
        })),
        negativeSourcesTotal: askNegatives.reduce((sum, row) => sum + row.sources.strict, 0),
      },
      soft: {
        expectedInSources: r3(askRows.filter((row) => row.found.soft).length / askRows.length),
        byKind: Object.fromEntries(askKinds.map((kind) => {
          const subset = askRows.filter((row) => row.kind === kind);
          return [kind, { n: subset.length, expectedInSources: r3(subset.filter((row) => row.found.soft).length / subset.length) }];
        })),
        negativeSourcesTotal: askNegatives.reduce((sum, row) => sum + row.sources.soft, 0),
      },
      negatives: askNegatives,
      avgContextChars: Math.round(askContextChars / askRows.length),
      avgPromptChars: Math.round(askPromptChars / askRows.length),
      // Прежние флаги — для исходного набора; новые виды отдельно.
      targets: {
        expectedAtLeast90: softHit(originalAskRows) >= 0.9,
        negativesEmpty: originalAskNegatives.every((row) => row.sources.soft === 0),
        strict: {
          expectedAtLeast90: originalAskRows.filter((row) => row.found.strict).length / originalAskRows.length >= 0.9,
          negativesEmpty: originalAskNegatives.every((row) => row.sources.strict === 0),
        },
        extraWord: {
          n: extraAskRows.length,
          expectedInSources: r3(softHit(extraAskRows)),
          expectedAtLeast90: softHit(extraAskRows) >= 0.9,
        },
        negativeOverlap: {
          n: negativeOverlapRows.length,
          sources: negativeOverlapRows.reduce((sum, row) => sum + row.sources.soft, 0),
          negativesEmpty: negativeOverlapRows.every((row) => row.sources.soft === 0),
        },
      },
    };
    writeJson(sideReport('ask-eval.json'), {
      finishedAt: new Date().toISOString(),
      arch: process.arch,
      node: process.version,
      model: s.embed!.model,
      corpusPages: corpus.pages.length,
      summary: askSummary,
      queries: askRows,
    });

    // 4b. «Похожие записи»: для каждой страницы корпуса — первые 5 без порога, попадание по группам и расстояния.
    const groupOf = new Map<string, string>();
    for (const [group, ids] of Object.entries(similarSet.groups)) for (const id of ids) groupOf.set(id, group);
    const loners = new Set(similarSet.loners);
    const similarRows: {
      id: string;
      group: string | null;
      loner: boolean;
      items: { id: string | null; distance: number }[];
      nearestSame: number | null;
      nearestOther: number | null;
    }[] = [];
    for (const page of corpus.pages) {
      const id = idOf.get(page.id)!;
      const result = similarRecords(s.repo, s.embed, id, { maxDistance: 2, limit: 100 });
      const hits = result.hits.map((hit) => ({ id: seqOf.get(hit.item.id) ?? hit.item.id, distance: r3(hit.distance) }));
      const group = groupOf.get(page.id) ?? null;
      const same = group === null ? [] : hits.filter((hit) => groupOf.get(hit.id ?? '') === group).map((hit) => hit.distance);
      const other = hits.filter((hit) => groupOf.get(hit.id ?? '') !== group).map((hit) => hit.distance);
      similarRows.push({
        id: page.id,
        group,
        loner: loners.has(page.id),
        items: hits.slice(0, 5),
        nearestSame: same.length > 0 ? Math.min(...same) : null,
        nearestOther: other.length > 0 ? Math.min(...other) : null,
      });
    }
    const evaluatedRows = similarRows.filter((row) => row.group !== null || row.loner);
    const groupRows = evaluatedRows.filter((row) => row.group !== null);
    const hitsAt3 = groupRows.filter((row) => row.items.slice(0, 3).some((hit) => groupOf.get(hit.id ?? '') === row.group)).length;
    const sameDistances = groupRows.map((row) => row.nearestSame).filter((distance): distance is number => distance !== null);
    const otherDistances = groupRows.map((row) => row.nearestOther).filter((distance): distance is number => distance !== null);
    const lonerRows = evaluatedRows.filter((row) => row.loner);
    const lonersWith = (threshold: number) => lonerRows.filter((row) => row.items.some((hit) => hit.distance <= threshold)).length;
    const similarSummary = {
      groups: similarSet.groups,
      loners: similarSet.loners,
      evaluated: groupRows.length,
      hitAt3: hitsAt3,
      hitAt3Ratio: r3(hitsAt3 / groupRows.length),
      target: groupRows.length >= 7 ? '6 из 7' : `${groupRows.length} из ${groupRows.length}`,
      targetMet: hitsAt3 >= Math.min(6, groupRows.length),
      lonersWithHitsAtThreshold: lonersWith(SIMILAR_MAX_DISTANCE),
      threshold: SIMILAR_MAX_DISTANCE,
      nearestSame: { min: sameDistances.length ? Math.min(...sameDistances) : null, median: r3(median(sameDistances)), max: sameDistances.length ? Math.max(...sameDistances) : null, n: sameDistances.length },
      nearestOther: { min: otherDistances.length ? Math.min(...otherDistances) : null, median: r3(median(otherDistances)), max: otherDistances.length ? Math.max(...otherDistances) : null, n: otherDistances.length },
      sweep: [0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8].map((threshold) => ({
        threshold,
        groupsShown: groupRows.filter((row) => row.items.some((hit) => hit.distance <= threshold)).length,
        lonersWith: lonersWith(threshold),
      })),
      rows: evaluatedRows,
    };
    writeJson(sideReport('similar-eval.json'), {
      finishedAt: new Date().toISOString(),
      arch: process.arch,
      node: process.version,
      model: s.embed!.model,
      corpusPages: corpus.pages.length,
      summary: similarSummary,
    });

    // 5. Итоги по видам, сравнение строгого и мягкого.
    const kinds = [...new Set(rows.map((row) => row.kind))];
    const summary: Record<string, unknown> = {};
    for (const run of RUNS) {
      summary[run] = {
        all: metrics(rows.map((row) => row.rank[run]!)),
        byKind: Object.fromEntries(kinds.map((kind) => [kind, metrics(rows.filter((row) => row.kind === kind).map((row) => row.rank[run]!))])),
        medianMs: r3(median(times[run]!)),
      };
    }
    const softWorse = (strict: Run, soft: Run) =>
      rows
        .filter((row) => (row.rank[soft] === null && row.rank[strict] !== null) || (row.rank[soft] !== null && row.rank[strict] !== null && row.rank[soft]! > row.rank[strict]!))
        .map((row) => ({ q: row.q, kind: row.kind, strict: row.rank[strict], soft: row.rank[soft] }));
    const worse = { fts: softWorse('ftsStrict', 'ftsSoft'), hybrid: softWorse('hybridStrict', 'hybridSoft') };

    // 6. Подбор порога: распределение расстояний и что было бы при разных порогах.
    const expectedDistances = rows.map((row) => row.expectedDistance).filter((distance): distance is number => distance !== null);
    const otherDistancesAll = rows.map((row) => row.bestOtherDistance).filter((distance): distance is number => distance !== null);
    const negativeDistances = negative.map((row) => row.bestDistance).filter((distance): distance is number => distance !== null);
    const sweep = [0.45, 0.5, 0.55, 0.58, 0.6, 0.62, 0.65, 0.68, 0.7, 0.75].map((threshold) => ({
      threshold,
      expectedWithin: `${expectedDistances.filter((distance) => distance <= threshold).length}/${rows.length}`,
      othersWithin: `${otherDistancesAll.filter((distance) => distance <= threshold).length}/${rows.length}`,
      negativesWithin: `${negativeDistances.filter((distance) => distance <= threshold).length}/${negative.length}`,
    }));
    const distances = {
      expected: { min: Math.min(...expectedDistances), median: r3(median(expectedDistances)), max: Math.max(...expectedDistances) },
      bestOther: { min: Math.min(...otherDistancesAll), median: r3(median(otherDistancesAll)), max: Math.max(...otherDistancesAll) },
      negativeBest: { min: Math.min(...negativeDistances), median: r3(median(negativeDistances)), max: Math.max(...negativeDistances) },
    };

    const report = {
      finishedAt: new Date().toISOString(),
      arch: process.arch,
      node: process.version,
      model: s.embed!.model,
      vectorMaxDistance: VECTOR_MAX_DISTANCE,
      index: { ms: indexMs, chunks, peakRssMb: Math.round(peakRss / 1048576) },
      summary,
      negative,
      distances,
      sweep,
      softWorse: worse,
      queries: rows,
      similar: similarSummary,
      targets: {
        hybridSoftHit5: metrics(rows.map((row) => row.rank.hybridSoft!)).hit5 >= 0.85,
        nameAndPhraseHit1: ['name', 'phrase'].every((kind) => rows.filter((row) => row.kind === kind).every((row) => row.rank.hybridSoft === 1 && (row.rank.ftsSoft == null || row.rank.hybridSoft! <= row.rank.ftsSoft))),
        negativeSoftAtMost2: negative.filter((row) => row.kind === 'negative').every((row) => (row.results.hybridSoft ?? 0) <= 2),
      },
    };
    writeJson(mainReport, report);

    // Таблицы.
    console.log(`\nhit@1 / hit@5 / MRR (порог ${VECTOR_MAX_DISTANCE}); strict = без добора, soft = с добором`);
    console.log(`| вид | n | fts strict | fts soft | hybrid strict | hybrid soft | vector |`);
    console.log('|---|---|---|---|---|---|---|');
    const byRun = (run: Run) => summary[run] as { all: Metrics; byKind: Record<string, Metrics>; medianMs: number };
    console.log(`| всего | ${rows.length} | ${cell(byRun('ftsStrict').all)} | ${cell(byRun('ftsSoft').all)} | ${cell(byRun('hybridStrict').all)} | ${cell(byRun('hybridSoft').all)} | ${cell(byRun('vector').all)} |`);
    for (const kind of kinds) {
      console.log(`| ${kind} | ${byRun('ftsStrict').byKind[kind]!.n} | ${cell(byRun('ftsStrict').byKind[kind]!)} | ${cell(byRun('ftsSoft').byKind[kind]!)} | ${cell(byRun('hybridStrict').byKind[kind]!)} | ${cell(byRun('hybridSoft').byKind[kind]!)} | ${cell(byRun('vector').byKind[kind]!)} |`);
    }
    console.log(`| медиана, мс | | ${RUNS.map((run) => byRun(run).medianMs.toFixed(1)).join(' | ')} |`);
    console.log('\nместа по запросам (fts / hybrid, strict → soft):');
    for (const row of rows) console.log(`  [${row.kind}] ${row.q} → ${row.expect}: fts ${row.rank.ftsStrict} → ${row.rank.ftsSoft}, hybrid ${row.rank.hybridStrict} → ${row.rank.hybridSoft}, vector ${row.rank.vector}; d=${row.expectedDistance}`);
    if (worse.fts.length || worse.hybrid.length) {
      console.log('\nмягкий хуже строгого:');
      for (const row of worse.fts) console.log(`  fts [${row.kind}] ${row.q}: ${row.strict} → ${row.soft}`);
      for (const row of worse.hybrid) console.log(`  hybrid [${row.kind}] ${row.q}: ${row.strict} → ${row.soft}`);
    }
    console.log('\nnegative: результатов fts strict / fts soft / hybrid strict / hybrid soft, лучшее расстояние');
    for (const row of negative) {
      console.log(`  [${row.kind}] ${row.q}: ${row.results.ftsStrict} / ${row.results.ftsSoft} / ${row.results.hybridStrict} / ${row.results.hybridSoft}, ${row.bestDistance}`);
    }
    console.log(`\nрасстояния: ${JSON.stringify(distances)}`);
    console.log(`цели: ${JSON.stringify(report.targets)}; пик RSS ${report.index.peakRssMb} МБ`);
    console.log(`отчёт: ${mainReport}`);
    console.log(`\n«Спросить AI»: ожидаемая запись в источниках strict ${(askSummary.strict.expectedInSources * 100).toFixed(1)}% (${askRows.filter((row) => row.found.strict).length}/${askRows.length}), soft ${(askSummary.soft.expectedInSources * 100).toFixed(1)}% (${askRows.filter((row) => row.found.soft).length}/${askRows.length})`);
    for (const kind of askKinds) console.log(`  ${kind}: strict ${(askSummary.strict.byKind[kind]!.expectedInSources * 100).toFixed(1)}%, soft ${(askSummary.soft.byKind[kind]!.expectedInSources * 100).toFixed(1)}% (${askSummary.soft.byKind[kind]!.n})`);
    console.log(`  negative strict/soft: ${askNegatives.map((row) => `${row.q} — ${row.sources.strict}/${row.sources.soft}`).join('; ') || 'нет'}`);
    console.log(`  средний контекст ${askSummary.avgContextChars} симв., сообщение модели ${askSummary.avgPromptChars} симв.`);
    console.log(`  цели «Спросить AI»: ${JSON.stringify(askSummary.targets)}`);
    console.log(`отчёт: ${sideReport('ask-eval.json')}`);
    console.log(`\n«Похожие»: попадание в группу среди первых 3 — ${hitsAt3}/${groupRows.length} (${(similarSummary.hitAt3Ratio * 100).toFixed(1)}%), одиночки с похожими при ${SIMILAR_MAX_DISTANCE}: ${similarSummary.lonersWithHitsAtThreshold}`);
    console.log(`отчёт: ${sideReport('similar-eval.json')}`);
  } finally {
    clearInterval(sampler);
    await s.stop();
    db.close();
    lock.release();
  }
}

// ---------- Режим снимка базы ----------

type DbQueryFile = { queries?: DbQuery[]; negative?: { q: string }[] };

function rankOf(ids: string[], expect: string[]): Rank {
  for (let i = 0; i < ids.length; i++) if (expect.includes(ids[i]!)) return i + 1;
  return null;
}

async function dbMain(dbFile: string): Promise<void> {
  const queriesFile = arg('queries');
  if (!queriesFile) {
    console.error('для --db нужен --queries <файл.json>');
    process.exit(2);
  }
  const sourceFile = path.resolve(dbFile);
  const reportFile = argumentPath(arg('report') ?? path.join(REPORT_DIR, 'search-db-eval.json'));
  const snapshotDir = path.join(path.resolve(TMP!), 'eval-snapshot');
  const snapshot = path.join(snapshotDir, 'workdesk.db');
  const copyFiles = [snapshot, `${snapshot}-wal`, `${snapshot}-shm`].map(realPath);
  const sourceFiles = [sourceFile, `${sourceFile}-wal`, `${sourceFile}-shm`].map(realPath);
  if (copyFiles.includes(realPath(sourceFile)) || /-(?:wal|shm)$/.test(sourceFile)) {
    console.error(`--db должен указывать на исходную базу, а не на копию или её -wal/-shm: ${dbFile}`);
    process.exit(2);
  }
  if (sourceFiles.includes(realPath(reportFile)) || copyFiles.includes(realPath(reportFile))) {
    console.error(`--report не должен совпадать с базой, снимком или их -wal/-shm: ${reportFile}`);
    process.exit(2);
  }
  const queryFile = readJson<DbQueryFile>(path.resolve(queriesFile));
  const queries = queryFile.queries ?? [];
  const negatives = queryFile.negative ?? [];
  for (const query of queries) {
    if (typeof query.q !== 'string' || !Array.isArray(query.expect) || typeof query.kind !== 'string') throw new Error('неверный файл запросов');
  }

  const lock = await acquireHeavyLock({ label: 'stage8-eval-db' });
  fs.mkdirSync(snapshotDir, { recursive: true });
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(snapshot + suffix, { force: true });
  // Исходник — только для чтения; дальше работаем с копией.
  const source = new Database(path.resolve(dbFile), { readonly: true, fileMustExist: true });
  try {
    await source.backup(snapshot);
  } finally {
    source.close();
  }
  const db = openDb(snapshot);
  const s = createServices(db, configFor(snapshotDir));
  try {
    const stale = (
      db
        .prepare(
          `SELECT count(*) FROM records r WHERE NOT EXISTS (
             SELECT 1 FROM chunks c JOIN chunk_vecs v ON v.rowid = c.id
             WHERE c.record_id = r.id AND c.rev = r.content_rev)`,
        )
        .pluck()
        .get() as number
    ) ?? 0;
    const keywordRows = db.prepare('SELECT keywords FROM record_ai').pluck().all() as (string | null)[];
    const keywords = { records: keywordRows.length, withKeywords: 0, empty: 0, missing: 0 };
    for (const raw of keywordRows) {
      if (raw === null) {
        keywords.missing++;
        continue;
      }
      let nonEmpty = false;
      try {
        const value: unknown = JSON.parse(raw);
        nonEmpty = Array.isArray(value) && value.length > 0;
      } catch {
        // битое значение — как пустой список
      }
      if (nonEmpty) keywords.withKeywords++;
      else keywords.empty++;
    }
    console.log(`снимок: ${snapshot}; записей без свежих векторов: ${stale}`);
    console.log(`keywords: ${JSON.stringify(keywords)}`);
    // Миграция 009 ставит embed закладкам с «Зачем»: выполняем задачи до замера и считаем пересчитанные записи.
    const whyPending = db
      .prepare(
        `SELECT DISTINCT j.record_id FROM jobs j JOIN records r ON r.id = j.record_id
         WHERE j.kind = 'embed' AND j.status IN ('pending', 'running')
           AND r.kind = 'bookmark' AND r.why IS NOT NULL AND trim(r.why) <> ''`,
      )
      .pluck()
      .all() as string[];
    const drained = await s.embedRunner.drain();
    const jobStatus = db.prepare("SELECT status FROM jobs WHERE record_id = ? AND kind = 'embed'").pluck();
    const whyReindexed = whyPending.filter((id) => jobStatus.get(id) === 'done').length;
    console.log(`пересчёт «Зачем»: записей ${whyPending.length}, пересчитано ${whyReindexed}; задач embed выполнено ${drained}`);
    const staleAfter = (
      db
        .prepare(
          `SELECT count(*) FROM records r WHERE NOT EXISTS (
             SELECT 1 FROM chunks c JOIN chunk_vecs v ON v.rowid = c.id
             WHERE c.record_id = r.id AND c.rev = r.content_rev)`,
        )
        .pluck()
        .get() as number
    ) ?? 0;
    console.log(`после пересчёта записей без свежих векторов: ${staleAfter}`);
    const deps = { repo: s.repo, embed: s.embed, aiConfigured: false, queryTimeoutMs: 30_000 };
    if (queries.length > 0) await searchRecords(deps, 'прогрев', { mode: 'vector' });

    const rows: { n: number; kind: string; expect: string[]; rank: Record<string, Rank>; expectedDistance: number | null }[] = [];
    for (const [index, query] of queries.entries()) {
      const rank: Record<string, Rank> = {};
      for (const run of RUNS) {
        const result = await searchRecords(deps, query.q, { limit: 50, mode: modeOf(run), soft: softOf(run) });
        if (result.mode !== modeOf(run)) throw new Error(`режим ${run} не сработал: ${result.mode}`);
        rank[run] = rankOf(result.items.map((item) => item.id), query.expect);
      }
      const qv = await s.embed!.embedQuery(query.q);
      const hits = vectorHits(s.repo, qv, 'all', { maxDistance: 2, limit: 200 });
      const expected = hits.find((hit) => query.expect.includes(hit.recordId));
      rows.push({ n: index + 1, kind: query.kind, expect: query.expect, rank, expectedDistance: expected ? r3(expected.distance) : null });
    }

    const negativeRows: { n: number; rank: Record<string, number> }[] = [];
    for (const [index, query] of negatives.entries()) {
      const counts: Record<string, number> = {};
      for (const run of RUNS) counts[run] = (await searchRecords(deps, query.q, { limit: 50, mode: modeOf(run), soft: softOf(run) })).items.length;
      negativeRows.push({ n: queries.length + index + 1, rank: counts });
    }

    const askRows: { n: number; kind: string; expect: string[]; rank: Record<'strict' | 'soft', Rank>; sources: Record<'strict' | 'soft', number> }[] = [];
    for (const [index, query] of queries.entries()) {
      const contexts = {
        strict: await buildAskContext({ repo: s.repo, embed: s.embed, aiConfigured: false, soft: false }, query.q),
        soft: await buildAskContext({ repo: s.repo, embed: s.embed, aiConfigured: false, soft: true }, query.q),
      };
      askRows.push({
        n: index + 1,
        kind: query.kind,
        expect: query.expect,
        rank: {
          strict: rankOf(contexts.strict.sources.map((source) => source.recordId), query.expect),
          soft: rankOf(contexts.soft.sources.map((source) => source.recordId), query.expect),
        },
        sources: { strict: contexts.strict.sources.length, soft: contexts.soft.sources.length },
      });
    }
    const askNegatives: { n: number; sources: Record<'strict' | 'soft', number> }[] = [];
    for (const [index, query] of negatives.entries()) {
      askNegatives.push({
        n: queries.length + index + 1,
        sources: {
          strict: (await buildAskContext({ repo: s.repo, embed: s.embed, aiConfigured: false, soft: false }, query.q)).sources.length,
          soft: (await buildAskContext({ repo: s.repo, embed: s.embed, aiConfigured: false, soft: true }, query.q)).sources.length,
        },
      });
    }

    const kinds = [...new Set(rows.map((row) => row.kind))];
    const summary: Record<string, unknown> = {};
    for (const run of RUNS) {
      summary[run] = {
        all: metrics3(rows.map((row) => row.rank[run]!)),
        byKind: Object.fromEntries(kinds.map((kind) => [kind, metrics3(rows.filter((row) => row.kind === kind).map((row) => row.rank[run]!))])),
      };
    }
    const askSummary = {
      strict: metrics3(askRows.map((row) => row.rank.strict)),
      soft: metrics3(askRows.map((row) => row.rank.soft)),
      negativeSources: {
        strict: askNegatives.reduce((sum, row) => sum + row.sources.strict, 0),
        soft: askNegatives.reduce((sum, row) => sum + row.sources.soft, 0),
      },
    };
    const report = {
      finishedAt: new Date().toISOString(),
      arch: process.arch,
      node: process.version,
      model: s.embed!.model,
      staleRecords: stale,
      keywords,
      staleRecordsAfterWhy: staleAfter,
      whyReindexed: { records: whyPending.length, recalculated: whyReindexed, jobsDrained: drained },
      queryCount: queries.length,
      negativeCount: negatives.length,
      summary,
      ask: askSummary,
      queries: rows,
      negative: negativeRows,
      askQueries: askRows,
      askNegative: askNegatives,
    };
    writeJson(reportFile, report);

    console.log(`\nhit@1 / hit@3 / MRR по видам (снимок базы, только ID и места)`);
    console.log(`| вид | n | fts strict | fts soft | hybrid strict | hybrid soft | vector |`);
    console.log('|---|---|---|---|---|---|---|');
    const byRun = (run: Run) => summary[run] as { all: Metrics3; byKind: Record<string, Metrics3> };
    console.log(`| всего | ${rows.length} | ${cell3(byRun('ftsStrict').all)} | ${cell3(byRun('ftsSoft').all)} | ${cell3(byRun('hybridStrict').all)} | ${cell3(byRun('hybridSoft').all)} | ${cell3(byRun('vector').all)} |`);
    for (const kind of kinds) {
      console.log(`| ${kind} | ${byRun('ftsStrict').byKind[kind]!.n} | ${cell3(byRun('ftsStrict').byKind[kind]!)} | ${cell3(byRun('ftsSoft').byKind[kind]!)} | ${cell3(byRun('hybridStrict').byKind[kind]!)} | ${cell3(byRun('hybridSoft').byKind[kind]!)} | ${cell3(byRun('vector').byKind[kind]!)} |`);
    }
    console.log('\nместа по запросам: fts strict/soft, hybrid strict/soft, вектор; расстояние ожидаемой');
    for (const row of rows) console.log(`  #${row.n} [${row.kind}] ${row.expect.join(',')}: ${row.rank.ftsStrict}/${row.rank.ftsSoft}, ${row.rank.hybridStrict}/${row.rank.hybridSoft}, ${row.rank.vector}; d=${row.expectedDistance}`);
    console.log('отрицательные: число результатов fts strict/soft, hybrid strict/soft');
    for (const row of negativeRows) console.log(`  #${row.n}: ${row.rank.ftsStrict}/${row.rank.ftsSoft}, ${row.rank.hybridStrict}/${row.rank.hybridSoft}`);
    console.log(`«Спросить AI»: strict ${JSON.stringify(askSummary.strict)}, soft ${JSON.stringify(askSummary.soft)}; отрицательные источники ${JSON.stringify(askSummary.negativeSources)}`);
    console.log(`отчёт: ${reportFile}`);
  } finally {
    await s.stop();
    db.close();
    lock.release();
  }
}

const dbArg = arg('db');
const main = dbArg ? dbMain(dbArg) : corpusMain();
main.catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
