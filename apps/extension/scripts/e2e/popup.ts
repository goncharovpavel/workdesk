import type { FullRecord } from '@workdesk/shared';
import { sleep } from '../lib/procs';
import { ACTION_BUTTON, Browser, describeCapture, findRecord, log, recordCount, searchIds, thumbInfo, until, type PageResult } from './context';

/** Окошко: поля «зачем» и «прочитать позже», «Уже в памяти»; переключение вкладки, навигация и повтор — через окошко. */

const WHY_WORD = 'капибарофон';

export async function popupFields(b: Browser): Promise<PageResult & { screenshot?: string | null }> {
  const url = b.fx.url('short.html?variant=popup');
  const handle = await b.openTab(url, 500);
  const r: PageResult & { screenshot?: string | null } = { id: 'popup-fields', url, via: 'кнопка → окошко: «зачем» и галочка', ok: false };
  try {
    const t0 = Date.now();
    await b.clickButton();
    const first = await b.waitPopup(20_000);
    r.ms = Date.now() - t0;
    await b.popupTypeWhy(`Для доклада про ${WHY_WORD} и кеш`);
    await b.popupSetReadLater(true);
    // «Зачем» уходит через ~400 мс после ввода.
    const rec = await until(async () => {
      const x = await findRecord(url);
      return x && x.why && x.readLater ? x : null;
    }, 10_000);
    const found = rec ? (await searchIds(WHY_WORD)).includes(rec.id) : false;
    await b.closePopup();

    // Повторное нажатие: «Уже в памяти», поля заполнены текущими значениями.
    await sleep(300);
    await b.clickButton();
    const again = await b.waitPopup(20_000);
    // Снимок панели в headless не содержит содержимого окошка (отдельный процесс): состояние — текстом.
    r.screenshot = null;
    r.recordId = rec?.id;
    r.popup = again.status;
    r.checks = {
      firstStatus: first.status,
      why: rec?.why ?? null,
      readLater: rec?.readLater ?? null,
      searchByWhyWord: found,
      againStatus: again.status,
      againWhy: again.why,
      againReadLater: again.readLater,
      againSince: again.since,
      updateVisible: again.updateVisible,
    };
    r.ok = first.status === 'Сохранено' && Boolean(rec) && found && again.status === 'Уже в памяти' && again.why === rec?.why && again.readLater && again.updateVisible;
    log(`окошко: ${JSON.stringify(r.checks)}`);
    return r;
  } finally {
    await b.closePopup().catch(() => undefined);
    await b.closeTab(handle);
  }
}

/** Переключение вкладки сразу после нажатия: миниатюра — исходной страницы или отброшена, текст — исходной вкладки. */
export async function decoyCheck(b: Browser): Promise<PageResult> {
  const decoy = await b.openTab(b.fx.url('decoy.html'), 300);
  const url = b.fx.url('article.html?variant=decoy');
  const handle = await b.openTab(url, 1000);
  try {
    await b.closePopup();
    const t0 = Date.now();
    // Переключаемся, как только фон начал захват исходной вкладки (значок «…»); окошко при этом закрывается.
    const switched = await b.chrome<{ url: string; waitedMs: number; sawSaving: boolean }>(
      `return (async () => {
       ${ACTION_BUTTON}
       const decoyTab = gBrowser.tabs.find((t) => t.linkedBrowser.currentURI.spec.includes('decoy.html'));
       const start = Date.now();
       btn.click();
       let sawSaving = false;
       while (Date.now() - start < 3000) {
         const badge = btn.getAttribute('badge') || '';
         if (badge) { sawSaving = badge === '…'; break; }
         await new Promise((r) => setTimeout(r, 1));
       }
       gBrowser.selectedTab = decoyTab;
       return { url: gBrowser.selectedBrowser.currentURI.spec, waitedMs: Date.now() - start, sawSaving };
       })();`,
    );
    let rec: FullRecord | null = null;
    for (let i = 0; i < 100 && !rec; i++) {
      await sleep(100);
      rec = await findRecord(url);
    }
    const ms = Date.now() - t0;
    await b.m.send('WebDriver:SwitchToWindow', { handle, focus: true });
    const badge = await b.waitBadge(Date.now(), 5000);
    const r = await describeCapture('decoy-switch', url, 'кнопка (окошко) + сразу вкладка-приманка', { ...badge, ms });
    const thumb = rec ? await thumbInfo(rec) : null;
    const magenta = thumb ? thumb.mean[0] > 200 && thumb.mean[1] < 60 && thumb.mean[2] > 200 : false;
    r.checks = {
      activeAfterClick: switched.url,
      switchedAfterMs: switched.waitedMs,
      switchedOnSaving: switched.sawSaving,
      thumbMean: thumb ? thumb.mean.join(',') : null,
      thumbIsDecoy: magenta,
      thumbOk: thumb === null || !magenta,
      textFromOriginal: (rec?.text ?? '').includes('Cache-Control'),
    };
    const raced = switched.sawSaving && switched.url.includes('decoy.html');
    r.checks.verdict = !raced ? 'не удалось проверить' : r.checks.thumbOk && r.checks.textFromOriginal && r.ok ? 'ok' : 'НЕТ';
    r.ok = r.checks.verdict === 'ok';
    if (!raced) r.error = 'не удалось проверить: переключение не попало в захват';
    log(`приманка: ${JSON.stringify(r.checks)}`);
    return r;
  } finally {
    await b.closeTab(handle);
    await b.closeTab(decoy);
  }
}

/** Навигация сразу после нажатия: целый захват одной из страниц или «страница сменилась». */
export async function navigationCheck(b: Browser): Promise<PageResult> {
  const first = b.fx.url('landing.html?variant=nav');
  const second = b.fx.url('meta-only.html?variant=nav');
  const handle = await b.openTab(first, 500);
  try {
    await b.closePopup();
    const t0 = Date.now();
    // Переход — как только фон начал захват (значок «…»): переход в том же тике, что и нажатие, закрывает окошко
    // раньше, чем оно попросит фон сохранить, и тогда не сохраняется ничего.
    const nav = await b.chrome<{ sawSaving: boolean; waitedMs: number }>(
      `return (async () => {
       ${ACTION_BUTTON}
       const start = Date.now();
       btn.click();
       let sawSaving = false;
       while (Date.now() - start < 3000) {
         if ((btn.getAttribute('badge') || '') === '…') { sawSaving = true; break; }
         await new Promise((r) => setTimeout(r, 1));
       }
       gBrowser.selectedBrowser.fixupAndLoadURIString(arguments[0], { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
       return { sawSaving, waitedMs: Date.now() - start };
       })();`,
      [second],
    );
    const badge = await b.waitBadge(t0, 20_000);
    const recFirst = await findRecord(first);
    const recSecond = await findRecord(second);
    const r: PageResult = { id: 'navigation', url: first, via: 'кнопка (окошко) + сразу переход', ok: false, badge: badge.badge, title: badge.title, ms: badge.ms };
    const firstOk = recFirst ? recFirst.text.includes('Lumenframe') && !recFirst.text.includes('Open Graph') : null;
    const secondOk = recSecond ? recSecond.text.includes('Open Graph') && !recSecond.text.includes('Lumenframe') : null;
    const changedError = badge.badge === '!' && badge.title.includes('страница сменилась');
    r.ok = (firstOk === true && !recSecond) || (secondOk === true && !recFirst) || (changedError && !recFirst && !recSecond);
    r.checks = {
      outcome: changedError ? 'ошибка «страница сменилась»' : recFirst ? 'сохранена исходная' : recSecond ? 'сохранена новая' : `значок ${badge.badge}: ${badge.title}`,
      recordFirst: recFirst?.id ?? null,
      recordSecond: recSecond?.id ?? null,
      textMatchesUrl: firstOk ?? secondOk ?? null,
      navigatedOnSaving: nav.sawSaving,
      navigatedAfterMs: nav.waitedMs,
    };
    log(`навигация: ${JSON.stringify(r.checks)}`);
    return r;
  } finally {
    await b.closePopup().catch(() => undefined);
    await b.closeTab(handle);
  }
}

/** Повторное нажатие на сохранённой странице: окошко «Уже в памяти», значок `=`, новой записи нет. */
export async function repeatCheck(b: Browser): Promise<PageResult> {
  const url = b.fx.url('article.html');
  const before = await recordCount();
  const handle = await b.openTab(url, 500);
  try {
    const t0 = Date.now();
    await b.clickButton();
    const badge = await b.waitBadge(t0, 20_000);
    const popup = await b.waitPopup(5000);
    const r = await describeCapture('repeat', url, 'кнопка (повтор)', badge);
    const after = await recordCount();
    r.popup = popup.status;
    r.ok = badge.badge === '=' && after === before && popup.status === 'Уже в памяти';
    r.checks = { badge: badge.badge, popup: popup.status, since: popup.since, recordsBefore: before, recordsAfter: after };
    log(`повтор: ${JSON.stringify(r.checks)}`);
    return r;
  } finally {
    await b.closePopup().catch(() => undefined);
    await b.closeTab(handle);
  }
}
