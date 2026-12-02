import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { CARD_FIELDS, urlKey, type FeedResponse, type FullRecord } from '@workdesk/shared';
import type { Fixtures } from '../lib/fixtures';
import type { Marionette } from '../lib/marionette';
import { REPO_ROOT, sleep } from '../lib/procs';

/** Общее для сценариев сквозного прогона: параметры, API сервера, управление своим Firefox через Marionette. */

const argv = process.argv.slice(2);
const arg = (name: string, def: string): string => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1]! : def;
};
export const PORT = Number(arg('port', '4801'));
export const TMP = path.resolve(arg('tmp', '/tmp/workdesk-stage3a'));
export const PAGES = arg('pages', 'fixtures') as 'fixtures' | 'no-reddit' | 'all';
export const EXT_ID = 'workdesk@local.workdesk';
// WORKDESK_EXT_UUID — для съёмки лендинга (apps/landing/demo/shoot.ts): у подписанного плагина в профиле свой UUID.
export const EXT_UUID = process.env.WORKDESK_EXT_UUID ?? '6a1b6d3c-5e2f-4d1a-9b7c-2d0e8f4a1c35';
export const WIDGET = 'workdesk_local_workdesk-browser-action';
export const SERVER = `http://127.0.0.1:${PORT}`;
export const OPTIONS_URL = `moz-extension://${EXT_UUID}/options.html`;
export const REPORT_DIR = path.join(REPO_ROOT, 'reports');
export const SCREENS = path.join(TMP, 'screens');
const SETTLE_MS = 3000;

type TestPage = { id: string; url: string; type: string; lang: string; note?: string };
type TestQuery = { q: string; expect: string; kind: string };
export const testSet = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'eval/test-set.json'), 'utf8')) as { pages: TestPage[]; queries: TestQuery[] };

export type Checks = Record<string, boolean | string | number | null>;

export type PageResult = {
  id: string;
  url: string;
  via: string;
  ok: boolean;
  status?: string;
  error?: string;
  recordId?: string;
  cardFields?: string[];
  textSource?: string | null;
  extractor?: string | null;
  textLength?: number;
  cardOnly?: boolean;
  textTruncated?: boolean;
  thumbBytes?: number | null;
  thumbReason?: string | null;
  discussion?: unknown;
  ms?: number;
  badge?: string;
  title?: string;
  popup?: string | null;
  checks?: Checks;
};

export const log = (message: string): void => console.log(`[e2e] ${message}`);

// ---------- API сервера (как интерфейс: same-origin) ----------

export async function api<T>(urlPath: string): Promise<T> {
  const res = await fetch(`${SERVER}${urlPath}`, { headers: { 'sec-fetch-site': 'same-origin' } });
  if (!res.ok) throw new Error(`${urlPath}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

export async function findRecord(tabUrl: string): Promise<FullRecord | null> {
  const key = urlKey(tabUrl);
  const feed = await api<FeedResponse>('/api/records?limit=100');
  // Только закладки: у заметок из выделения тот же адрес источника.
  const item = feed.items.find((i) => i.kind === 'bookmark' && i.url !== null && urlKey(i.url) === key);
  return item ? api<FullRecord>(`/api/records/${item.id}`) : null;
}

export async function recordCount(): Promise<number> {
  return (await api<FeedResponse>('/api/records?limit=100')).items.length;
}

export async function searchIds(q: string): Promise<string[]> {
  const res = await api<{ items: { id: string }[] }>(`/api/search?q=${encodeURIComponent(q)}&limit=20`);
  return res.items.map((i) => i.id);
}

export async function thumbInfo(rec: FullRecord): Promise<{ bytes: number; mean: [number, number, number]; width: number } | null> {
  if (!rec.thumbUrl) return null;
  const res = await fetch(`${SERVER}${rec.thumbUrl}`);
  if (!res.ok) return null;
  const buf = Buffer.from(await res.arrayBuffer());
  const stats = await sharp(buf).stats();
  const meta = await sharp(buf).metadata();
  const [r, g, b] = stats.channels.map((c) => Math.round(c.mean));
  return { bytes: buf.length, mean: [r ?? 0, g ?? 0, b ?? 0], width: meta.width ?? 0 };
}

export function cardFields(rec: FullRecord): string[] {
  return CARD_FIELDS.filter((k) => rec.card[k] !== null);
}

/** Ждёт значение, пока `probe` не вернёт не-null, или срок. */
export async function until<T>(probe: () => Promise<T | null>, timeoutMs: number, stepMs = 250): Promise<T | null> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe().catch(() => null);
    if (value !== null) return value;
    if (Date.now() > deadline) return null;
    await sleep(stepMs);
  }
}

// ---------- Firefox через Marionette ----------

const CUI = `const { CustomizableUI } = ChromeUtils.importESModule('moz-src:///browser/components/customizableui/CustomizableUI.sys.mjs');`;
export const ACTION_BUTTON = `${CUI}
  const node = CustomizableUI.getWidget(${JSON.stringify(WIDGET)}).forWindow(window).node;
  const btn = node && (node.querySelector('.unified-extensions-item-action-button') || node.querySelector('toolbarbutton'));`;
const POPUP_PANEL = 'customizationui-widget-panel';

/** Состояние окошка, прочитанное со страницы плагина через `extension.getViews({type: 'popup'})`. */
export type PopupState = {
  open: boolean;
  status: string;
  /** Заголовок вкладки · хост под статусом. */
  page: string;
  note: string;
  since: string;
  comments: string;
  why: string;
  readLater: boolean;
  fieldsEnabled: boolean;
  updateVisible: boolean;
  openVisible: boolean;
  settingsVisible: boolean;
  focused: string;
  statusBackground: string;
};

export class Browser {
  /** Окно-наблюдатель со страницей настроек плагина: из него читается и нажимается окошко. */
  private observer: string | null = null;

  constructor(
    readonly m: Marionette,
    readonly fx: Fixtures,
  ) {}

  async chrome<T>(script: string, args: unknown[] = []): Promise<T> {
    await this.m.setContext('chrome');
    try {
      return await this.m.execute<T>(script, args);
    } finally {
      await this.m.setContext('content');
    }
  }

  async content<T>(script: string, args: unknown[] = []): Promise<T> {
    return this.m.execute<T>(script, args);
  }

  async handle(): Promise<string> {
    const res = await this.m.send<string | { value: string }>('WebDriver:GetWindowHandle');
    return typeof res === 'string' ? res : res.value;
  }

  /** Новая вкладка с адресом; ждёт complete и ещё SETTLE_MS. Возвращает handle. */
  async openTab(url: string, settleMs = SETTLE_MS): Promise<string> {
    const { handle } = await this.m.send<{ handle: string }>('WebDriver:NewWindow', { type: 'tab', focus: true });
    await this.m.send('WebDriver:SwitchToWindow', { handle, focus: true });
    try {
      await this.m.navigate(url);
    } catch (err) {
      // Медленные внешние страницы: таймаут загрузки не мешает захвату того, что уже есть.
      log(`навигация ${url}: ${(err as Error).message.slice(0, 160)}`);
    }
    await sleep(settleMs);
    return handle;
  }

  async closeTab(handle: string): Promise<void> {
    const handles = await this.m.send<string[]>('WebDriver:GetWindowHandles');
    await this.m.send('WebDriver:SwitchToWindow', { handle, focus: true });
    await this.m.send('WebDriver:CloseWindow');
    const rest = handles.filter((h) => h !== handle && h !== this.observer);
    if (rest[0]) await this.m.send('WebDriver:SwitchToWindow', { handle: rest[rest.length - 1], focus: true });
  }

  async currentUrl(): Promise<string> {
    return this.chrome<string>('return gBrowser.selectedBrowser.currentURI.spec;');
  }

  async reload(settleMs = SETTLE_MS): Promise<void> {
    await this.m.send('WebDriver:Refresh');
    await sleep(settleMs);
  }

  async buttonState(): Promise<{ badge: string; title: string }> {
    return this.chrome(`${ACTION_BUTTON}
      if (!btn) return { badge: '', title: '' };
      return { badge: btn.getAttribute('badge') || '', title: btn.getAttribute('tooltiptext') || btn.getAttribute('label') || '' };`);
  }

  async pinButton(): Promise<string> {
    return this.chrome(`${CUI}
      CustomizableUI.addWidgetToArea(${JSON.stringify(WIDGET)}, CustomizableUI.AREA_NAVBAR);
      const node = CustomizableUI.getWidget(${JSON.stringify(WIDGET)}).forWindow(window).node;
      return node ? node.parentNode.id || node.parentNode.localName : 'нет узла';`);
  }

  /** Кнопка на панели: click() по узлу виджета (контекст chrome). Открывает окошко. */
  async clickButton(): Promise<void> {
    // Открытое (или ещё закрывающееся) окошко нажатие бы закрыло, а не открыло.
    await this.closePopup();
    await this.chrome(`${ACTION_BUTTON}
      if (!btn) throw new Error('нет кнопки плагина');
      btn.click();`);
  }

  /** Настоящие события клавиатуры Control+Shift+S через WebDriver Actions в контексте chrome. */
  async pressShortcut(): Promise<void> {
    await this.m.send('WebDriver:SwitchToWindow', { handle: await this.handle(), focus: true });
    await this.m.setContext('chrome');
    try {
      // Клавиша действует в активном окне: окно-наблюдатель могло забрать фокус.
      await this.m.execute('window.focus(); gBrowser.selectedBrowser.focus();');
      await this.m.send('WebDriver:PerformActions', {
        actions: [
          {
            type: 'key',
            id: 'keyboard',
            actions: [
              { type: 'keyDown', value: '' },
              { type: 'keyDown', value: '' },
              { type: 'keyDown', value: 'S' },
              { type: 'keyUp', value: 'S' },
              { type: 'keyUp', value: '' },
              { type: 'keyUp', value: '' },
            ],
          },
        ],
      });
      await this.m.send('WebDriver:ReleaseActions');
    } finally {
      await this.m.setContext('content');
    }
  }

  /** Правый клик по странице (контекст content) → пункт плагина в contentAreaContextMenu. */
  async contextMenuSave(): Promise<string> {
    await this.m.send('WebDriver:PerformActions', {
      actions: [
        {
          type: 'pointer',
          id: 'mouse',
          parameters: { pointerType: 'mouse' },
          actions: [
            // Пустое место справа: контекст «page», а не ссылка.
            { type: 'pointerMove', x: 1220, y: 600, origin: 'viewport' },
            { type: 'pointerDown', button: 2 },
            { type: 'pointerUp', button: 2 },
          ],
        },
      ],
    });
    await this.m.send('WebDriver:ReleaseActions');
    let label = '';
    for (let i = 0; i < 30 && !label; i++) {
      await sleep(100);
      label = await this.chrome<string>(`
        const menu = document.getElementById('contentAreaContextMenu');
        if (menu.state !== 'open') return '';
        const item = [...menu.querySelectorAll('menuitem')].find((i) => i.id.startsWith('workdesk_local_workdesk-menuitem-'));
        if (!item) { menu.hidePopup(); return 'нет пункта'; }
        const label = item.getAttribute('label');
        if (menu.activateItem) menu.activateItem(item); else { item.doCommand(); menu.hidePopup(); }
        return label;`);
    }
    if (!label || label === 'нет пункта') throw new Error(`пункт меню не найден (${label || 'меню не открылось'})`);
    return label;
  }

  /** Элемент страницы (контекст content) по CSS-селектору → ссылка WebDriver. */
  async element(css: string): Promise<string> {
    const res = await this.m.send<{ value?: Record<string, string> } & Record<string, string>>('WebDriver:FindElement', { using: 'css selector', value: css });
    const ref = (res.value ?? res) as Record<string, string>;
    const id = Object.values(ref)[0];
    if (!id) throw new Error(`нет элемента ${css}`);
    return id;
  }

  /** Настоящий ввод с клавиатуры в элемент (React получает обычные события input). */
  async typeInto(css: string, text: string): Promise<void> {
    await this.m.send('WebDriver:ElementSendKeys', { id: await this.element(css), text });
  }

  async clickElement(css: string): Promise<void> {
    await this.m.send('WebDriver:ElementClick', { id: await this.element(css) });
  }

  /** Подтвердить window.confirm. */
  async acceptAlert(timeoutMs = 5000): Promise<boolean> {
    return (
      (await until(async () => {
        try {
          await this.m.send('WebDriver:AcceptAlert');
          return true;
        } catch {
          return null;
        }
      }, timeoutMs, 100)) === true
    );
  }

  /**
   * Правый клик в точке окна (контекст content) → пункт плагина с подписью `label` в contentAreaContextMenu.
   * Два пункта одного плагина Firefox складывает в подменю «Workdesk»: пункт ищется и там.
   */
  async contextMenuItem(label: string, x: number, y: number): Promise<{ labels: string[]; selectionChars: number | null }> {
    await this.m.send('WebDriver:PerformActions', {
      actions: [
        {
          type: 'pointer',
          id: 'mouse',
          parameters: { pointerType: 'mouse' },
          actions: [
            { type: 'pointerMove', x: Math.round(x), y: Math.round(y), origin: 'viewport' },
            { type: 'pointerDown', button: 2 },
            { type: 'pointerUp', button: 2 },
          ],
        },
      ],
    });
    await this.m.send('WebDriver:ReleaseActions');
    let found: { labels: string[]; selectionChars: number | null } | null = null;
    for (let i = 0; i < 30 && found === null; i++) {
      await sleep(100);
      found = await this.chrome<{ labels: string[]; selectionChars: number | null } | null>(
        `const menu = document.getElementById('contentAreaContextMenu');
         if (menu.state !== 'open') return null;
         const items = [...menu.querySelectorAll('menuitem')].filter((i) => i.id.startsWith('workdesk_local_workdesk-menuitem-'));
         const labels = items.map((i) => i.getAttribute('label'));
         // Длина выделения, которую меню передаёт расширениям как info.selectionText.
         const info = window.gContextMenu && window.gContextMenu.selectionInfo;
         const selectionChars = info && typeof info.fullText === 'string' ? info.fullText.length : null;
         const item = items.find((i) => i.getAttribute('label') === arguments[0]);
         if (!item) {
           const g = window.gContextMenu;
           const where = g ? [g.contentData && g.contentData.docLocation, g.isTextSelected, g.onTextInput, g.target && g.target.localName].join(' ') : 'нет gContextMenu';
           menu.hidePopup();
           return { labels: ['нет пункта', ...labels, where], selectionChars };
         }
         const popup = item.closest('menupopup');
         if (popup === menu && menu.activateItem) menu.activateItem(item); else { item.doCommand(); menu.hidePopup(); }
         return { labels, selectionChars };`,
        [label],
      );
    }
    if (found === null) throw new Error('меню не открылось');
    if (found.labels[0] === 'нет пункта') throw new Error(`пункт «${label}» не найден: ${found.labels.slice(1).join(', ')}`);
    return found;
  }

  /** Ждёт итог на значке вкладки. */
  async waitBadge(t0: number, timeoutMs = 60_000, final = ['✓', '=', '!', '⇡']): Promise<{ badge: string; title: string; ms: number }> {
    const deadline = t0 + timeoutMs;
    for (;;) {
      let s = await this.buttonState();
      if (final.includes(s.badge)) {
        // setBadgeText и setTitle идут параллельно: «!» можно поймать до подсказки с причиной.
        if (s.badge === '!' && !s.title.startsWith('Не сохранено:')) {
          for (let i = 0; i < 20 && !s.title.startsWith('Не сохранено:'); i++) {
            await sleep(50);
            s = await this.buttonState();
          }
        }
        return { ...s, ms: Date.now() - t0 };
      }
      if (Date.now() > deadline) return { badge: s.badge || '(нет)', title: s.title, ms: Date.now() - t0 };
      await sleep(50);
    }
  }

  /** Открыто ли окошко (панель в chrome-документе текущего окна). */
  async popupPanelOpen(): Promise<boolean> {
    return this.chrome<boolean>(`const p = document.getElementById(${JSON.stringify(POPUP_PANEL)});
      return Boolean(p && p.state === 'open' && p.querySelector('.webextension-popup-browser'));`);
  }

  /** Закрыть окошко и дождаться, пока его страница исчезнет из `getViews` (иначе следующее чтение увидит старое окошко). */
  async closePopup(): Promise<void> {
    await this.chrome(`const p = document.getElementById(${JSON.stringify(POPUP_PANEL)}); if (p && p.state !== 'closed') p.hidePopup();`);
    if (!this.observer) return;
    await until(async () => ((await this.inExtension<number>(`return api.extension.getViews({ type: 'popup' }).length;`)) === 0 ? true : null), 5000, 100);
  }

  /** Ждёт, пока панель окошка откроется. */
  async waitPanelOpen(timeoutMs = 3000): Promise<boolean> {
    return (await until(async () => ((await this.popupPanelOpen()) ? true : null), timeoutMs, 50)) === true;
  }

  /** Отдельное окно со страницей настроек плагина (без фокуса): через него окошко читается и нажимается. */
  async ensureObserver(): Promise<void> {
    if (this.observer) return;
    const back = await this.handle();
    const { handle } = await this.m.send<{ handle: string }>('WebDriver:NewWindow', { type: 'window', focus: false });
    await this.m.send('WebDriver:SwitchToWindow', { handle, focus: false });
    await this.m.navigate(OPTIONS_URL);
    this.observer = handle;
    await this.m.send('WebDriver:SwitchToWindow', { handle: back, focus: true });
  }

  /** Скрипт на странице настроек плагина (окно-наблюдатель); `api` — browser, `popup` — окно окошка или null. */
  async inExtension<T>(body: string, args: unknown[] = []): Promise<T> {
    await this.ensureObserver();
    const back = await this.handle();
    await this.m.send('WebDriver:SwitchToWindow', { handle: this.observer, focus: false });
    try {
      return await this.content<T>(
        `const w = window.wrappedJSObject || window;
         const api = w.browser;
         const views = api.extension.getViews({ type: 'popup' });
         const popup = views[views.length - 1] || null;
         return (async () => { ${body} })();`,
        args,
      );
    } finally {
      await this.m.send('WebDriver:SwitchToWindow', { handle: back, focus: false });
    }
  }

  async popupState(): Promise<PopupState> {
    return this.inExtension<PopupState>(`
      if (!popup) return { open: false, status: '', page: '', note: '', since: '', comments: '', why: '', readLater: false, fieldsEnabled: false, updateVisible: false, openVisible: false, settingsVisible: false, focused: '', statusBackground: '' };
      const d = popup.document;
      const t = (id) => d.getElementById(id).textContent;
      const status = d.getElementById('status');
      const style = popup.getComputedStyle ? popup.getComputedStyle(status) : getComputedStyle(status);
      return {
        open: true, status: t('status-text'), page: d.getElementById('page').hidden ? '' : t('page'),
        note: d.getElementById('note').hidden ? '' : t('note'),
        since: d.getElementById('since').hidden ? '' : t('since'),
        comments: d.getElementById('comments').hidden ? '' : t('comments'),
        why: d.getElementById('why').value, readLater: d.getElementById('read-later').checked,
        fieldsEnabled: !d.getElementById('why').disabled, updateVisible: !d.getElementById('update').hidden,
        openVisible: !d.getElementById('open').hidden, settingsVisible: !d.getElementById('settings').hidden,
        focused: d.activeElement ? d.activeElement.id : '',
        statusBackground: style.backgroundColor,
      };`);
  }

  /** Ждёт, пока статус окошка не станет итоговым (не «Сохраняю…»/«Обновляю…»). */
  async waitPopup(timeoutMs = 30_000, done = (s: PopupState) => s.open && s.status !== '' && s.status !== 'Сохраняю…' && s.status !== 'Обновляю…'): Promise<PopupState> {
    const deadline = Date.now() + timeoutMs;
    let last = await this.popupState();
    while (!done(last) && Date.now() < deadline) {
      await sleep(150);
      last = await this.popupState();
    }
    return last;
  }

  /** Ввод в поле «Зачем?» (событие input, как при наборе); `enter` — затем Enter. */
  async popupTypeWhy(text: string, enter = false): Promise<void> {
    await this.inExtension(
      `const d = popup.document; const el = d.getElementById('why');
       el.focus(); el.value = arguments[0]; el.dispatchEvent(new popup.Event('input', { bubbles: true }));
       if (arguments[1]) el.dispatchEvent(new popup.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));`,
      [text, enter],
    );
  }

  async popupSetReadLater(checked: boolean): Promise<void> {
    await this.inExtension(
      `const el = popup.document.getElementById('read-later');
       if (el.checked !== arguments[0]) el.click();`,
      [checked],
    );
  }

  async popupClick(id: 'update' | 'open' | 'settings'): Promise<void> {
    await this.inExtension(`popup.document.getElementById(arguments[0]).click();`, [id]);
  }

  /** Сообщение фону со страницы плагина (как окошко). */
  async sendToBackground<T>(message: unknown): Promise<T> {
    return this.inExtension<T>(`return api.runtime.sendMessage(arguments[0]);`, [message]);
  }

  async screenshotPage(file: string): Promise<string> {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.from(await this.m.screenshot(), 'base64'));
    return file;
  }

  /** Снимок всей страницы, а не только видимой части окна. */
  async screenshotFullPage(file: string): Promise<string> {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const res = await this.m.send<{ value: string }>('WebDriver:TakeScreenshot', { full: true, hash: false });
    fs.writeFileSync(file, Buffer.from(res.value, 'base64'));
    return file;
  }

  /** Закрыть окно-наблюдатель (перед переустановкой плагина). */
  async closeObserver(): Promise<void> {
    if (!this.observer) return;
    const back = await this.handle();
    await this.m.send('WebDriver:SwitchToWindow', { handle: this.observer, focus: false });
    await this.m.send('WebDriver:CloseWindow');
    this.observer = null;
    await this.m.send('WebDriver:SwitchToWindow', { handle: back, focus: true });
  }
}

/** Итог захвата по значку и записи на сервере. */
export async function describeCapture(id: string, url: string, via: string, badge: { badge: string; title: string; ms: number }): Promise<PageResult> {
  const result: PageResult = { id, url, via, ok: false, badge: badge.badge, title: badge.title, ms: badge.ms };
  if (badge.badge === '!') {
    result.error = badge.title;
    return result;
  }
  const rec = await findRecord(url);
  if (!rec) {
    result.error = `записи нет (значок ${badge.badge}: ${badge.title})`;
    return result;
  }
  const thumb = await thumbInfo(rec);
  Object.assign(result, {
    ok: badge.badge === '✓' || badge.badge === '=',
    status: badge.badge === '=' ? 'exists' : 'saved',
    recordId: rec.id,
    cardFields: cardFields(rec),
    textSource: rec.textSource,
    extractor: rec.extractor,
    textLength: rec.text.length,
    cardOnly: rec.cardOnly,
    textTruncated: rec.textTruncated,
    thumbBytes: thumb?.bytes ?? null,
    thumbReason: thumb ? null : (/без миниатюры[^·]*/.exec(badge.title)?.[0] ?? 'нет'),
    discussion: rec.discussion,
  });
  return result;
}

/** Кнопка → окошко → итог на значке и в окошке. */
export async function captureByButton(b: Browser, id: string, url: string, timeoutMs = 60_000): Promise<PageResult> {
  const handle = await b.openTab(url);
  try {
    const tabUrl = await b.currentUrl();
    const t0 = Date.now();
    await b.clickButton();
    const badge = await b.waitBadge(t0, timeoutMs);
    const popup = await b.popupState().catch(() => null);
    const r = await describeCapture(id, tabUrl, 'кнопка', badge);
    r.popup = popup?.open ? popup.status : null;
    log(`${id}: ${r.ok ? r.status : `ошибка ${r.error}`} ${r.textSource ?? ''} ${r.textLength ?? ''} симв., ${r.ms} мс, окошко: ${r.popup ?? '—'}`);
    return r;
  } finally {
    await b.closePopup().catch(() => undefined);
    await b.closeTab(handle);
  }
}
