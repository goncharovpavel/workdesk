import { describe, expect, it } from 'vitest';
import {
  BACKUP_BUSY_TEXT,
  BACKUP_EMPTY_TEXT,
  EMBED_STATE_LABELS,
  STORAGE_HINT,
  backupDoneText,
  backupFailureText,
  embedStateText,
  formatBytes,
  formatDateTime,
  pluralBookmarks,
  pluralFiles,
  pluralNotes,
  recordsLineParts,
  recordsLineText,
  storageSnapshotsText,
} from '../src/format';

describe('formatBytes', () => {
  it('Б, КБ, МБ, ГБ по основанию 1024 с запятой', () => {
    expect(formatBytes(0)).toBe('0 Б');
    expect(formatBytes(512)).toBe('512 Б');
    expect(formatBytes(1536)).toBe('1,5 КБ');
    expect(formatBytes(12 * 1024 * 1024)).toBe('12 МБ');
    expect(formatBytes(1.2 * 1024 * 1024 * 1024)).toBe('1,2 ГБ');
  });

  it('граница 1024 и значения меньше 10', () => {
    expect(formatBytes(1023)).toBe('1023 Б');
    expect(formatBytes(1024)).toBe('1 КБ');
    expect(formatBytes(10 * 1024)).toBe('10 КБ');
    expect(formatBytes(120 * 1024)).toBe('120 КБ');
    expect(formatBytes(-5)).toBe('0 Б');
  });
});

describe('склонения и строки раздела «Данные»', () => {
  it('закладки, заметки и файлы: 1, 3, 5, 11, 21', () => {
    expect([1, 3, 5, 11, 21].map(pluralBookmarks)).toEqual(['закладка', 'закладки', 'закладок', 'закладок', 'закладка']);
    expect([1, 3, 5, 11, 21].map(pluralNotes)).toEqual(['заметка', 'заметки', 'заметок', 'заметок', 'заметка']);
    expect([1, 3, 5, 11, 21].map(pluralFiles)).toEqual(['файл', 'файла', 'файлов', 'файлов', 'файл']);
  });

  it('«Записей: …» больше нет, а «Снимки — …» остались', () => {
    expect(storageSnapshotsText(120 * 1024 * 1024, 3)).toBe('Снимки — 120 МБ, 3 шт.');
  });

  it('одна строка о записях: всё обработано, очередь, ошибки, без данных /api/storage', () => {
    const records = { total: 26, ready: 26, queued: 0, failed: 0 };
    expect(recordsLineText(records, { bookmarks: 23, notes: 3 })).toBe('26 записей (23 закладки, 3 заметки), все обработаны');
    expect(recordsLineText(records, null)).toBe('26 записей, все обработаны');
    expect(recordsLineText({ total: 26, ready: 23, queued: 2, failed: 1 }, { bookmarks: 23, notes: 3 })).toBe(
      '26 записей (23 закладки, 3 заметки): обработано 23, в очереди 2, с ошибками 1',
    );
    expect(recordsLineText({ total: 5, ready: 3, queued: 2, failed: 0 }, null)).toBe('5 записей: обработано 3, в очереди 2');
    expect(recordsLineText({ total: 5, ready: 4, queued: 0, failed: 1 }, { bookmarks: 5, notes: 0 })).toBe(
      '5 записей (5 закладок, 0 заметок): обработано 4, с ошибками 1',
    );
    // Нулевые части не пишутся; при ready = 0 строка начинается с очереди или ошибок.
    expect(recordsLineText({ total: 2, ready: 0, queued: 1, failed: 0 }, null)).toBe('2 записи: в очереди 1');
    expect(recordsLineText({ total: 1, ready: 0, queued: 0, failed: 1 }, null)).toBe('1 запись: с ошибками 1');
    // Скобки — только когда storage согласован с общим числом.
    expect(recordsLineText({ total: 26, ready: 26, queued: 0, failed: 0 }, { bookmarks: 23, notes: 2 })).toBe('26 записей, все обработаны');
    // Только часть «с ошибками» — красная.
    const parts = recordsLineParts({ total: 5, ready: 4, queued: 0, failed: 1 }, null);
    expect(parts.filter((p) => p.danger).map((p) => p.text)).toEqual(['с ошибками 1']);
  });

  it('склонения строки о записях: 1 запись, 2 записи, 5 записей, 21 запись; закладка и заметка', () => {
    expect(recordsLineText({ total: 1, ready: 1, queued: 0, failed: 0 }, { bookmarks: 1, notes: 0 })).toBe('1 запись (1 закладка, 0 заметок), все обработаны');
    expect(recordsLineText({ total: 2, ready: 2, queued: 0, failed: 0 }, { bookmarks: 0, notes: 2 })).toBe('2 записи (0 закладок, 2 заметки), все обработаны');
    expect(recordsLineText({ total: 5, ready: 5, queued: 0, failed: 0 }, null)).toBe('5 записей, все обработаны');
    expect(recordsLineText({ total: 21, ready: 21, queued: 0, failed: 0 }, null)).toBe('21 запись, все обработаны');
    expect(recordsLineText({ total: 22, ready: 22, queued: 0, failed: 0 }, { bookmarks: 21, notes: 1 })).toBe(
      '22 записи (21 закладка, 1 заметка), все обработаны',
    );
  });

  it('смысловой поиск: четыре состояния, модель в скобках, причина у недоступной', () => {
    expect(EMBED_STATE_LABELS.loaded).toBe('модель загружена');
    expect(embedStateText({ model: 'gemma-q4', state: 'loaded', reason: null })).toBe('модель загружена (gemma-q4)');
    expect(embedStateText({ model: 'gemma-q4', state: 'loading', reason: null })).toBe('модель загружается… (gemma-q4)');
    expect(embedStateText({ model: 'gemma-q4', state: 'idle', reason: null })).toBe('модель не загружена — загрузится при первом поиске (gemma-q4)');
    expect(embedStateText({ model: 'gemma-q4', state: 'unavailable', reason: 'нет файла модели' })).toBe(
      'модель недоступна (gemma-q4): нет файла модели',
    );
    // Пустое название модели — без скобок.
    expect(embedStateText({ model: '', state: 'loaded', reason: null })).toBe('модель загружена');
    expect(embedStateText({ model: '  ', state: 'unavailable', reason: null })).toBe('модель недоступна');
  });

  it('последний снимок и подсказка', () => {
    expect(formatDateTime(new Date(2026, 2, 1, 14, 5).toISOString())).toBe('1 марта 2026, 14:05');
    expect(formatDateTime(null)).toBe('');
    expect(BACKUP_EMPTY_TEXT).toBe('Снимков ещё нет');
    expect(STORAGE_HINT).toBe(
      'Снимок базы делается раз в сутки, хранятся последние 3. Миниатюры в снимок не входят. Копию папки данных на другой диск (Time Machine) делайте сами.',
    );
  });
});

describe('тексты кнопки снимка', () => {
  it('успех, 409, 507 и недоступный сервер', () => {
    expect(backupDoneText('workdesk-20261122-120000.db')).toBe('Снимок сохранён: workdesk-20261122-120000.db');
    expect(backupFailureText(409)).toBe('Снимок уже делается');
    expect(backupFailureText(507, 1536)).toBe('Мало места на диске: свободно 1,5 КБ');
    expect(backupFailureText(0)).toBe('Снимок не сделан: сервер недоступен');
    expect(BACKUP_BUSY_TEXT).toBe('Делаю снимок…');
  });
});
