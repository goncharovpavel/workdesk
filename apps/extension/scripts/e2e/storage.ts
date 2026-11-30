import fs from 'node:fs';
import path from 'node:path';
import type { FeedResponse, StorageResponse } from '@workdesk/shared';
import { Browser, SCREENS, SERVER, TMP, api, log, until, type Checks } from './context';
import { textOf } from './notes';

/** Этап 7: раздел «Данные» в настройках и ручные снимки базы. */

const DAILY_RE = /^workdesk-\d{8}-\d{6}\.db$/;

/** Хвост строки записей: части только положительные, через запятую («в очереди 1» при ready = 0). */
function recordsTailOk(tail: string | undefined): boolean {
  if (tail === undefined) return true;
  return tail.split(', ').every((part) => /^(обработано|в очереди|с ошибками) [1-9]\d*$/.test(part));
}

function dailyFiles(dir: string): string[] {
  try {
    return fs
      .readdirSync(dir)
      .filter((name) => DAILY_RE.test(name))
      .sort();
  } catch {
    return [];
  }
}

async function feedCounts(): Promise<{ bookmarks: number; notes: number }> {
  let before: string | null = null;
  let bookmarks = 0;
  let notes = 0;
  do {
    const params = new URLSearchParams({ limit: '100' });
    if (before) params.set('before', before);
    const feed = await api<FeedResponse>(`/api/records?${params.toString()}`);
    for (const item of feed.items) {
      if (item.kind === 'bookmark') bookmarks++;
      else notes++;
    }
    before = feed.nextCursor;
  } while (before);
  return { bookmarks, notes };
}

/** Нажать «Сделать снимок сейчас» и дождаться нового имени; между нажатиями — пауза ≥ 1 с. */
async function makeSnapshot(b: Browser, previous: string | null): Promise<{ name: string | null; text: string }> {
  await until(async () => {
    const enabled = await b.content<boolean>(`const el = document.querySelector('.storage-backup'); return Boolean(el && !el.disabled);`);
    return enabled ? true : null;
  }, 10_000, 100);
  await b.clickElement('.storage-backup');
  const text = await until(async () => {
    const value = await textOf(b, '.storage-message');
    return value.startsWith('Снимок сохранён: workdesk-') && value.endsWith('.db') && value !== previous ? value : null;
  }, 30_000, 100);
  const name = text ? /Снимок сохранён: (workdesk-\d{8}-\d{6}\.db)/.exec(text)?.[1] ?? null : null;
  return { name, text: text ?? (await textOf(b, '.storage-message')) };
}

export type StorageResult = { ok: boolean; checks: Checks; screenshot: string | null };

export async function storageCheck(b: Browser): Promise<StorageResult> {
  const checks: Checks = {};
  const dataDir = path.join(TMP, 'home', 'data');
  const backupsDir = path.join(dataDir, 'backups');
  let screenshot: string | null = null;
  const tab = await b.openTab(`${SERVER}/settings`, 1500);
  try {
    // 1. Папка данных и записи совпадают с сервером.
    const storage = await until(() => api<StorageResponse>('/api/storage'), 20_000, 300);
    checks.api = storage !== null;
    if (!storage) return { ok: false, checks, screenshot };
    checks.dataDirApi = storage.dataDir === dataDir;
    checks.dataDirUi =
      (await until(async () => ((await textOf(b, '.storage-path')) === dataDir ? true : null), 15_000, 100)) === true;

    const counts = await feedCounts();
    // Сервер кэширует размеры и счётчики на 30 с; раздел настроек мог открыться раньше — ждём свежий ответ.
    const fresh = await until(async () => {
      const value = await api<StorageResponse>('/api/storage').catch(() => null);
      return value && value.records.bookmarks === counts.bookmarks && value.records.notes === counts.notes ? value : null;
    }, 40_000, 1000);
    checks.recordsApi = fresh !== null;
    if (fresh) {
      await b.reload(1500);
      checks.recordsUi =
        (await until(async () => {
          const text = (await textOf(b, '.records-count')).trim();
          const parsed = /^(\d+) (?:запись|записи|записей) \((\d+) (?:закладка|закладки|закладок), (\d+) (?:заметка|заметки|заметок)\)/.exec(text);
          return parsed !== null && Number(parsed[2]) === counts.bookmarks && Number(parsed[3]) === counts.notes ? true : null;
        }, 15_000, 200)) === true;
      const recordsText = await until(async () => {
        const text = (await textOf(b, '.records-count')).trim();
        const parsed = /^(\d+) (?:запись|записи|записей) \((\d+) (?:закладка|закладки|закладок), (\d+) (?:заметка|заметки|заметок)\)(, все обработаны|: (.+))$/.exec(text);
        return parsed &&
          Number(parsed[1]) === counts.bookmarks + counts.notes &&
          Number(parsed[2]) === counts.bookmarks &&
          Number(parsed[3]) === counts.notes &&
          recordsTailOk(parsed[4] === ', все обработаны' ? undefined : parsed[5])
          ? text
          : null;
      }, 10_000, 200);
      checks.recordsText = recordsText !== null;
      checks.recordsTextValue = recordsText ?? '';
      checks.storageRecordsGone = await b.content<boolean>(`return !document.querySelector('.storage-records');`);
    } else {
      checks.recordsUi = false;
      checks.recordsText = false;
      checks.storageRecordsGone = false;
    }

    const sizes = await b.content<{ database: number; thumbs: number; total: number }>(
      `const num = (name) => Number(document.querySelector('[data-storage="' + name + '"]')?.dataset.bytes);
       return { database: num('database'), thumbs: num('thumbs'), total: num('total') };`,
    );
    checks.totalAtLeastParts = sizes.total >= sizes.database + sizes.thumbs;
    checks.totalText = (await textOf(b, '[data-storage="total"]')).startsWith('Всего — ');
    checks.databaseText = (await textOf(b, '[data-storage="database"]')).startsWith('База — ');
    checks.thumbsText = (await textOf(b, '[data-storage="thumbs"]')).startsWith('Миниатюры — ');

    // 2. Четыре ручных снимка: каждый файл на диске, хранятся три самых новых.
    const before = dailyFiles(backupsDir);
    const names: string[] = [];
    for (let i = 0; i < 4; i++) {
      if (i > 0) await new Promise((resolve) => setTimeout(resolve, 1200));
      const made = await makeSnapshot(b, i === 0 ? null : `Снимок сохранён: ${names[names.length - 1]}`);
      checks[`snapshot${i + 1}`] = made.name !== null && made.text === `Снимок сохранён: ${made.name}`;
      if (made.name) {
        names.push(made.name);
        checks[`file${i + 1}`] = fs.existsSync(path.join(backupsDir, made.name)) && fs.statSync(path.join(backupsDir, made.name)).isFile();
      }
    }
    checks.namesUnique = names.length === 4 && new Set(names).size === 4;
    const kept = dailyFiles(backupsDir);
    checks.dailyCount = kept.length;
    checks.threeKept = kept.length === 3 && names.slice(-3).every((name) => kept.includes(name));
    checks.oldestRemoved = before.length === 0 || !kept.includes(before[before.length - 1]!);

    const afterSnapshots = await api<StorageResponse>('/api/storage');
    checks.lastAt = afterSnapshots.backup.lastAt !== null;
    checks.lastText = (await until(async () => ((await textOf(b, '.storage-last')).startsWith('Последний снимок: ') ? true : null), 10_000, 200)) === true;
    checks.hint =
      (await textOf(b, '.storage-hint')) ===
      'Снимок базы делается раз в сутки, хранятся последние 3. Миниатюры в снимок не входят. Копию папки данных на другой диск (Time Machine) делайте сами.';

    screenshot = await b.screenshotPage(path.join(SCREENS, 'settings-storage.png'));
  } finally {
    await b.closeTab(tab);
  }

  const bools = Object.values(checks).filter((value): value is boolean => typeof value === 'boolean');
  const ok = bools.every(Boolean) && checks.dailyCount === 3 && checks.namesUnique === true;
  log(`данные и снимки: ${JSON.stringify(checks)}`);
  return { ok, checks, screenshot };
}
