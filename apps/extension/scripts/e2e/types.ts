import path from 'node:path';
import type { FeedResponse, FullRecord, RulesResponse } from '@workdesk/shared';
import type { FakeAi } from '../lib/fake-ai';
import { Browser, SCREENS, SERVER, api, captureByButton, log, until, type Checks } from './context';
import { textOf } from './notes';

/**
 * Сценарии этапа 6: ручная смена типа, предложение правила и применение к сохранённым, отказ,
 * редактор правил, фильтр по типу. В конце правило и отказ для fixtures.test убираются.
 */

export type TypesResult = { ok: boolean; checks: Checks; screenshots: string[]; manualId: string | null };

/** Итог сценария — все булевы проверки; числа проверяются отдельными условиями. */
export function allBooleans(checks: Checks): boolean {
  return Object.values(checks).every((value) => typeof value !== 'boolean' || value);
}

type Msg = { role: string; content: string };
const messagesOf = (request: unknown, role: 'system' | 'user'): string => {
  const raw = request as { body?: { messages?: Msg[] }; messages?: Msg[] };
  const messages = raw.body?.messages ?? raw.messages;
  return messages?.find((m) => m.role === role)?.content ?? '';
};

async function waitProcessing(id: string, want: FullRecord['processing'], timeoutMs = 60_000): Promise<boolean> {
  return (
    (await until(async () => {
      const rec = await api<FullRecord>(`/api/records/${id}`).catch(() => null);
      return rec?.processing === want ? true : null;
    }, timeoutMs, 300)) === true
  );
}

async function chooseSelect(b: Browser, selector: string, value: string): Promise<void> {
  await b.content(
    `const el = document.querySelector(arguments[0]);
     if (!el) throw new Error('нет списка ' + arguments[0]);
     el.value = arguments[1];
     el.dispatchEvent(new Event('change', { bubbles: true }));`,
    [selector, value],
  );
}

async function clickText(b: Browser, text: string, scope = 'document'): Promise<void> {
  await b.content(
    `const root = ${scope};
     const el = [...root.querySelectorAll('button')].find((x) => (x.textContent || '').trim() === arguments[0]);
     if (!el) throw new Error('нет кнопки «' + arguments[0] + '»');
     el.click();`,
    [text],
  );
}

async function waitTextPart(b: Browser, selector: string, part: string, timeoutMs = 10_000): Promise<boolean> {
  return (
    (await until(async () => {
      const text = await textOf(b, selector).catch(() => '');
      return text.includes(part) ? true : null;
    }, timeoutMs, 100)) === true
  );
}

async function waitElement(b: Browser, selector: string, present = true, timeoutMs = 10_000): Promise<boolean> {
  return (
    (await until(async () => {
      const found = await b.content<boolean>(`return Boolean(document.querySelector(arguments[0]));`, [selector]);
      return found === present ? true : null;
    }, timeoutMs, 100)) === true
  );
}

async function fixtureTypes(): Promise<Record<string, string | null>> {
  const feed = await api<FeedResponse>('/api/records?limit=100');
  const out: Record<string, string | null> = {};
  for (const item of feed.items) if (item.host === 'fixtures.test') out[item.id] = item.type;
  return out;
}

/** Сохранить фикстуру через кнопку плагина и дождаться AI-обработки. */
async function saveReady(b: Browser, id: string, url: string): Promise<string | null> {
  const page = await captureByButton(b, id, url);
  if (!page.recordId) return null;
  if (!(await waitProcessing(page.recordId, 'done'))) return null;
  return page.recordId;
}

export async function typesCheck(b: Browser, fake: FakeAi): Promise<TypesResult> {
  const checks: Checks = {};
  const screenshots: string[] = [];

  // Три закладки заранее: ручная, вторая для применения правила, третья для отказа.
  const manualId = await saveReady(b, 'fixture-type-manual', b.fx.url('article.html?variant=type-manual'));
  const otherId = await saveReady(b, 'fixture-type-other', b.fx.url('short.html?variant=type-other'));
  const moveId = await saveReady(b, 'fixture-type-move', b.fx.url('landing.html?variant=type-move'));
  checks.saved = Boolean(manualId && otherId && moveId);
  if (!manualId || !otherId || !moveId) return { ok: false, checks, screenshots, manualId };

  // 1–2. Ручная смена типа и предложение правила в одной открытой карточке.
  let affected = 0;
  const card = await b.openTab(`${SERVER}/r/${manualId}`, 1200);
  try {
    checks['1.initialType'] = (await b.content<string>(`return document.querySelector('select.type-select')?.value || '';`)) === 'article';
    checks['1.initialSource'] = (await textOf(b, '.type-source')) === 'определил AI';
    const requestsBefore = fake.requests.length;
    await chooseSelect(b, 'select.type-select', 'service');
    checks['1.selectService'] =
      (await until(async () => ((await b.content<string>(`return document.querySelector('select.type-select')?.value || '';`)) === 'service' ? true : null), 10_000, 100)) === true;
    checks['1.sourceManual'] = await waitTextPart(b, '.type-source', 'выбран вручную');
    const changed = await api<FullRecord>(`/api/records/${manualId}`);
    checks['1.apiManual'] = changed.type === 'service' && changed.typeSource === 'manual';
    checks['1.done'] = await waitProcessing(manualId, 'done');
    checks['1.fieldsService'] = await waitTextPart(b, '.ai-fields dt', 'Что делает', 15_000);
    const fresh = fake.requests.slice(requestsBefore);
    const known = fresh.filter((r) => messagesOf(r, 'system').includes('Тип записи уже известен: service (сервис)'));
    checks['1.fakeAiKnownService'] = known.length > 0;
    checks['1.fakeAiNoTypeQuestion'] = known.every((r) => !messagesOf(r, 'system').includes('"type" — одно из'));
    checks['1.suggestionText'] = await waitTextPart(b, '.rule-suggestion-text', 'Сделать fixtures.test → сервис правилом?');
    screenshots.push(await b.screenshotPage(path.join(SCREENS, 'card-type.png')));

    // 2. «Сделать правилом» → «Применить к остальным N записям» → N > 0.
    checks['2.suggestion'] = checks['1.suggestionText'];
    await clickText(b, 'Сделать правилом');
    checks['2.applyPrompt'] = await waitTextPart(b, '.rule-suggestion-text', 'Применить к остальным');
    const prompt = await textOf(b, '.rule-suggestion-text');
    affected = Number.parseInt(/Применить к остальным (\d+)/.exec(prompt)?.[1] ?? '0', 10);
    checks['2.affected'] = affected;
    checks['2.affectedPositive'] = affected > 0;
    const rules = await api<RulesResponse>('/api/rules');
    checks['2.ruleSaved'] = rules.rules.some((r) => r.domain === 'fixtures.test' && r.type === 'service');
    const beforeApply = fake.requests.length;
    await clickText(b, 'Применить');
    checks['2.appliedDone'] = await waitTextPart(b, '.rule-suggestion-text', 'Готово: тип изменён у');
    const other = await api<FullRecord>(`/api/records/${otherId}`);
    checks['2.otherRule'] = other.type === 'service' && other.typeSource === 'rule';
    checks['2.otherDone'] = await waitProcessing(otherId, 'done');
    checks['2.manualStillManual'] = (await api<FullRecord>(`/api/records/${manualId}`)).typeSource === 'manual';
    const afterApply = fake.requests.slice(beforeApply);
    const otherKnown = afterApply.find((r) => messagesOf(r, 'user').includes('накипь') && messagesOf(r, 'system').includes('Тип записи уже известен: service (сервис)'));
    checks['2.otherAiRequest'] = otherKnown !== undefined;
  } finally {
    await b.closeTab(card);
  }

  // 3. Отказ: перенос «сервис» → «обсуждение», «Не предлагать» и отмена в настройках.
  const card3 = await b.openTab(`${SERVER}/r/${moveId}`, 1200);
  try {
    await chooseSelect(b, 'select.type-select', 'discussion');
    checks['3.moveSuggestion'] = await waitTextPart(b, '.rule-suggestion-text', 'Перенести fixtures.test из «сервис» в «обсуждение»?');
    await clickText(b, 'Не предлагать для fixtures.test');
    checks['3.dismissedText'] = await waitTextPart(b, '.rule-suggestion-text', 'Больше не предложу для fixtures.test');
  } finally {
    await b.closeTab(card3);
  }
  checks['3.apiDismissed'] = (await api<RulesResponse>('/api/rules')).dismissed.some((d) => d.domain === 'fixtures.test');
  // Вкладка настроек: сначала отмена отказа (сценарий 3), затем редактор правил (сценарий 4).
  const settings = await b.openTab(`${SERVER}/settings`, 1200);
  try {
    checks['3.settingsDismissed'] = await waitElement(b, '.dismissed-item[data-domain="fixtures.test"]');
    await b.clickElement('.dismissed-item[data-domain="fixtures.test"] button.undismiss');
    checks['3.undismissed'] = await waitElement(b, '.dismissed-item[data-domain="fixtures.test"]', false);

    // 4. Редактор правил: одна таблица, тип строки — в выпадающем списке.
    const ruleType = (domain: string): Promise<string> =>
      b.content<string>(`const row = document.querySelector('.rule-item[data-domain="' + arguments[0] + '"]');
       return row ? row.querySelector('.rule-select')?.value ?? '' : '';`, [domain]);
    await b.typeInto('.rule-domain-input', 'https://www.Example.org/some/path?x=1');
    await chooseSelect(b, '.rule-add-type', 'tool');
    await clickText(b, 'Добавить');
    checks['4.toolRow'] = (await until(async () => ((await ruleType('example.org')) === 'tool' ? true : null), 10_000, 100)) === true;

    await b.typeInto('.rule-domain-input', 'example.org');
    await chooseSelect(b, '.rule-add-type', 'service');
    await clickText(b, 'Добавить');
    checks['4.conflict'] = await waitTextPart(b, '.rule-conflict', '«example.org» уже в «инструмент». Перенести в «сервис»?');
    await clickText(b, 'Перенести', 'document.querySelector(".rule-conflict")');
    checks['4.serviceRow'] = (await until(async () => ((await ruleType('example.org')) === 'service' ? true : null), 10_000, 100)) === true;
    checks['4.singleRow'] = (await b.content<number>(`return document.querySelectorAll('.rule-item[data-domain="example.org"]').length;`)) === 1;

    await b.typeInto('.rule-domain-input', 'not a domain');
    await chooseSelect(b, '.rule-add-type', 'article');
    await clickText(b, 'Добавить');
    checks['4.badDomain'] = await waitTextPart(b, '.rule-notice', 'Неверный домен: нужен адрес вида example.com');
    screenshots.push(await b.screenshotPage(path.join(SCREENS, 'settings-rules.png')));

    await b.clickElement('.rule-item[data-domain="example.org"] button.rule-delete');
    checks['4.deleteConfirm'] = await b.acceptAlert();
    checks['4.deletedExample'] = await waitElement(b, '.rule-item[data-domain="example.org"]', false);

    // Удаление fixtures.test не меняет типы сохранённых закладок.
    const before = await fixtureTypes();
    await b.clickElement('.rule-item[data-domain="fixtures.test"] button.rule-delete');
    checks['4.deleteFixtureConfirm'] = await b.acceptAlert();
    checks['4.fixtureRuleGone'] = await waitElement(b, '.rule-item[data-domain="fixtures.test"]', false);
    const after = await fixtureTypes();
    checks['4.typesUnchanged'] = JSON.stringify(before) === JSON.stringify(after);
    checks['4.fixtureRuleApiGone'] = (await api<RulesResponse>('/api/rules')).rules.every((r) => r.domain !== 'fixtures.test');
  } finally {
    await b.closeTab(settings);
  }

  const ok = allBooleans(checks) && typeof checks['2.affected'] === 'number' && checks['2.affected'] > 0;
  log(`типы и правила: ${JSON.stringify({ ...checks, affected })}`);
  return { ok, checks, screenshots, manualId };
}

/** 5. Фильтр «Сервисы» на главной: закладка из сценария 1 есть, в «Статьях» её нет; адрес ?f=service. */
export async function filterCheck(b: Browser, id: string): Promise<{ ok: boolean; checks: Checks; screenshot: string | null }> {
  const checks: Checks = {};
  let screenshot: string | null = null;
  const tab = await b.openTab(`${SERVER}/`, 1200);
  try {
    await b.clickElement('button.filter[data-filter="service"]');
    checks.serviceUrl = (await b.currentUrl()).endsWith('/?f=service');
    checks.serviceHas = await waitElement(b, `li.item a.title[href="/r/${id}"]`);
    checks.active = (await textOf(b, '.filter.active')) === 'Сервисы';
    screenshot = await b.screenshotPage(path.join(SCREENS, 'filter-service.png'));
    await b.clickElement('button.filter[data-filter="article"]');
    checks.articleUrl = (await b.currentUrl()).endsWith('/?f=article');
    checks.articleMiss = await until(async () => {
      const found = await b.content<boolean>(`return Boolean(document.querySelector('li.item a.title[href="/r/${id}"]'));`);
      return found ? null : true;
    }, 5000, 100);
    checks.articleMiss = checks.articleMiss === true;
  } finally {
    await b.closeTab(tab);
  }
  const ok = allBooleans(checks);
  log(`фильтр: ${JSON.stringify(checks)}`);
  return { ok, checks, screenshot };
}

/** Заголовок «Похожие записи» и ссылки для проверки. */
export async function similarUiIds(b: Browser): Promise<string[]> {
  return b.content<string[]>(`return [...document.querySelectorAll('.similar-item a.title')].map((a) => (a.getAttribute('href') || '').replace('/r/', ''));`);
}
