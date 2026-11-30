import { describe, expect, it } from 'vitest';
import { escapeBack, shortcutFor, type EscapeContext, type KeyContext, type KeyInput } from '../src/keys';

const base: KeyContext = { inInput: false, inSearch: false, inList: false, hasSelection: false, hasItems: false, hasQuery: false };
const escape: EscapeContext = { inInput: false, menuOpen: false, dialogOpen: false };
const key = (value: string, over: Partial<KeyInput> = {}): KeyInput => ({ key: value, ...over });

describe('клавиши главного экрана', () => {
  it('«/» — фокус в поиск только вне поля ввода', () => {
    expect(shortcutFor(key('/'), base)).toBe('focus-search');
    expect(shortcutFor(key('/'), { ...base, inInput: true })).toBeNull();
    expect(shortcutFor(key('/', { metaKey: true }), base)).toBeNull();
  });

  it('↑↓ — в строке поиска и в списке', () => {
    expect(shortcutFor(key('ArrowDown'), { ...base, inInput: true, inSearch: true })).toBe('next');
    expect(shortcutFor(key('ArrowUp'), { ...base, inInput: true, inSearch: true })).toBe('prev');
    expect(shortcutFor(key('ArrowDown'), { ...base, inList: true })).toBe('next');
    expect(shortcutFor(key('ArrowUp'), { ...base, inList: true })).toBe('prev');
    expect(shortcutFor(key('ArrowDown'), base)).toBeNull();
    expect(shortcutFor(key('ArrowDown'), { ...base, inInput: true, inSearch: false })).toBeNull();
  });

  it('Enter в поиске: выбранная или первая запись открывается, при пустой выдаче — ничего', () => {
    expect(shortcutFor(key('Enter'), { ...base, inInput: true, inSearch: true, hasSelection: true })).toBe('open');
    expect(shortcutFor(key('Enter'), { ...base, inInput: true, inSearch: true, hasItems: true })).toBe('open');
    expect(shortcutFor(key('Enter'), { ...base, inInput: true, inSearch: true })).toBeNull();
    expect(shortcutFor(key('Enter'), { ...base, inList: true, hasSelection: true })).toBeNull();
    expect(shortcutFor(key('Enter'), { ...base, inInput: true, inSearch: true, hasQuery: true })).toBeNull();
  });

  it('⌘Enter / Ctrl+Enter — «Спросить AI», только при непустом запросе', () => {
    expect(shortcutFor(key('Enter', { metaKey: true }), { ...base, inInput: true, inSearch: true, hasQuery: true })).toBe('ask');
    expect(shortcutFor(key('Enter', { ctrlKey: true }), { ...base, inInput: true, inSearch: true, hasQuery: true })).toBe('ask');
    expect(shortcutFor(key('Enter', { metaKey: true }), { ...base, inInput: true, inSearch: true })).toBeNull();
    expect(shortcutFor(key('Enter', { metaKey: true }), { ...base, inSearch: true, hasQuery: true })).toBeNull();
  });

  it('Esc: сначала снять выбор, потом очистить запрос', () => {
    expect(shortcutFor(key('Escape'), { ...base, inInput: true, inSearch: true, hasSelection: true })).toBe('deselect');
    expect(shortcutFor(key('Escape'), { ...base, inInput: true, inSearch: true })).toBe('clear-query');
    expect(shortcutFor(key('Escape'), base)).toBeNull();
  });

  it('o и русская щ — оригинал вне поля ввода; Shift+Enter в поиске — тоже оригинал', () => {
    expect(shortcutFor(key('o'), base)).toBe('open-original');
    expect(shortcutFor(key('щ'), base)).toBe('open-original');
    expect(shortcutFor(key('o'), { ...base, inInput: true })).toBeNull();
    expect(shortcutFor(key('щ'), { ...base, inInput: true, inSearch: true })).toBeNull();
    expect(shortcutFor(key('o', { metaKey: true }), base)).toBeNull();
    expect(shortcutFor(key('o', { altKey: true }), base)).toBeNull();
    expect(shortcutFor(key('Enter', { shiftKey: true }), { ...base, inInput: true, inSearch: true })).toBe('open-original');
    expect(shortcutFor(key('Enter', { shiftKey: true, altKey: true }), { ...base, inInput: true, inSearch: true })).toBeNull();
  });

  it('n и русская т — новая заметка вне поля ввода и без модификаторов', () => {
    expect(shortcutFor(key('n'), base)).toBe('new-note');
    expect(shortcutFor(key('т'), base)).toBe('new-note');
    expect(shortcutFor(key('n'), { ...base, inInput: true })).toBeNull();
    expect(shortcutFor(key('т'), { ...base, inInput: true, inSearch: true })).toBeNull();
    expect(shortcutFor(key('n', { metaKey: true }), base)).toBeNull();
    expect(shortcutFor(key('n', { ctrlKey: true }), base)).toBeNull();
    expect(shortcutFor(key('n', { altKey: true }), base)).toBeNull();
    expect(shortcutFor(key('N', { shiftKey: true }), base)).toBeNull();
  });
});

describe('Esc на карточке, в заметке и настройках', () => {
  it('вне поля ввода — назад', () => {
    expect(escapeBack(key('Escape'), escape)).toBe(true);
  });

  it('в input, textarea и select — не назад', () => {
    expect(escapeBack(key('Escape'), { ...escape, inInput: true })).toBe(false);
  });

  it('при открытом меню или увеличенной миниатюре — не назад', () => {
    expect(escapeBack(key('Escape'), { ...escape, menuOpen: true })).toBe(false);
    expect(escapeBack(key('Escape'), { ...escape, dialogOpen: true })).toBe(false);
  });

  it('другие клавиши и модификаторы не уводят со страницы', () => {
    expect(escapeBack(key('Enter'), escape)).toBe(false);
    expect(escapeBack(key('Escape', { metaKey: true }), escape)).toBe(false);
    expect(escapeBack(key('Escape', { ctrlKey: true }), escape)).toBe(false);
    expect(escapeBack(key('Escape', { altKey: true }), escape)).toBe(false);
    expect(escapeBack(key('Escape', { shiftKey: true }), escape)).toBe(false);
  });
});
