import path from 'node:path';
import { EXTENSION_DIR, sleep } from '../lib/procs';
import { Browser, EXT_ID, findRecord, log, until, type Checks } from './context';
import { setupOptions } from './gestures';

/** Офлайн-очередь: сервер остановлен → сохранение ждёт на этом Mac и доходит, когда сервер запустится. */

export type ServerControl = { stop(): Promise<void>; start(env?: Record<string, string>): Promise<void>; token: string };

type QueueStatus = { count: number; bytes: number; lastError: string | null };

const QUEUED_TEXT = 'Сохранено на этом Mac';

async function queueStatus(b: Browser): Promise<QueueStatus | null> {
  return b.sendToBackground<QueueStatus>({ type: 'queue-status' }).catch(() => null);
}

/** Нажать на фикстуре при остановленном сервере: итог «в очереди». */
async function pressQueued(b: Browser, url: string, why: string | null): Promise<Checks> {
  const handle = await b.openTab(url, 500);
  try {
    const t0 = Date.now();
    await b.clickButton();
    const badge = await b.waitBadge(t0, 20_000);
    const popup = await b.waitPopup(5000);
    const afterPress = await queueStatus(b);
    if (why) {
      await b.popupTypeWhy(why);
      await sleep(900);
    }
    const afterWhy = await queueStatus(b);
    await b.closePopup();
    // Другая вкладка: значок без своей вкладки показывает число в очереди.
    const blank = await b.openTab('about:blank', 300);
    const global = await b.buttonState();
    await b.closeTab(blank);
    return {
      popupStatus: popup.status,
      popupQueued: popup.status === QUEUED_TEXT,
      badge: `${badge.badge} ${badge.title}`,
      queuedAfterPress: afterPress?.count ?? null,
      queuedAfterWhy: afterWhy?.count ?? null,
      globalBadge: global.badge,
      pressMs: badge.ms,
    };
  } finally {
    await b.closePopup().catch(() => undefined);
    await b.closeTab(handle);
  }
}

export async function queueCheck(b: Browser, server: ServerControl): Promise<{ ok: boolean; checks: Checks }> {
  const checks: Checks = {};
  // 1–2. Сервер остановлен → в очереди; сервер поднят → alarm доставляет запись и «зачем».
  const url1 = b.fx.url('short.html?variant=queue1');
  await server.stop();
  Object.assign(checks, Object.fromEntries(Object.entries(await pressQueued(b, url1, 'Зачем из очереди')).map(([k, v]) => [`1.${k}`, v])));
  const t1 = Date.now();
  await server.start();
  const rec1 = await until(async () => {
    const x = await findRecord(url1);
    return x?.why ? x : null;
  }, 130_000, 1000);
  checks['2.deliveredMs'] = rec1 ? Date.now() - t1 : null;
  checks['2.why'] = rec1?.why ?? null;
  const empty = await until(async () => ((await queueStatus(b))?.count === 0 ? true : null), 10_000);
  checks['2.queueEmpty'] = empty === true;

  // 3. Сервер остановлен, нажать, снести плагин (данные сохраняются по prefs), поднять сервер, поставить снова.
  const url2 = b.fx.url('short.html?variant=queue2');
  await server.stop();
  Object.assign(checks, Object.fromEntries(Object.entries(await pressQueued(b, url2, null)).map(([k, v]) => [`3.${k}`, v])));
  await b.closeObserver();
  await b.m.send('Addon:Uninstall', { id: EXT_ID });
  await sleep(1000);
  await server.start();
  const t3 = Date.now();
  await b.m.installTemporaryAddon(path.join(EXTENSION_DIR, 'dist'));
  await sleep(1500);
  await b.pinButton();
  const rec2 = await until(() => findRecord(url2), 15_000, 500);
  checks['3.deliveredAfterInstallMs'] = rec2 ? Date.now() - t3 : null;
  const after = await queueStatus(b);
  checks['3.queueAfterInstall'] = after?.count ?? null;
  // Если хранилище не пережило переустановку — настройки пропали: восстановить их для остальных сценариев.
  const settingsKept = await b.inExtension<boolean>(`const s = await api.storage.local.get('token'); return Boolean(s.token);`);
  checks['3.settingsKept'] = settingsKept;
  if (!settingsKept) checks['3.options'] = await setupOptions(b, server.token);
  const ok =
    checks['1.popupQueued'] === true &&
    checks['1.queuedAfterPress'] === 1 &&
    String(checks['1.badge']).startsWith('⇡') &&
    checks['2.why'] === 'Зачем из очереди' &&
    checks['2.queueEmpty'] === true &&
    checks['3.popupQueued'] === true &&
    rec2 !== null;
  log(`очередь: ${JSON.stringify(checks)}`);
  return { ok, checks };
}
