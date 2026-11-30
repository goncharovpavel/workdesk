import path from 'node:path';
import type { FullRecord } from '@workdesk/shared';
import type { FakeAi } from '../lib/fake-ai';
import { sleep } from '../lib/procs';
import { SCREENS, SERVER, api, captureByButton, log, until, type Browser, type Checks } from './context';
import { typeNote, waitEmbedIdle, type ScenarioResult } from './ai';

/**
 * Сценарии этапа 5 «Спросить AI»: поток со ссылками и источниками, пустая база, «НЕ НАЙДЕНО»,
 * приватность (канарейка не уходит) и «Остановить» (поддельный AI видит закрытое соединение).
 */

type Snapshot = {
  phase: string;
  state: string;
  answer: string;
  notFound: boolean;
  sources: { n: number; title: string; host: string; href: string; cited: boolean }[];
  cites: { n: number; href: string; title: string }[];
  fts: boolean;
  truncated: boolean;
  error: string;
  stop: boolean;
  looking: string;
};

const SNAPSHOT = `const panel = document.querySelector('.ask-panel');
  const sources = [...document.querySelectorAll('.ask-source')].map((li) => ({
    n: Number(li.getAttribute('data-n')),
    title: li.querySelector('a')?.textContent ?? '',
    host: (li.querySelector('.ask-source-host')?.textContent ?? '').replace(/^\\s*·\\s*/, ''),
    href: li.querySelector('a')?.getAttribute('href') ?? '',
    cited: li.classList.contains('cited'),
  }));
  return {
    phase: panel ? (panel.getAttribute('data-phase') ?? '') : '',
    state: document.querySelector('.ask-state')?.textContent ?? '',
    answer: document.querySelector('.ask-answer')?.textContent ?? '',
    notFound: document.querySelector('.ask-answer')?.getAttribute('data-not-found') === 'true',
    sources,
    cites: [...document.querySelectorAll('.ask-answer a.cite')].map((a) => ({
      n: Number(a.textContent), href: a.getAttribute('href') ?? '', title: a.getAttribute('title') ?? '',
    })),
    fts: Boolean(document.querySelector('.ask-fts')),
    truncated: Boolean(document.querySelector('.ask-truncated')),
    error: document.querySelector('.ask-error .problem')?.textContent ?? '',
    stop: Boolean(document.querySelector('.ask-stop')),
    looking: document.querySelector('.ask-looking')?.textContent ?? '',
  };`;

const snapshot = (b: Browser): Promise<Snapshot> => b.content<Snapshot>(SNAPSHOT);

type Watch = { phases: string[]; lengths: number[]; last: Snapshot | null };

/** Нажать «Спросить AI» на главной и следить за состояниями до done/error. */
async function askAndWatch(b: Browser, question: string, timeoutMs = 60_000): Promise<Watch> {
  const tab = await b.openTab(`${SERVER}/?q=${encodeURIComponent(question)}`, 1500);
  const phases: string[] = [];
  const lengths: number[] = [];
  let last: Snapshot | null = null;
  try {
    await b.clickElement('.ask-button');
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const snap = await snapshot(b);
      last = snap;
      if (snap.phase !== '' && phases.at(-1) !== snap.phase) phases.push(snap.phase);
      if (snap.phase === 'answering' && snap.answer.length > 0 && lengths.at(-1) !== snap.answer.length) lengths.push(snap.answer.length);
      if (snap.phase === 'done' || snap.phase === 'error' || snap.phase === 'stopped') break;
      await sleep(80);
    }
  } finally {
    await b.closeTab(tab);
  }
  return { phases, lengths, last };
}

/** 1. Ответ со ссылками: текст приходит частями, [1] ведёт на карточку фикстуры, [9] нет, источники есть. */
export async function answerCheck(b: Browser): Promise<ScenarioResult & { recordId: string | null }> {
  const checks: Checks = {};
  const page = await captureByButton(b, 'fixture-article-ask', b.fx.url('article.html?variant=ask'));
  checks.saved = page.ok;
  const id = page.recordId ?? null;
  if (!id) return { ok: false, checks, recordId: null };
  const idle = await waitEmbedIdle();
  checks.embedIdle = idle.ok;
  const watch = await askAndWatch(b, 'кеширование ответов сервера и свежесть страниц');
  const snap = watch.last;
  checks.phases = watch.phases.join(' → ');
  checks.answerLengths = watch.lengths.length;
  checks.phase = snap?.phase ?? '';
  checks.answer = snap?.answer ?? '';
  checks.error = snap?.error ?? '';
  // В отрисованном тексте [1] — ссылка с текстом «1», скобки рисует интерфейс.
  checks.hasOne = snap?.cites.some((c) => c.n === 1) === true;
  checks.hasNine = Boolean(snap?.answer.includes('[9]')) || snap?.cites.some((c) => c.n === 9) === true;
  checks.sources = snap?.sources.length ?? 0;
  checks.cite = snap?.cites.map((c) => `${c.n}:${c.href}`).join(',') ?? '';
  const first = snap?.sources.find((s) => s.n === 1);
  checks.firstHref = first?.href ?? null;
  checks.firstHost = first?.host ?? null;
  let citedRecordHost: string | null = null;
  const citedId = /^\/r\/([A-Za-z0-9_-]+)$/.exec(snap?.cites.find((c) => c.n === 1)?.href ?? '')?.[1];
  if (citedId) citedRecordHost = (await api<FullRecord>(`/api/records/${citedId}`)).host;
  checks.citedRecordHost = citedRecordHost;
  checks.citedRecordIsFixture = citedRecordHost === new URL(b.fx.origin).hostname;
  checks.citedHighlighted = snap?.sources.find((s) => s.n === 1)?.cited === true;
  let screenshot: string | null = null;
  if (snap && snap.phase === 'done') {
    // Блок уже закрыт (вкладка закрыта) — скриншот снимается на новой.
    const shot = await b.openTab(`${SERVER}/?q=${encodeURIComponent('кеширование ответов сервера и свежесть страниц')}`, 1200);
    try {
      await b.clickElement('.ask-button');
      await until(async () => ((await snapshot(b)).phase === 'done' ? true : null), 30_000, 200);
      screenshot = await b.screenshotPage(path.join(SCREENS, 'ask-answer.png'));
    } finally {
      await b.closeTab(shot);
    }
  }
  const ok =
    watch.phases.includes('thinking') &&
    watch.phases.includes('answering') &&
    watch.lengths.length >= 2 &&
    snap?.phase === 'done' &&
    checks.hasOne === true &&
    checks.hasNine === false &&
    checks.sources > 0 &&
    checks.citedRecordIsFixture === true &&
    checks.citedHighlighted === true;
  log(`ответ со ссылками: ${JSON.stringify(checks)}`);
  return { ok, checks, screenshot, recordId: id };
}

/** 2. Нечего искать: «В базе не найдено», к поддельному AI нет ни одного нового запроса. */
export async function emptyCheck(b: Browser, fake: FakeAi): Promise<ScenarioResult> {
  const checks: Checks = {};
  const before = fake.requests.length;
  const watch = await askAndWatch(b, 'рецепт борща на говяжьем бульоне');
  await sleep(300);
  checks.phase = watch.last?.phase ?? '';
  checks.answer = watch.last?.answer ?? '';
  checks.notFound = watch.last?.notFound === true;
  checks.newRequests = fake.requests.length - before;
  let screenshot: string | null = null;
  const tab = await b.openTab(`${SERVER}/?q=${encodeURIComponent('рецепт борща на говяжьем бульоне')}`, 1200);
  try {
    await b.clickElement('.ask-button');
    await until(async () => ((await snapshot(b)).phase === 'done' ? true : null), 30_000, 200);
    screenshot = await b.screenshotPage(path.join(SCREENS, 'ask-not-found.png'));
  } finally {
    await b.closeTab(tab);
  }
  const ok = watch.last?.phase === 'done' && checks.notFound === true && checks.answer === 'В базе не найдено.' && checks.newRequests === 0;
  log(`нечего искать: ${JSON.stringify(checks)}`);
  return { ok, checks, screenshot };
}

/** 3. Модель не нашла: «несуществующий» о фикстуре → источники есть, ответ заменён на «В базе не найдено». */
export async function modelNotFoundCheck(b: Browser): Promise<ScenarioResult> {
  const checks: Checks = {};
  const watch = await askAndWatch(b, 'несуществующий вопрос про кеширование ответов сервера');
  checks.phase = watch.last?.phase ?? '';
  checks.sources = watch.last?.sources.length ?? 0;
  checks.answer = watch.last?.answer ?? '';
  checks.notFound = watch.last?.notFound === true;
  checks.deltas = watch.lengths.length;
  const ok = watch.last?.phase === 'done' && checks.sources > 0 && checks.notFound === true && checks.answer === 'В базе не найдено.';
  log(`модель не нашла: ${JSON.stringify(checks)}`);
  return { ok, checks };
}

/** 4. Приватность: канарейки приватной заметки нет ни в одном теле запроса, текст обычной — есть. */
export async function askPrivacyCheck(b: Browser, fake: FakeAi): Promise<ScenarioResult> {
  const checks: Checks = {};
  const canary = `ASK-CANARY-${Date.now().toString(36)}-приватно`;
  const marker = `обычная-ask-${Date.now().toString(36)}`;
  const topic = 'маячный фонарь на берегу';
  const privId = await typeNote(b, `Приватная заметка\n${canary}. ${topic}. ${'Секретный текст про маяк. '.repeat(10)}`, true);
  const openId = await typeNote(b, `Обычная заметка ${marker}\n${topic}. ${'Обычный текст про маяк и фонарь. '.repeat(10)}`, false);
  checks.privCreated = privId !== null;
  checks.openCreated = openId !== null;
  if (privId) checks.privPrivate = (await api<FullRecord>(`/api/records/${privId}`)).private;
  checks.embedIdle = (await waitEmbedIdle()).ok;
  const before = fake.requests.length;
  const watch = await askAndWatch(b, `${topic} и что с ним делать`);
  checks.phase = watch.last?.phase ?? '';
  checks.sources = watch.last?.sources.length ?? 0;
  await sleep(300);
  const newBodies = fake.requests.slice(before);
  const bodies = newBodies.map((r) => JSON.stringify(r));
  checks.newRequests = bodies.length;
  checks.canaryInBodies = bodies.some((x) => x.includes(canary));
  checks.openInBodies = bodies.some((x) => x.includes(marker));
  checks.openInStreamBody = newBodies.some((r) => {
    const body = r as { stream?: unknown };
    return body.stream === true && JSON.stringify(r).includes(marker);
  });
  // Процитированные источники остаются, остальные спрятаны до «Ещё N просмотрено»:
  // раскрываем список, чтобы проверять не только показанную часть.
  let sourceIds: string[] = [];
  const sourcesTab = await b.openTab(`${SERVER}/?q=${encodeURIComponent(`${topic} и что с ним делать`)}`, 1200);
  try {
    await b.clickElement('.ask-button');
    // Во время ответа: строка «Смотрю N записей», списка источников ещё нет.
    const during = await until(async () => {
      const snap = await snapshot(b);
      return snap.looking !== '' ? snap : null;
    }, 15_000, 40);
    checks.duringLooking = during !== null && /^Смотрю \d+ (запись|записи|записей)$/.test(during.looking);
    checks.duringSourcesHidden = during !== null && during.sources.length === 0;
    await until(async () => ((await snapshot(b)).phase === 'done' ? true : null), 30_000, 200);
    const more = await b.content<boolean>(`return Boolean(document.querySelector('.ask-more-sources'));`);
    const moreText = await b.content<string>(`return document.querySelector('.ask-more-sources')?.textContent?.trim() ?? '';`);
    checks.moreSources = more;
    checks.moreSourcesText = moreText;
    checks.moreSourcesLabel = more ? /^Ещё \d+ просмотренн(ая запись|ые записи|ых записей)$/.test(moreText) : true;
    if (more) await b.clickElement('.ask-more-sources');
    const hrefs = await b.content<string[]>(`return [...document.querySelectorAll('.ask-source a')].map((a) => a.getAttribute('href') || '');`);
    sourceIds = hrefs.map((href) => /^\/r\/([A-Za-z0-9_-]+)$/.exec(href)?.[1] ?? '').filter((id) => id !== '');
    checks.allSourcesShown = (await b.content<number>(`return document.querySelectorAll('.ask-source').length;`)) === hrefs.length;
  } finally {
    await b.closeTab(sourcesTab);
  }
  checks.sourceIds = sourceIds.join(' | ');
  checks.privateInSources = privId !== null && sourceIds.includes(privId);
  checks.openInSources = openId !== null && sourceIds.includes(openId);
  const ok =
    checks.privPrivate === true &&
    checks.newRequests > 0 &&
    checks.canaryInBodies === false &&
    checks.openInStreamBody === true &&
    checks.privateInSources === false &&
    checks.duringLooking === true &&
    checks.duringSourcesHidden === true &&
    checks.moreSourcesLabel === true &&
    checks.allSourcesShown === true;
  log(`приватность «Спросить AI»: ${JSON.stringify(checks)}`);
  return { ok, checks };
}

/** 5. Остановить: поток оборван, поддельный AI видит закрытое соединение. */
export async function stopCheck(b: Browser, fake: FakeAi): Promise<ScenarioResult> {
  const checks: Checks = {};
  const abortedBefore = fake.aborted;
  const tab = await b.openTab(`${SERVER}/?q=${encodeURIComponent('кеширование ответов сервера')}`, 1500);
  try {
    await b.clickElement('.ask-button');
    const answering = await until(async () => {
      const snap = await snapshot(b);
      return snap.phase === 'answering' && snap.answer.length > 0 ? snap : null;
    }, 30_000, 60);
    checks.started = answering !== null;
    if (!answering) return { ok: false, checks };
    await b.clickElement('.ask-stop');
    checks.stoppedPhase = await until(async () => ((await snapshot(b)).phase === 'stopped' ? true : null), 5_000, 100);
    checks.aborted = await until(async () => (fake.aborted > abortedBefore ? true : null), 8_000, 100);
    checks.stopButtonGone = !(await snapshot(b)).stop;
  } finally {
    await b.closeTab(tab);
  }
  const ok = checks.started === true && checks.stoppedPhase === true && checks.aborted === true;
  log(`остановить: ${JSON.stringify(checks)}`);
  return { ok, checks };
}

/** Все сценарии этапа 5 по порядку. */
export async function askChecks(b: Browser, fake: FakeAi) {
  const answer = await answerCheck(b);
  const empty = await emptyCheck(b, fake);
  const modelNotFound = await modelNotFoundCheck(b);
  const privacy = await askPrivacyCheck(b, fake);
  const stop = await stopCheck(b, fake);
  return { answer, empty, modelNotFound, privacy, stop };
}
