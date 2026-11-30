import type { FeedResponse, FullRecord } from '@workdesk/shared';
import { Browser, api, log, until, type Checks } from './context';
import type { ServerControl } from './queue';

/** «Запомнить выделенное» на фикстуре selection.html: абзац, второй абзац, поле ввода, длинный абзац, чужой кадр, очередь. */

const MENU_LABEL = 'Запомнить выделенное';

async function selectionNotes(): Promise<FullRecord[]> {
  const feed = await api<FeedResponse>('/api/records?filter=notes&limit=100');
  const out: FullRecord[] = [];
  for (const item of feed.items.filter((i) => i.noteSource === 'selection')) out.push(await api<FullRecord>(`/api/records/${item.id}`));
  return out;
}

/** Ждёт новую заметку из выделения (её id не в `seen`). */
async function newNote(seen: Set<string>, timeoutMs: number): Promise<FullRecord | null> {
  return until(async () => {
    const fresh = (await selectionNotes()).find((n) => !seen.has(n.id));
    if (fresh) seen.add(fresh.id);
    return fresh ?? null;
  }, timeoutMs, 500);
}

/** Центр элемента в окне (после прокрутки к нему); `dx`, `dy` — смещение от левого верхнего угла вместо центра. */
export async function point(b: Browser, css: string, offset?: { dx: number; dy: number }): Promise<[number, number]> {
  return b.content<[number, number]>(
    `const el = document.querySelector(arguments[0]);
     el.scrollIntoView({ block: 'center' });
     const r = el.getBoundingClientRect();
     const o = arguments[1];
     return o ? [r.left + o.dx, r.top + o.dy] : [r.left + r.width / 2, r.top + Math.min(r.height / 2, 20)];`,
    [css, offset ?? null],
  );
}

export async function selectChildren(b: Browser, css: string): Promise<string> {
  return b.content<string>(
    `const el = document.querySelector(arguments[0]);
     const s = window.getSelection(); s.removeAllRanges(); s.selectAllChildren(el);
     return s.toString();`,
    [css],
  );
}

/** Значок вкладки сбросился к общему (итог прошлого нажатия на этой вкладке больше не виден). */
async function waitBadgeCleared(b: Browser, timeoutMs = 15_000): Promise<boolean> {
  return (await until(async () => (['✓', '!', '⇡', '=', '…'].includes((await b.buttonState()).badge) ? null : true), timeoutMs, 200)) === true;
}

export async function selectionCheck(b: Browser, server: ServerControl): Promise<{ ok: boolean; checks: Checks }> {
  const checks: Checks = {};
  const url = b.fx.url('selection.html');
  const seen = new Set((await selectionNotes()).map((n) => n.id));
  const press = async (css: string, offset?: { dx: number; dy: number }) => {
    const [x, y] = await point(b, css, offset);
    const t0 = Date.now();
    const menu = await b.contextMenuItem(MENU_LABEL, x, y);
    const badge = await b.waitBadge(t0, 20_000);
    return { badge: `${badge.badge} ${badge.title}`, labels: menu.labels.join(' | '), selectionChars: menu.selectionChars };
  };
  /** Каждый сценарий (кроме второго выделения) — в новой вкладке: её значок не хранит итог прошлого нажатия. */
  const inTab = async <T>(body: () => Promise<T>): Promise<T> => {
    const handle = await b.openTab(url, 1200);
    try {
      return await body();
    } finally {
      await b.closeTab(handle);
    }
  };
  let p1 = '';
  let n1: FullRecord | null = null;

  // 1–2. Абзац → заметка с текстом абзаца, адресом и заголовком вкладки; второе выделение на той же странице → вторая заметка.
  await inTab(async () => {
    const title = await b.content<string>('return document.title;');
    const tabUrl = await b.currentUrl();
    p1 = await selectChildren(b, '#p1');
    const r1 = await press('#p1');
    checks['1.menu'] = r1.labels;
    checks['1.badge'] = r1.badge;
    n1 = await newNote(seen, 10_000);
    checks['1.text'] = n1?.text === p1.trim();
    checks['1.url'] = n1?.url === tabUrl;
    checks['1.tabTitle'] = n1?.tabTitle === title;
    checks['1.private'] = n1?.private ?? null;
    checks['1.title'] = n1?.title ?? null;
    checks['1.capturedAt'] = Boolean(n1?.capturedAt);

    checks['2.badgeCleared'] = await waitBadgeCleared(b);
    const p2 = await selectChildren(b, '#p2');
    const r2 = await press('#p2');
    checks['2.badge'] = r2.badge;
    const n2 = await newNote(seen, 10_000);
    checks['2.secondNote'] = n2 !== null && n2.id !== n1?.id && n2.text === p2.trim();
    checks['2.notesFromPage'] = (await selectionNotes()).filter((n) => n.url === tabUrl).length;
  });

  // 3. Выделение в <textarea>: от начала поля до конца слова «каракатица».
  await inTab(async () => {
    const taSel = await b.content<string>(
      `const ta = document.getElementById('ta'); ta.scrollIntoView({ block: 'center' }); ta.focus();
       const end = ta.value.indexOf('каракатица') + 'каракатица'.length;
       ta.setSelectionRange(0, end); return ta.value.slice(0, end);`,
    );
    const r3 = await press('#ta', { dx: 30, dy: 14 });
    checks['3.badge'] = r3.badge;
    checks['3.menuSelectionChars'] = r3.selectionChars;
    const n3 = await newNote(seen, 10_000);
    checks['3.textarea'] = n3?.text === taSel;
    checks['3.textareaText'] = n3?.text ?? null;
  });

  // 4. Длинный абзац (30 000+ символов): текст из кадра целиком; сколько отдаёт меню в selectionText.
  await inTab(async () => {
    const longText = await selectChildren(b, '#long');
    const r4 = await press('#long');
    checks['4.badge'] = r4.badge;
    checks['4.selectedChars'] = longText.length;
    checks['4.menuSelectionChars'] = r4.selectionChars;
    const n4 = await newNote(seen, 10_000);
    checks['4.noteChars'] = n4?.text.length ?? null;
    checks['4.full'] = n4?.text === longText.trim();
  });

  // 5. Чужой кадр (frame.test): к нему у плагина доступа нет — запасной путь info.selectionText.
  await inTab(async () => {
    await b.content('window.getSelection().removeAllRanges();');
    const frameRef = await b.element('#frame');
    await point(b, '#frame');
    // Кадр с другого сайта — в другом процессе (Fission): правый клик посылается в контексте самого кадра.
    await b.m.send('WebDriver:SwitchToFrame', { element: frameRef });
    let frameText = '';
    let menu: { labels: string[]; selectionChars: number | null };
    const t5 = Date.now();
    try {
      frameText = (await selectChildren(b, 'body')).trim();
      const [x5, y5] = await b.content<[number, number]>(`const r = document.getElementById('fp').getBoundingClientRect(); return [r.left + 20, r.top + r.height / 2];`);
      menu = await b.contextMenuItem(MENU_LABEL, x5, y5);
    } finally {
      await b.m.send('WebDriver:SwitchToParentFrame');
    }
    const r5 = await b.waitBadge(t5, 20_000);
    checks['5.menu'] = menu.labels.join(' | ');
    checks['5.badge'] = `${r5.badge} ${r5.title}`;
    checks['5.selectedChars'] = frameText.length;
    checks['5.menuSelectionChars'] = menu.selectionChars;
    const n5 = await newNote(seen, 10_000);
    checks['5.noteChars'] = n5?.text.length ?? null;
    checks['5.full'] = n5 !== null && n5.text === frameText;
    checks['5.textTruncated'] = n5?.textTruncated ?? null;
    checks['5.noteStart'] = n5?.text.slice(0, 50) ?? null;
    checks['5.noteEnd'] = n5?.text.slice(-30) ?? null;
    checks['5.noteUrl'] = n5?.url ?? null;
  });

  // 6. Сервер остановлен → «в очереди» → сервер поднят → заметка появилась (alarm раз в минуту).
  await inTab(async () => {
    await server.stop();
    await selectChildren(b, '#p1');
    const r6 = await press('#p1');
    checks['6.badge'] = r6.badge;
    checks['6.queued'] = r6.badge.startsWith('⇡');
    const t6 = Date.now();
    await server.start();
    const n6 = await newNote(seen, 130_000);
    checks['6.deliveredMs'] = n6 ? Date.now() - t6 : null;
    checks['6.delivered'] = n6 !== null && n6.text === p1.trim();
  });

  const ok =
    String(checks['1.badge']).startsWith('✓') &&
    checks['1.text'] === true &&
    checks['1.url'] === true &&
    checks['1.tabTitle'] === true &&
    checks['1.private'] === false &&
    checks['2.secondNote'] === true &&
    checks['3.textarea'] === true &&
    checks['4.full'] === true &&
    String(checks['5.badge']).startsWith('✓') &&
    checks['6.queued'] === true &&
    checks['6.delivered'] === true;
  log(`выделение: ${JSON.stringify(checks)}`);
  return { ok, checks };
}
