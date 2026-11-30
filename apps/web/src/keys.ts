/** Клавиатура главного экрана: чистое решение по событию и контексту, без DOM. */

export type KeyInput = {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
};

export type KeyContext = {
  /** Фокус в input, textarea, select или [contenteditable]. */
  inInput: boolean;
  /** Фокус в строке поиска. */
  inSearch: boolean;
  /** Фокус внутри списка записей. */
  inList: boolean;
  /** Есть выбранная строка. */
  hasSelection: boolean;
  /** В выдаче есть записи (для Enter без выбора — открыть первую). */
  hasItems: boolean;
  /** Вопрос/запрос не пустой. */
  hasQuery: boolean;
};

export type KeyAction =
  | 'focus-search'
  | 'next'
  | 'prev'
  | 'open'
  | 'open-original'
  | 'ask'
  | 'deselect'
  | 'clear-query'
  | 'new-note';

export type EscapeContext = {
  /** Фокус в input, textarea, select или [contenteditable]. */
  inInput: boolean;
  /** Открыто меню «⋯». */
  menuOpen: boolean;
  /** Открыта увеличенная миниатюра (там Esc закрывает только её). */
  dialogOpen: boolean;
};

/** Esc уводит назад со страницы карточки, заметки и настроек — но не из поля, меню и диалога. */
export function escapeBack(event: KeyInput, context: EscapeContext): boolean {
  const plain = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
  return event.key === 'Escape' && plain && !context.inInput && !context.menuOpen && !context.dialogOpen;
}

/** Одна таблица клавиш: `/`, ↑↓, Enter, Shift+Enter, o/щ, ⌘/Ctrl+Enter, Esc и n/т. */
export function shortcutFor(event: KeyInput, context: KeyContext): KeyAction | null {
  const mod = event.metaKey === true || event.ctrlKey === true;
  const plain = !mod && event.altKey !== true && event.shiftKey !== true;

  if (context.inInput) {
    if (!context.inSearch) return null;
    if (event.key === 'ArrowDown' && plain) return 'next';
    if (event.key === 'ArrowUp' && plain) return 'prev';
    if (event.key === 'Enter') {
      if (mod) return context.hasQuery ? 'ask' : null;
      if (event.shiftKey === true && event.altKey !== true) return 'open-original';
      if (plain && (context.hasSelection || context.hasItems)) return 'open';
      return null;
    }
    if (event.key === 'Escape' && plain) return context.hasSelection ? 'deselect' : 'clear-query';
    return null;
  }

  if (event.key === 'ArrowDown' && !mod && event.altKey !== true && (context.inSearch || context.inList)) return 'next';
  if (event.key === 'ArrowUp' && !mod && event.altKey !== true && (context.inSearch || context.inList)) return 'prev';
  if (event.key === '/' && plain) return 'focus-search';
  if ((event.key === 'o' || event.key === 'щ') && plain) return 'open-original';
  if ((event.key === 'n' || event.key === 'т') && plain) return 'new-note';
  return null;
}
