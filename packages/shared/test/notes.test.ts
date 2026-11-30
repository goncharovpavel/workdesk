import { describe, expect, it } from 'vitest';
import { LIMITS, validateRecordPatch } from '../src/capture';
import { NOTE_FALLBACK_TITLE, noteParts, selectionNoteDescription, selectionNoteTitle, validateNoteInput, validateSelectionPayload } from '../src/notes';

const ID = '11111111-2222-4333-8444-555555555555';
const sel = (over: Record<string, unknown> = {}) => ({
  captureId: ID,
  capturedAt: '2026-11-20T10:00:00.000Z',
  url: 'https://example.com/a',
  tabTitle: 'Вкладка',
  text: 'Выделенный абзац',
  textTruncated: false,
  ...over,
});

describe('validateSelectionPayload', () => {
  it('правильное тело проходит, captureId в нижнем регистре', () => {
    const r = validateSelectionPayload(sel({ captureId: ID.toUpperCase() }));
    expect(r).toEqual({ ok: true, value: { ...sel(), url: 'https://example.com/a' } });
  });

  it('пустой текст и текст из пробелов — ошибка text', () => {
    expect(validateSelectionPayload(sel({ text: '' }))).toEqual({ ok: false, error: 'text' });
    expect(validateSelectionPayload(sel({ text: ' \n\t ' }))).toEqual({ ok: false, error: 'text' });
    expect(validateSelectionPayload(sel({ text: 5 }))).toEqual({ ok: false, error: 'text' });
  });

  it('лимит noteBytes в байтах UTF-8', () => {
    expect(LIMITS.noteBytes).toBe(200_000);
    expect(validateSelectionPayload(sel({ text: 'a'.repeat(200_000) })).ok).toBe(true);
    expect(validateSelectionPayload(sel({ text: 'я'.repeat(100_001) }))).toEqual({ ok: false, error: 'text_too_large' });
  });

  it('неверный адрес: не http(s), не адрес, пусто', () => {
    for (const url of ['about:blank', 'javascript:alert(1)', 'moz-extension://x/popup.html', 'не адрес', '', 42]) {
      expect(validateSelectionPayload(sel({ url })), String(url)).toEqual({ ok: false, error: 'url' });
    }
  });

  it('адрес очищается cleanUrl: без логина, без параметров JS-проверки Reddit', () => {
    const r = validateSelectionPayload(sel({ url: 'https://u:p@www.reddit.com/r/x/comments/abc/t/?js_challenge=1&a=2' }));
    expect(r.ok && r.value.url).toBe('https://www.reddit.com/r/x/comments/abc/t/?a=2');
  });

  it('прочие поля', () => {
    expect(validateSelectionPayload(sel({ captureId: 'x' })).ok).toBe(false);
    expect(validateSelectionPayload(sel({ capturedAt: 'вчера' })).ok).toBe(false);
    expect(validateSelectionPayload(sel({ tabTitle: 'т'.repeat(501) })).ok).toBe(false);
    expect(validateSelectionPayload(sel({ textTruncated: 'нет' })).ok).toBe(false);
    expect(validateSelectionPayload(null).ok).toBe(false);
  });
});

describe('noteParts', () => {
  it('заголовок — первая непустая строка, описание — дальше', () => {
    expect(noteParts('\n\n  Список покупок  \nмолоко\n\nхлеб')).toEqual({ title: 'Список покупок', description: 'молоко хлеб' });
  });

  it('пустой текст — «Заметка»', () => {
    expect(noteParts('')).toEqual({ title: NOTE_FALLBACK_TITLE, description: null });
    expect(noteParts(' \n \n')).toEqual({ title: 'Заметка', description: null });
  });

  it('первая строка длиннее 120 символов обрезается по слову, остаток — в описании', () => {
    const line = `${'слово '.repeat(30).trim()}`;
    const { title, description } = noteParts(line);
    expect(title.endsWith('…')).toBe(true);
    expect(title.length).toBeLessThanOrEqual(121);
    expect(line.startsWith(title.slice(0, -1))).toBe(true);
    expect(description).toBeTruthy();
    expect(`${title.slice(0, -1)} ${description}`).toBe(line);
  });
});

describe('selectionNoteTitle и описание выделения', () => {
  it('AI-заголовок → заголовок вкладки → первая содержательная строка → «Заметка»', () => {
    expect(selectionNoteTitle({ aiTitle: 'AI заголовок', tabTitle: 'Вкладка', text: 'строка' })).toBe('AI заголовок');
    expect(selectionNoteTitle({ aiTitle: '  ', tabTitle: 'Вкладка', text: 'строка' })).toBe('Вкладка');
    expect(selectionNoteTitle({ aiTitle: null, tabTitle: '', text: '\n▸\n—\n•\n\nТаблица лидеров livebench.ai' })).toBe('Таблица лидеров livebench.ai');
    expect(selectionNoteTitle({ aiTitle: null, tabTitle: null, text: '\n▸\n—\n•\n' })).toBe(NOTE_FALLBACK_TITLE);
  });

  it('длинный заголовок обрезан по слову с «…»', () => {
    const title = selectionNoteTitle({ aiTitle: null, tabTitle: null, text: `${'слово '.repeat(30)}конец` });
    expect(title.endsWith('…')).toBe(true);
    expect(title.length).toBeLessThanOrEqual(121);
  });

  it('описание — начало всего выделения, 300 символов, пробелы схлопнуты', () => {
    expect(selectionNoteDescription('  Первая строка.\n\nВторая   строка. ')).toBe('Первая строка. Вторая строка.');
    expect(selectionNoteDescription('   ')).toBeNull();
    const long = selectionNoteDescription(`${'слово '.repeat(100)}`);
    expect(long?.length).toBe(300);
  });
});

describe('validateNoteInput', () => {  it('create: текст обязателен, private по желанию', () => {
    expect(validateNoteInput({ text: 'a', private: true }, 'create')).toEqual({ ok: true, value: { text: 'a', private: true } });
    expect(validateNoteInput({ private: true }, 'create')).toEqual({ ok: false, error: 'text' });
    expect(validateNoteInput({ text: '  ' }, 'create')).toEqual({ ok: false, error: 'text' });
  });

  it('patch: только переданные поля; лимит; лишние поля', () => {
    expect(validateNoteInput({ private: false }, 'patch')).toEqual({ ok: true, value: { private: false } });
    expect(validateNoteInput({ text: '' }, 'patch')).toEqual({ ok: false, error: 'text' });
    expect(validateNoteInput({ text: 'a'.repeat(200_001) }, 'patch')).toEqual({ ok: false, error: 'text_too_large' });
    expect(validateNoteInput({ text: 'a', why: 'x' }, 'patch').ok).toBe(false);
    expect(validateNoteInput({ private: 'да' }, 'patch').ok).toBe(false);
  });
});

describe('validateRecordPatch', () => {
  it('те же правила, что у meta, без captureId', () => {
    expect(validateRecordPatch({ why: '  зачем ' })).toEqual({ ok: true, value: { why: 'зачем' } });
    expect(validateRecordPatch({ why: '   ' })).toEqual({ ok: true, value: { why: null } });
    expect(validateRecordPatch({ readLater: true })).toEqual({ ok: true, value: { readLater: true } });
    expect(validateRecordPatch({ why: 'я'.repeat(1001) }).ok).toBe(false);
    expect(validateRecordPatch({ captureId: ID }).ok).toBe(false);
    expect(validateRecordPatch({ readLater: 1 }).ok).toBe(false);
  });
});
