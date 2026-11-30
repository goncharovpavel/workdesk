/**
 * Видимый текст живой страницы (страница не меняется). Без окон, баннеров cookies, навигации, подвала,
 * боковых колонок, скрытого. `header` не исключается: там бывает заголовок статьи.
 * В jsdom нет `innerText` и раскладки, поэтому текст собирается обходом DOM с переводами строк у блоков.
 */

/** Окна и баннеры: убираются и из клона для Readability, и из видимого текста. */
export const JUNK_SELECTOR = 'dialog, [role="dialog"], [role="alertdialog"], [aria-modal="true"]';
const COOKIE_LIKE = /cookie|consent|gdpr|onetrust|didomi|cookiebot|cmp-?banner|privacy-banner/i;
const NEVER_JUNK = new Set(['HTML', 'BODY', 'MAIN', 'ARTICLE']);

const NOT_VISIBLE_SELECTOR = 'nav, footer, aside, [role="navigation"], [hidden], [aria-hidden="true"]';
/** Мусор GitHub рядом с кодом и заголовками: кнопки «копировать» и якоря-ссылки без текста. */
const COPY_JUNK_SELECTOR = 'clipboard-copy, .zeroclipboard-container, .ClipboardButton, .js-clipboard-copy, button[data-snippet-clipboard-copy-content]';
export const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'IFRAME', 'OBJECT', 'EMBED', 'SVG', 'CANVAS', 'VIDEO', 'AUDIO', 'SELECT', 'HEAD', 'LINK', 'META']);
export const BLOCK_TAGS = new Set([
  'ADDRESS', 'ARTICLE', 'BLOCKQUOTE', 'DD', 'DETAILS', 'DIV', 'DL', 'DT', 'FIELDSET', 'FIGCAPTION', 'FIGURE', 'FORM', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
  'HEADER', 'HR', 'LI', 'MAIN', 'OL', 'P', 'PRE', 'SECTION', 'SUMMARY', 'TABLE', 'TBODY', 'THEAD', 'TFOOT', 'TR', 'UL', 'BODY',
]);

/** Похоже на окно или баннер cookies/consent. */
export function isJunk(el: Element): boolean {
  if (NEVER_JUNK.has(el.tagName.toUpperCase())) return false;
  if (el.matches(JUNK_SELECTOR)) return true;
  const id = el.getAttribute('id') ?? '';
  const cls = el.getAttribute('class') ?? '';
  return COOKIE_LIKE.test(id) || COOKIE_LIKE.test(cls);
}

/** Удаляет мусор из документа (только для клона). */
export function removeJunk(doc: Document): void {
  for (const el of [...doc.querySelectorAll('*')]) {
    if (el.isConnected && isJunk(el)) el.remove();
  }
}

export function normalizeText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t ​]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

type View = { getComputedStyle?: (el: Element) => CSSStyleDeclaration };

/** Кнопки копирования GitHub: их текст не должен попадать в сохранённый текст. */
export function isCopyJunk(el: Element): boolean {
  return el.matches(COPY_JUNK_SELECTOR);
}

export function hiddenByStyle(el: Element, view: View | null): boolean {
  const style = view?.getComputedStyle?.(el) ?? null;
  // `display: contents` — своего бокса нет, checkVisibility() даёт false, но дети видимы: проверяем их по отдельности.
  if (style?.display === 'contents') return false;
  const withCheck = el as Element & { checkVisibility?: (o?: object) => boolean };
  if (typeof withCheck.checkVisibility === 'function') {
    try {
      // В jsdom checkVisibility нет; в Firefox — учитывает display/visibility/content-visibility.
      if (!withCheck.checkVisibility({ visibilityProperty: true, contentVisibilityAuto: true })) return true;
    } catch {
      /* старый движок */
    }
  }
  if (!style) return false;
  return style.display === 'none' || style.visibility === 'hidden';
}

export function isBlock(el: Element, view: View | null): boolean {
  if (BLOCK_TAGS.has(el.tagName.toUpperCase())) return true;
  const display = view?.getComputedStyle?.(el).display ?? '';
  return display !== '' && !display.startsWith('inline') && display !== 'contents';
}

export type BlockTextOptions = {
  /** Пропустить элемент вместе с потомками. */
  skip?: (el: Element) => boolean;
  /** Пропускать невидимое (по стилям). */
  visibleOnly?: boolean;
};

/** Текст поддерева с переводами строк у блочных элементов (замена `innerText`, работает и в jsdom). */
export function blockText(root: Element, { skip, visibleOnly = false }: BlockTextOptions = {}): string {
  const view = (root.ownerDocument.defaultView as View | null) ?? null;
  const parts: string[] = [];
  const walk = (node: Node): void => {
    if (node.nodeType === 3) {
      parts.push((node.nodeValue ?? '').replace(/\s+/g, ' '));
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node as Element;
    const tag = el.tagName.toUpperCase();
    if (SKIP_TAGS.has(tag) || isCopyJunk(el)) return;
    if (el !== root && skip?.(el)) return;
    if (visibleOnly && hiddenByStyle(el, view)) return;
    if (tag === 'BR') {
      parts.push('\n');
      return;
    }
    // Ячейки таблицы разделяются пробелом, даже если браузер считает их блочными: строки важнее.
    const cell = tag === 'TD' || tag === 'TH';
    const block = !cell && isBlock(el, view);
    if (block) parts.push('\n');
    for (const child of el.childNodes) walk(child);
    if (block) parts.push('\n');
    else if (cell) parts.push(' ');
  };
  walk(root);
  // Переводы строк исходника уже стали пробелами; блоки разделены одной пустой строкой.
  const text = parts
    .join('')
    .split(/\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .join('\n');
  return normalizeText(text.replace(/\n+/g, '\n\n'));
}

const excludedFromVisible = (el: Element): boolean => el.matches(NOT_VISIBLE_SELECTOR) || isJunk(el);

export function visibleText(doc: Document): string {
  return doc.body ? blockText(doc.body, { skip: excludedFromVisible, visibleOnly: true }) : '';
}
