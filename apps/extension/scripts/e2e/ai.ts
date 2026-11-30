import path from 'node:path';
import type { FullRecord, ProcessingResponse, SearchResponse } from '@workdesk/shared';
import { embedStateText } from '../../../web/src/format';
import type { FakeAi } from '../lib/fake-ai';
import { sleep } from '../lib/procs';
import { Browser, SCREENS, SERVER, api, captureByButton, log, until, type Checks } from './context';
import { textOf, waitText } from './notes';

/**
 * Сценарии этапа 4: обработка через поддельный AI, смысловой поиск настоящей моделью, приватность, ошибка и повтор.
 * Правила доменов на фикстурах не срабатывают (хост fixtures.test) — их проверяют тесты vitest.
 */

export type ScenarioResult = { ok: boolean; checks: Checks; screenshot?: string | null };

const processingOf = (id: string) => api<FullRecord>(`/api/records/${id}`).then((r) => r.processing);

async function waitProcessing(id: string, want: FullRecord['processing'], timeoutMs: number): Promise<boolean> {
  return (await until(async () => ((await processingOf(id)) === want ? true : null), timeoutMs, 500)) === true;
}

/** Ждать, пока очередь embed опустеет (настоящая модель). */
export async function waitEmbedIdle(timeoutMs = 180_000): Promise<{ ok: boolean; ms: number }> {
  const t0 = Date.now();
  const ok = await until(async () => {
    const st = await api<ProcessingResponse>('/api/processing');
    return st.jobs.embed.pending === 0 && st.jobs.embed.running === 0 ? true : null;
  }, timeoutMs, 500);
  return { ok: ok === true, ms: Date.now() - t0 };
}

/** 1. Обработка: фикстура-статья через плагин → processing: done → в карточке пересказ, теги и тип; в списке пересказ вместо описания. */
export async function processingCheck(b: Browser): Promise<ScenarioResult & { recordId: string | null }> {
  const checks: Checks = {};
  const page = await captureByButton(b, 'fixture-article-ai', b.fx.url('article.html?variant=ai'));
  checks.saved = page.ok;
  const id = page.recordId ?? null;
  if (!id) return { ok: false, checks, recordId: null };
  const t0 = Date.now();
  checks.done = await waitProcessing(id, 'done', 60_000);
  checks.doneMs = Date.now() - t0;
  const rec = await api<FullRecord>(`/api/records/${id}`);
  checks.apiTitle = rec.title;
  checks.apiType = rec.type;
  checks.apiSummary = rec.ai?.summary ?? null;
  checks.apiTags = rec.tags.join(',');
  // Карточка в интерфейсе.
  const card = await b.openTab(`${SERVER}/r/${id}`, 1500);
  let screenshot: string | null = null;
  try {
    checks.uiSummary = (await textOf(b, '.ai-block .summary')) === rec.ai?.summary;
    // Тип теперь выбирается списком: проверяем подпись выбранного пункта.
    checks.uiType = await b.content<string>(`const s = document.querySelector('select.type-select'); return s && s.selectedOptions[0] ? s.selectedOptions[0].textContent : '';`);
    checks.uiTags = await b.content<string>(`return [...document.querySelectorAll('.record-side .tag')].map((t) => t.textContent).join(',');`);
    checks.uiTitle = await textOf(b, 'h1');
    // Заголовок — со страницы, а не от AI; отдельной строки «Заголовок страницы» нет.
    checks.uiTitleMatches = checks.uiTitle === rec.title && (rec.title === rec.card.title || rec.title === rec.tabTitle);
    checks.uiNoPageTitle = await b.content<boolean>(`return !document.querySelector('.page-title');`);
    screenshot = await b.screenshotPage(path.join(SCREENS, 'card-ai.png'));
  } finally {
    await b.closeTab(card);
  }
  // Список: пересказ вместо описания.
  const list = await b.openTab(`${SERVER}/`, 1500);
  try {
    checks.listSnippet = await b.content<string>(
      `const a = [...document.querySelectorAll('li.item')].find((li) => li.querySelector('a.title')?.getAttribute('href') === arguments[0]);
       return a ? a.querySelector('.snippet')?.textContent ?? '' : '';`,
      [`/r/${id}`],
    );
  } finally {
    await b.closeTab(list);
  }
  const ok =
    checks.done === true &&
    checks.uiSummary === true &&
    checks.uiType === 'статья' &&
    String(checks.uiTags).includes('фикстура') &&
    checks.listSnippet === rec.ai?.summary &&
    checks.uiTitleMatches === true &&
    checks.uiNoPageTitle === true;
  log(`обработка: ${JSON.stringify(checks)}`);
  return { ok, checks, screenshot, recordId: id };
}

/** 2. Смысловой поиск: русский запрос словами, которых нет в тексте, находит английскую фикстуру; пометка «по смыслу». */
export async function meaningCheck(b: Browser, landingId: string | null): Promise<ScenarioResult> {
  const checks: Checks = {};
  const idle = await waitEmbedIdle();
  checks.embedIdle = idle.ok;
  checks.embedWaitMs = idle.ms;
  const q = 'светодиодная подсветка для сканирования фотоплёнки';
  const res = await api<SearchResponse>(`/api/search?q=${encodeURIComponent(q)}&limit=20`);
  checks.mode = res.mode;
  const hit = res.items.findIndex((i) => i.id === landingId);
  checks.rank = hit >= 0 ? hit + 1 : null;
  checks.match = hit >= 0 ? (res.items[hit]!.match ?? null) : null;
  const fts = await api<SearchResponse>(`/api/search?q=${encodeURIComponent(q)}&mode=fts`);
  checks.ftsFinds = fts.items.some((i) => i.id === landingId);
  let screenshot: string | null = null;
  const tab = await b.openTab(`${SERVER}/?q=${encodeURIComponent(q)}`, 2500);
  try {
    checks.uiMark = await b.content<boolean>(
      `const li = [...document.querySelectorAll('li.item')].find((x) => x.querySelector('a.title')?.getAttribute('href') === arguments[0]);
       return Boolean(li && [...li.querySelectorAll('.mark')].some((m) => m.textContent === 'по смыслу'));`,
      [`/r/${landingId}`],
    );
    checks.uiNotice = await textOf(b, '.mode-notice');
    screenshot = await b.screenshotPage(path.join(SCREENS, 'list-meaning.png'));
  } finally {
    await b.closeTab(tab);
  }
  const ok = checks.mode === 'hybrid' && checks.rank !== null && checks.match === 'meaning' && checks.ftsFinds === false && checks.uiMark === true;
  log(`по смыслу: ${JSON.stringify(checks)}`);
  return { ok, checks, screenshot };
}

/** Набрать заметку в интерфейсе; `priv` — сначала «Приватная», затем текст. */
export async function typeNote(b: Browser, text: string, priv: boolean): Promise<string | null> {
  const handle = await b.openTab(`${SERVER}/n/new`, 800);
  try {
    if (priv) await b.clickElement('label.private input');
    await b.typeInto('textarea.note-text', text);
    await waitText(b, '.autosave', 'Сохранено');
    return /\/r\/([A-Za-z0-9_-]+)$/.exec(await b.currentUrl())?.[1] ?? null;
  } finally {
    await b.closeTab(handle);
  }
}

/** 3. Приватность: канарейки приватной заметки нет ни в одном теле запроса к поддельному AI, текст обычной — есть. */
export async function privacyCheck(b: Browser, fake: FakeAi): Promise<ScenarioResult> {
  const checks: Checks = {};
  const canary = `CANARY-${Date.now().toString(36)}-приватно`;
  const privId = await typeNote(b, `Приватная заметка\nСекретная строка ${canary}. ${'Длинный приватный текст. '.repeat(12)}`, true);
  const marker = `обычная-${Date.now().toString(36)}`;
  const openId = await typeNote(b, `Обычная заметка ${marker}\n${'Это обычная заметка для проверки AI-обработки. '.repeat(6)}`, false);
  checks.privCreated = privId !== null;
  checks.openCreated = openId !== null;
  if (privId) checks.privPrivate = (await api<FullRecord>(`/api/records/${privId}`)).private;
  if (openId) checks.openDone = await waitProcessing(openId, 'done', 60_000);
  // Дать приватной время (задержка заметки прошла) — запроса быть не должно.
  await sleep(2500);
  const bodies = fake.requests.map((r) => JSON.stringify(r));
  checks.requests = bodies.length;
  checks.canaryInBodies = bodies.some((x) => x.includes(canary));
  checks.openInBodies = bodies.some((x) => x.includes(marker));
  if (privId) {
    const rec = await api<FullRecord>(`/api/records/${privId}`);
    checks.privProcessing = rec.processing;
    const tab = await b.openTab(`${SERVER}/r/${privId}`, 1200);
    try {
      // Вторая подсказка убрана: у приватной заметки нет ни пересказа, ни «AI не обрабатывает».
      checks.privHint = await textOf(b, '.private-hint');
      checks.privNoAi = !(await b.content<boolean>(`return Boolean(document.querySelector('.note-ai'));`));
      checks.privToggle = await b.content<boolean>(`return document.querySelector('label.private input')?.checked === true;`);
    } finally {
      await b.closeTab(tab);
    }
  }
  const ok =
    checks.privPrivate === true &&
    checks.openDone === true &&
    checks.canaryInBodies === false &&
    checks.openInBodies === true &&
    checks.privHint === 'Приватная: текст не уходит AI-провайдеру.' &&
    checks.privNoAi === true &&
    checks.privToggle === true;
  log(`приватность: ${JSON.stringify(checks)}`);
  return { ok, checks };
}

/** 4. Ошибка и повтор: «мусор» → ошибка с причиной в настройках → «нормально» → «Повторить» → done. */
export async function retryCheck(b: Browser, fake: FakeAi): Promise<ScenarioResult> {
  const checks: Checks = {};
  fake.setMode('garbage');
  let screenshot: string | null = null;
  try {
    const page = await captureByButton(b, 'fixture-meta-only-garbage', b.fx.url('meta-only.html?variant=garbage'));
    const id = page.recordId;
    checks.saved = page.ok;
    if (!id) return { ok: false, checks };
    checks.error = await waitProcessing(id, 'error', 60_000);
    const rec = await api<FullRecord>(`/api/records/${id}`);
    checks.reason = rec.processingError;
    fake.setMode('normal');
    const tab = await b.openTab(`${SERVER}/settings`, 1500);
    try {
      checks.settingsReason = await b.content<string>(
        `const li = document.querySelector('li.error-item[data-record="' + arguments[0] + '"]'); return li ? li.querySelector('.error-reason')?.textContent ?? '' : '';`,
        [id],
      );
      checks.settingsAi = await textOf(b, '.ai-state');
      checks.settingsEmbed = await textOf(b, '.embed-state');
      const processing = await api<ProcessingResponse>('/api/processing');
      checks.settingsEmbedExpected = embedStateText(processing.embeddings);
      checks.settingsEmbedOk =
        checks.settingsEmbed === checks.settingsEmbedExpected &&
        checks.settingsEmbed.startsWith('модель') &&
        (processing.embeddings.model.trim() === '' || checks.settingsEmbed.includes(`(${processing.embeddings.model})`));
      screenshot = await b.screenshotPage(path.join(SCREENS, 'settings-error.png'));
      await b.clickElement(`li.error-item[data-record="${id}"] button.retry`);
      checks.done = await waitProcessing(id, 'done', 60_000);
      // Список ошибок в настройках обновился (раз в 5 с или сразу после «Повторить»).
      checks.settingsCleared =
        (await until(async () => ((await b.content<boolean>(`return !document.querySelector('li.error-item[data-record="' + arguments[0] + '"]');`, [id])) ? true : null), 12_000, 500)) === true;
    } finally {
      await b.closeTab(tab);
    }
  } finally {
    fake.setMode('normal');
  }
  const ok = checks.error === true && /не по схеме/.test(String(checks.reason)) && /не по схеме/.test(String(checks.settingsReason)) && checks.settingsEmbedOk === true && checks.done === true && checks.settingsCleared === true;
  log(`ошибка и повтор: ${JSON.stringify(checks)}`);
  return { ok, checks, screenshot };
}
