import { sleep } from '../lib/procs';
import { Browser, EXT_ID, OPTIONS_URL, SERVER, describeCapture, log, type PageResult } from './context';

/** Настройки, отрицательная проверка прав без жеста и три жеста: кнопка и клавиша — с окошком, меню — без. */

export async function setupOptions(b: Browser, token: string): Promise<string> {
  const handle = await b.openTab(OPTIONS_URL, 500);
  try {
    await b.content(
      `document.getElementById('server').value = arguments[0];
       document.getElementById('token').value = arguments[1];
       document.getElementById('check').click();`,
      [SERVER, token],
    );
    let status = '';
    for (let i = 0; i < 50; i++) {
      await sleep(200);
      status = await b.content<string>(`return document.getElementById('status').textContent;`);
      if (status && status !== 'Проверяю…' && status !== 'Checking…') break;
    }
    const grantHidden = await b.content<boolean>(`return document.getElementById('grant').hidden;`);
    return `${status}${grantHidden ? '' : ' (видна кнопка «Выдать доступ»)'}`;
  } finally {
    await b.closeTab(handle);
  }
}

/** Без жеста у плагина нет доступа к origin фикстуры. */
export async function negativeCheck(b: Browser): Promise<Record<string, unknown>> {
  const url = b.fx.url('short.html?variant=negative');
  const handle = await b.openTab(url, 300);
  try {
    const policy = await b.chrome<Record<string, unknown>>(
      `const p = WebExtensionPolicy.getByID(arguments[0]);
       return {
         canAccessFixture: p.canAccessURI(Services.io.newURI(arguments[1])),
         canAccessServer: p.canAccessURI(Services.io.newURI(arguments[2])),
         allowedOrigins: [...new Set(p.allowedOrigins.patterns.map((x) => x.pattern))],
         permissions: [...p.permissions].sort(),
       };`,
      [EXT_ID, url, `${SERVER}/`],
    );
    let injectWithoutGesture: string;
    try {
      // Со страницы плагина (окно-наблюдатель) — внедрение во вкладку фикстуры без жеста.
      injectWithoutGesture = await b.inExtension<string>(
        `const own = await api.windows.getCurrent();
         const tabs = await api.tabs.query({ active: true });
         const target = tabs.find((t) => t.windowId !== own.id);
         if (!target) return 'вкладка фикстуры не найдена';
         const hidden = 'url/title скрыты: ' + (target.url === undefined && target.title === undefined);
         try {
           await api.scripting.executeScript({ target: { tabId: target.id }, func: () => document.title });
           return 'ДОСТУП ЕСТЬ; ' + hidden;
         } catch (e) { return 'отказ: ' + String((e && e.message) || e) + '; ' + hidden; }`,
      );
    } catch (err) {
      injectWithoutGesture = `не проверено: ${(err as Error).message.slice(0, 200)}`;
    }
    return { ...policy, injectWithoutGesture };
  } finally {
    await b.closeTab(handle);
  }
}

export async function gestureChecks(b: Browser): Promise<PageResult[]> {
  const results: PageResult[] = [];
  const gestures: { via: string; file: string; popup: boolean; run: () => Promise<unknown> }[] = [
    { via: 'кнопка → окошко', file: 'article.html', popup: true, run: () => b.clickButton() },
    { via: 'клавиша Control+Shift+S → окошко', file: 'meta-only.html', popup: true, run: () => b.pressShortcut() },
    { via: 'меню «Сохранить страницу в Workdesk» (без окошка)', file: 'landing.html', popup: false, run: () => b.contextMenuSave() },
  ];
  for (const g of gestures) {
    const url = b.fx.url(g.file);
    const handle = await b.openTab(url, 500);
    try {
      const t0 = Date.now();
      let error: string | null = null;
      try {
        await g.run();
      } catch (err) {
        error = (err as Error).message;
      }
      const panelOpen = error ? false : await b.waitPanelOpen();
      const badge = error ? { badge: '(нет)', title: error, ms: 0 } : await b.waitBadge(t0, 20_000);
      const popup = g.popup ? await b.waitPopup(5000) : await b.popupState();
      const r = await describeCapture(`fixture-${g.file.replace('.html', '')}`, url, g.via, badge);
      if (error) r.error = error;
      r.popup = popup.open ? popup.status : null;
      r.checks = {
        popupOpened: panelOpen,
        popupStatus: popup.open ? popup.status : null,
        popupAsExpected: g.popup ? panelOpen && popup.status === 'Сохранено' : !panelOpen && !popup.open,
        thumbnail: (r.thumbBytes ?? 0) > 0,
        card: (r.cardFields?.length ?? 0) > 0,
        text: (r.textLength ?? 0) > 0,
      };
      r.ok = r.ok && r.checks.popupAsExpected === true;
      log(`жест ${g.via}: ${r.ok ? 'ok' : `НЕТ ${r.error ?? ''}`}, ${r.ms} мс, ${JSON.stringify(r.checks)}`);
      results.push(r);
    } finally {
      await b.closePopup().catch(() => undefined);
      await b.closeTab(handle);
    }
  }
  return results;
}
