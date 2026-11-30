import crypto from 'node:crypto';
import path from 'node:path';
import type { FullRecord, ListItem, SimilarResponse } from '@workdesk/shared';
import { sleep } from '../lib/procs';
import { Browser, SCREENS, SERVER, api, log, until, type Checks } from './context';
import { waitEmbedIdle } from './ai';
import { allBooleans } from './types';

/**
 * Этап 12b: домен первым в строке сведений и цветом текста.
 * Лента, своя заметка, заметка из выделения, превью, «Прочитать позже», «Похожие»,
 * тёмная тема, выделенная строка и узкая ширина.
 */

type WindowRect = { x: number; y: number; width: number; height: number };

async function setWidth(b: Browser, width: number, height = 900): Promise<void> {
  const rect = await b.m.send<WindowRect>('WebDriver:GetWindowRect');
  await b.m.send('WebDriver:SetWindowRect', { x: rect.x, y: rect.y, width, height });
  await sleep(450);
}

async function waitElement(b: Browser, selector: string, present = true, timeoutMs = 10_000): Promise<boolean> {
  return (
    (await until(async () => {
      const found = await b.content<boolean>(`return Boolean(document.querySelector(arguments[0]));`, [selector]);
      return found === present ? true : null;
    }, timeoutMs, 100)) === true
  );
}

async function waitProcessing(id: string, timeoutMs = 60_000): Promise<boolean> {
  return (
    (await until(async () => {
      const rec = await api<FullRecord>(`/api/records/${id}`).catch(() => null);
      return rec?.processing === 'done' ? true : null;
    }, timeoutMs, 300)) === true
  );
}

async function directCapture(token: string, url: string, cardTitle: string, text: string): Promise<string | null> {
  const res = await fetch(`${SERVER}/api/capture`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-workdesk-token': token },
    body: JSON.stringify({
      captureId: crypto.randomUUID(),
      capturedAt: new Date().toISOString(),
      url,
      tabTitle: cardTitle,
      card: { title: cardTitle, description: null, siteName: null, pageType: null, publishedAt: null, imageUrl: null },
      text,
      textSource: 'readability',
      extractor: null,
      textTruncated: false,
      discussion: null,
      thumb: null,
    }),
  });
  if (!res.ok) return null;
  return ((await res.json()) as { recordId: string | null }).recordId;
}

async function createNote(text: string): Promise<string | null> {
  const res = await fetch(`${SERVER}/api/notes`, {
    method: 'POST',
    headers: { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' },
    body: JSON.stringify({ text, private: false }),
  });
  if (res.status !== 201) return null;
  return ((await res.json()) as { id: string }).id;
}

async function createSelection(token: string, url: string, tabTitle: string, text: string): Promise<string | null> {
  const res = await fetch(`${SERVER}/api/capture/selection`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-workdesk-token': token },
    body: JSON.stringify({ captureId: crypto.randomUUID(), capturedAt: new Date().toISOString(), url, tabTitle, text, textTruncated: false }),
  });
  if (!res.ok) return null;
  return ((await res.json()) as { recordId: string | null }).recordId;
}

async function patchRecord(id: string, body: { readLater?: boolean }): Promise<void> {
  const res = await fetch(`${SERVER}/api/records/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`PATCH /api/records/${id}: HTTP ${res.status}`);
}

function channels(value: string): [number, number, number] | null {
  const match = /^rgba?\(([^)]+)\)$/.exec(value.trim());
  if (!match) return null;
  const parts = match[1]!.split(/[,/\s]+/).filter(Boolean).map(Number);
  return parts.length >= 3 && parts.slice(0, 3).every(Number.isFinite) ? [parts[0]!, parts[1]!, parts[2]!] : null;
}

function luminance([r, g, b]: [number, number, number]): number {
  const channel = (v: number): number => {
    const x = v / 255;
    return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** Контраст WCAG двух цветов `rgb(...)`; тот же расчёт, что в apps/web/src/contrast.ts. */
function contrast(first: string, second: string): number | null {
  const a = channels(first);
  const b = channels(second);
  if (!a || !b) return null;
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** Фон страницы: поднимаемся от body, пока не найдём непрозрачный цвет. */
const BACKGROUND = `(() => {
  let node = document.body;
  let background = 'rgba(0, 0, 0, 0)';
  while (node && (background === 'rgba(0, 0, 0, 0)' || background === 'transparent')) {
    background = getComputedStyle(node).backgroundColor;
    node = node.parentElement;
  }
  return background;
})()`;

export async function ux12bCheck(b: Browser, token: string): Promise<{ ok: boolean; checks: Checks; screenshots: string[] }> {
  const checks: Checks = {};
  const screenshots: string[] = [];
  const originalRect = await b.m.send<WindowRect>('WebDriver:GetWindowRect');
  await b.chrome(`Services.prefs.setIntPref('layout.css.prefers-color-scheme.content-override', 1); return true;`);
  await setWidth(b, 1280, 900);

  try {
    const stamp = Date.now().toString(36);
    const host = `12b-book-${stamp}.example`;
    const twinHost = `12b-twin-${stamp}.example`;
    const noteHost = `12b-note-${stamp}.example`;
    const topic = `Кеширование ответов сервера ${stamp}`;
    const sourceText = `${topic}. ` + 'Кеш хранит готовые ответы, ETag и Cache-Control снижают нагрузку на сервер. '.repeat(10);
    const twinText = `${topic}. ` + 'Кеш хранит готовые ответы, ETag и Cache-Control снижают нагрузку на сервера. '.repeat(10);

    // 1. Данные: две близкие закладки (пара для «Похожих»), своя заметка и заметка из выделения.
    const sourceId = await directCapture(token, `https://${host}/article`, `Домен в строке сведений ${stamp}`, sourceText);
    const twinId = await directCapture(token, `https://${twinHost}/article`, `Похожая запись ${stamp}`, twinText);
    checks.bookmarksCreated = Boolean(sourceId && twinId);
    if (!sourceId || !twinId) return { ok: false, checks, screenshots };
    checks.bookmarkHost = (await api<FullRecord>(`/api/records/${sourceId}`)).host === host;
    checks.twinHost = (await api<FullRecord>(`/api/records/${twinId}`)).host === twinHost;
    checks.bookmarkProcessing = (await waitProcessing(sourceId)) && (await waitProcessing(twinId));
    await patchRecord(twinId, { readLater: true });

    const noteText = `Своя заметка ${stamp}\nТекст для строки сведений без сайта.`;
    const noteId = await createNote(noteText);
    const selectionText = `Выделение ${stamp}. ` + 'Этот текст выбран на чужой странице и сохранён заметкой. '.repeat(3);
    const selectionId = await createSelection(token, `https://${noteHost}/quote`, `Статья с выделением ${stamp}`, selectionText);
    checks.noteCreated = Boolean(noteId && selectionId);
    if (!noteId || !selectionId) return { ok: false, checks, screenshots };
    // Короткая заметка AI не нужна: её задача `skipped`, это нормальное состояние `off`.
    const ownNote = await api<FullRecord>(`/api/records/${noteId}`);
    const selection = await api<FullRecord>(`/api/records/${selectionId}`);
    checks.noteSettled = [ownNote, selection].every((r) => r.processing === 'done' || r.processing === 'off');
    checks.selectionHost = selection.host === noteHost && selection.noteSource === 'selection';

    // Эмбеддинги для «Похожих»: ждём, пока очередь опустеет.
    checks.embedIdle = (await waitEmbedIdle()).ok;

    // 1–3. Лента на 1280: домен первым и цветом заголовка; своя заметка и заметка из выделения.
    const feedTab = await b.openTab(`${SERVER}/`, 1800);
    try {
      await waitElement(b, `#feed-item-${sourceId}`);
      await waitElement(b, `#feed-item-${noteId}`);
      await waitElement(b, `#feed-item-${selectionId}`);
      const row = await b.content<{
        text: string;
        hosts: string[];
        hostColor: string;
        titleColor: string;
        weight: string;
        metaColor: string;
        pencil: string;
      }>(
        `const row = document.getElementById('feed-item-' + arguments[0]);
         const meta = row ? row.querySelector('.meta') : null;
         const hostNode = row ? row.querySelector('.meta .meta-host') : null;
         const title = row ? row.querySelector('.title') : null;
         const probe = document.createElement('span'); probe.style.color = 'var(--pencil)';
         document.body.append(probe); const pencil = getComputedStyle(probe).color; probe.remove();
         return {
           text: meta ? (meta.textContent || '').trim() : '',
           hosts: row ? [...row.querySelectorAll('.meta .meta-host')].map((el) => (el.textContent || '').trim()) : [],
           hostColor: hostNode ? getComputedStyle(hostNode).color : '',
           titleColor: title ? getComputedStyle(title).color : '',
           weight: hostNode ? getComputedStyle(hostNode).fontWeight : '',
           metaColor: meta ? getComputedStyle(meta).color : '',
           pencil,
         };`,
        [sourceId],
      );
      checks.feedMeta = row.text;
      checks.feedHostFirst = row.text.startsWith(`${host} · `);
      checks.feedHostOnce = row.hosts.length === 1 && row.hosts[0] === host;
      checks.feedHostInk = row.hostColor !== '' && row.hostColor === row.titleColor;
      checks.feedHostWeight = row.weight === '500';
      checks.feedMetaPencil = row.metaColor === row.pencil && row.metaColor !== row.hostColor;

      const own = await b.content<{ text: string; hosts: number }>(
        `const row = document.getElementById('feed-item-' + arguments[0]);
         const meta = row ? row.querySelector('.meta') : null;
         return { text: meta ? (meta.textContent || '').trim() : '', hosts: row ? row.querySelectorAll('.meta .meta-host').length : -1 };`,
        [noteId],
      );
      checks.ownNoteText = own.text;
      checks.ownNoteFirst = own.text.startsWith('заметка · ');
      checks.ownNoteNoHost = own.hosts === 0;

      const selectionRow = await b.content<{ text: string; hosts: string[] }>(
        `const row = document.getElementById('feed-item-' + arguments[0]);
         const meta = row ? row.querySelector('.meta') : null;
         return {
           text: meta ? (meta.textContent || '').trim() : '',
           hosts: row ? [...row.querySelectorAll('.meta .meta-host')].map((el) => (el.textContent || '').trim()) : [],
         };`,
        [selectionId],
      );
      checks.selectionNoteText = selectionRow.text;
      checks.selectionNoteFirst = selectionRow.text.startsWith(`заметка · из выделения · ${noteHost} · `);
      checks.selectionNoteHost = selectionRow.hosts.length === 1 && selectionRow.hosts[0] === noteHost;
      screenshots.push(await b.screenshotPage(path.join(SCREENS, '12b-feed.png')));
      screenshots.push(await b.screenshotPage(path.join(SCREENS, '12b-selection-note-row.png')));

      // 4. Превью: тот же домен первым и тем же цветом.
      await b.content(`document.getElementById('feed-item-' + arguments[0]).click(); return true;`, [sourceId]);
      checks.previewShown = await waitElement(b, '.record-preview');
      const preview = await until(async () => {
        const view = await b.content<{ text: string; hosts: string[]; hostColor: string; titleColor: string }>(
          `const meta = document.querySelector('.record-preview .preview-meta');
           const hostNode = document.querySelector('.record-preview .preview-meta .meta-host');
           const title = document.querySelector('.record-preview .preview-title');
           return {
             text: meta ? (meta.textContent || '').trim() : '',
             hosts: [...document.querySelectorAll('.record-preview .preview-meta .meta-host')].map((el) => (el.textContent || '').trim()),
             hostColor: hostNode ? getComputedStyle(hostNode).color : '',
             titleColor: title ? getComputedStyle(title).color : '',
           };`,
        );
        return view.text.startsWith(`${host} · `) ? view : null;
      }, 10_000, 100);
      checks.previewText = preview?.text ?? '';
      checks.previewHostFirst = preview?.text.startsWith(`${host} · `) === true;
      checks.previewHostOnce = preview?.hosts.length === 1 && preview.hosts[0] === host;
      checks.previewHostInk = Boolean(preview && preview.hostColor !== '' && preview.hostColor === preview.titleColor);
      screenshots.push(await b.screenshotPage(path.join(SCREENS, '12b-preview.png')));

      // 8. Выделенная строка ленты: домен виден и цветом заголовка.
      const selected = await b.content<{ selected: boolean; hostColor: string; titleColor: string }>(
        `const row = document.querySelector('.item.selected');
         const hostNode = row ? row.querySelector('.meta-host') : null;
         const title = row ? row.querySelector('.title') : null;
         return {
           selected: Boolean(row && row.id === 'feed-item-' + arguments[0]),
           hostColor: hostNode ? getComputedStyle(hostNode).color : '',
           titleColor: title ? getComputedStyle(title).color : '',
         };`,
        [sourceId],
      );
      checks.selectedRow = selected.selected;
      checks.selectedHostInk = selected.hostColor !== '' && selected.hostColor === selected.titleColor;
    } finally {
      await b.closeTab(feedTab);
    }

    // 5. «Прочитать позже» в боковой колонке: домен первым.
    await patchRecord(sourceId, { readLater: true });
    const laterTab = await b.openTab(`${SERVER}/`, 1800);
    try {
      checks.laterShown = await waitElement(b, `.read-later-item[data-record="${sourceId}"]`);
      const later = await b.content<{ text: string; hosts: string[] }>(
        `const row = document.querySelector('.read-later-item[data-record="' + arguments[0] + '"]');
         const meta = row ? row.querySelector('.meta') : null;
         return {
           text: meta ? (meta.textContent || '').trim() : '',
           hosts: row ? [...row.querySelectorAll('.meta .meta-host')].map((el) => (el.textContent || '').trim()) : [],
         };`,
        [sourceId],
      );
      checks.laterMeta = later.text;
      checks.laterHostFirst = later.text.startsWith(`${host} · `);
      checks.laterHostOnce = later.hosts.length === 1 && later.hosts[0] === host;
      screenshots.push(await b.screenshotPage(path.join(SCREENS, '12b-later.png')));
    } finally {
      await b.closeTab(laterTab);
    }

    // 6. «Похожие»: у строки посеянного двойника домен первым; статусы — в span.mark.
    let similarError = '';
    const similar = await until(async () => {
      const res = await api<SimilarResponse>(`/api/records/${sourceId}/similar`).catch((err: Error) => {
        similarError = err.message;
        return null;
      });
      return res && res.state !== 'pending' ? res : null;
    }, 90_000, 1000);
    const similarCard = await b.openTab(`${SERVER}/r/${sourceId}`, 1200);
    try {
      if (similar === null || similar.state !== 'ok') {
        checks.similarCheck = false;
        checks.similarReason = similar === null ? similarError || 'индексация не завершилась за 90 с' : 'эмбеддинги недоступны';
      } else if (similar.items.length === 0) {
        checks.similarCheck = 'skipped: похожих нет';
        checks.similarReason = 'ответ ok, список пуст';
      } else {
        const twin = await api<FullRecord>(`/api/records/${twinId}`);
        const shown = await until(async () => {
          const view = await b.content<{ text: string; hosts: string[]; marks: string[] } | null>(
            `const href = '/r/' + arguments[0];
             const row = [...document.querySelectorAll('.similar-item')].find((li) => li.querySelector('a[href="' + href + '"]'));
             const meta = row ? row.querySelector('.meta') : null;
             if (!meta) return null;
             return {
               text: (meta.textContent || '').trim(),
               hosts: [...meta.querySelectorAll('.meta-host')].map((el) => (el.textContent || '').trim()),
               marks: [...meta.querySelectorAll('span.mark')].map((el) => (el.textContent || '').trim()),
             };`,
            [twinId],
          );
          return view && view.text !== '' ? view : null;
        }, 60_000, 250);
        checks.similarState = similar.state;
        checks.similarTwinText = shown?.text ?? '';
        checks.similarTwinHostFirst = Boolean(shown && shown.text.startsWith(`${twinHost} · `));
        checks.similarTwinHostOnce = Boolean(shown && shown.hosts.length === 1 && shown.hosts[0] === twinHost);
        checks.similarTwinStatusMark = Boolean(shown && JSON.stringify(shown.marks) === JSON.stringify(expectedMarks(twin)));
        checks.similarCheck = Boolean(checks.similarTwinHostFirst && checks.similarTwinHostOnce && checks.similarTwinStatusMark);
        if (!shown) {
          checks.similarCheck = false;
          checks.similarReason = 'двойника нет в «Похожих»';
        } else if (!checks.similarCheck) {
          checks.similarReason = 'разметка строки двойника не совпала';
        }
      }
      screenshots.push(await b.screenshotPage(path.join(SCREENS, '12b-similar.png')));
    } finally {
      await b.closeTab(similarCard);
    }

    // 7. Тёмная тема: домен цветом заголовка и контраст к фону ≥ 4.5.
    await b.chrome(`Services.prefs.setIntPref('layout.css.prefers-color-scheme.content-override', 0); return true;`);
    await sleep(400);
    const darkTab = await b.openTab(`${SERVER}/`, 1800);
    try {
      await waitElement(b, `#feed-item-${sourceId}`);
      const dark = await b.content<{ hostColor: string; titleColor: string; background: string }>(
        `const row = document.getElementById('feed-item-' + arguments[0]);
         const hostNode = row ? row.querySelector('.meta-host') : null;
         const title = row ? row.querySelector('.title') : null;
         return {
           hostColor: hostNode ? getComputedStyle(hostNode).color : '',
           titleColor: title ? getComputedStyle(title).color : '',
           background: ${BACKGROUND},
         };`,
        [sourceId],
      );
      checks.darkHostColor = dark.hostColor;
      checks.darkHostInk = dark.hostColor !== '' && dark.hostColor === dark.titleColor;
      const ratio = contrast(dark.hostColor, dark.background);
      checks.darkContrast = ratio === null ? null : Math.round(ratio * 100) / 100;
      checks.darkContrastOk = ratio !== null && ratio >= 4.5;
      screenshots.push(await b.screenshotPage(path.join(SCREENS, '12b-feed-dark.png')));
    } finally {
      await b.closeTab(darkTab);
    }
    await b.chrome(`Services.prefs.setIntPref('layout.css.prefers-color-scheme.content-override', 1); return true;`);
    await sleep(400);

    // Узкая ширина: строка сведений переносится, домен не обрезан.
    await setWidth(b, 500);
    const narrowTab = await b.openTab(`${SERVER}/`, 1800);
    try {
      await waitElement(b, `#feed-item-${sourceId}`);
      const narrow = await b.content<{ text: string; noClip: boolean; hostInside: boolean; scrollWidth: number; clientWidth: number; right: number }>(
        `const row = document.getElementById('feed-item-' + arguments[0]);
         const meta = row ? row.querySelector('.meta') : null;
         const hostNode = meta ? meta.querySelector('.meta-host') : null;
         const rect = hostNode ? hostNode.getBoundingClientRect() : null;
         return {
           text: meta ? (meta.textContent || '').trim() : '',
           noClip: Boolean(meta && meta.scrollWidth <= meta.clientWidth + 1),
           hostInside: Boolean(rect && rect.left >= 0 && rect.right <= window.innerWidth),
           scrollWidth: meta ? meta.scrollWidth : -1,
           clientWidth: meta ? meta.clientWidth : -1,
           right: rect ? rect.right : -1,
         };`,
        [sourceId],
      );
      checks.narrowMeta = narrow.text;
      checks.narrowHostFirst = narrow.text.startsWith(`${host} · `);
      checks.narrowNoClip = narrow.noClip;
      checks.narrowHostInside = narrow.hostInside;
      screenshots.push(await b.screenshotPage(path.join(SCREENS, '12b-feed-500.png')));
    } finally {
      await b.closeTab(narrowTab);
    }

    const ok =
      allBooleans(checks) &&
      typeof checks.darkContrast === 'number' &&
      checks.darkContrast >= 4.5;
    log(`этап 12b: ${JSON.stringify(checks)}`);
    return { ok, checks, screenshots };
  } finally {
    await b.m.send('WebDriver:SetWindowRect', originalRect);
    await b.chrome(`Services.prefs.clearUserPref('layout.css.prefers-color-scheme.content-override'); return true;`).catch(() => undefined);
  }
}

/** Статусы строки сведений в том же порядке, что в `recordMeta`: каждый обязан быть в span.mark. */
function expectedMarks(item: ListItem): string[] {
  const marks: string[] = [];
  if (item.kind === 'note' && item.noteSource === 'selection') marks.push('из выделения');
  if (item.kind === 'note' && item.private) marks.push('приватная');
  if (item.readLater) marks.push('прочитать позже');
  if (item.match === 'meaning') marks.push('по смыслу');
  if (item.processing === 'pending') marks.push('обрабатывается');
  if (item.processing === 'error') marks.push('ошибка обработки');
  if (item.kind !== 'note' && item.cardOnly) marks.push('только карточка');
  if (item.textTruncated) marks.push('текст обрезан');
  return marks;
}
