/**
 * Сборка разметки сохранённого текста: тот же обход, что у `blockText` (SKIP_TAGS, skip, visibleOnly),
 * но с типами блоков. Текст остаётся плоским: блоки — только смещения в нём.
 */

import { LIMITS, validateBlocks, type CodeSpan, type TextBlock } from '@workdesk/shared';
import { BLOCK_TAGS, SKIP_TAGS, blockText, hiddenByStyle, isBlock, isCopyJunk, normalizeText, type BlockTextOptions } from './visible-text';

export type BlocksResult = { text: string; blocks: TextBlock[] | null };

type RawType = 'heading' | 'paragraph' | 'item' | 'quote' | 'code';

type RawBlock = {
  type: RawType;
  text: string;
  level?: 2 | 3 | 4;
  ordered?: boolean;
  depth?: 0 | 1 | 2 | 3;
  /** Отрезки `code` в координатах `text` блока. */
  code: CodeSpan[];
};

type View = { getComputedStyle?: (el: Element) => CSSStyleDeclaration };

/** Контейнеры не создают блок сами: их текст и вложенные блоки идут по порядку. */
const CONTAINER_TAGS = new Set([
  'ARTICLE', 'ASIDE', 'BODY', 'DETAILS', 'DIV', 'FIELDSET', 'FIGURE', 'FOOTER', 'FORM', 'HEADER', 'MAIN',
  'NAV', 'SECTION',
]);

const LIST_TAGS = new Set(['UL', 'OL']);
const HEADING_LEVEL: Record<string, 2 | 3 | 4> = { H1: 2, H2: 2, H3: 3, H4: 4, H5: 4, H6: 4 };

function clampDepth(depth: number): 0 | 1 | 2 | 3 {
  return Math.min(3, Math.max(0, depth)) as 0 | 1 | 2 | 3;
}

/** Причина, по которой элемент пропускается: служебный тег, мусор GitHub, невидимость, свой skip. */
function isSkipped(el: Element, view: View | null, options: BlockTextOptions): boolean {
  if (SKIP_TAGS.has(el.tagName.toUpperCase()) || isCopyJunk(el)) return true;
  if (options.skip?.(el)) return true;
  return options.visibleOnly === true && hiddenByStyle(el, view);
}

function blockLike(el: Element, view: View | null): boolean {
  return BLOCK_TAGS.has(el.tagName.toUpperCase()) || isBlock(el, view);
}

/** Текст без служебных потомков из `SKIP_TAGS` (script/style/…): для `pre` и кода в строке. */
function textWithoutSkipped(el: Element): string {
  const parts: string[] = [];
  const walk = (node: Node): void => {
    if (node.nodeType === 3) {
      parts.push(node.nodeValue ?? '');
      return;
    }
    if (node.nodeType !== 1) return;
    const child = node as Element;
    if (SKIP_TAGS.has(child.tagName.toUpperCase()) || isCopyJunk(child)) return;
    if (child.tagName === 'BR') {
      parts.push('\n');
      return;
    }
    for (const item of child.childNodes) walk(item);
  };
  walk(el);
  return parts.join('');
}

/**
 * Текст узлов с маркерами вокруг `code`/`kbd`/`samp`: маркеры переживают схлопывание пробелов,
 * поэтому отрезки кода потом точно находятся в готовом тексте. Нормализация та же, что у `blockText`.
 */
function textWithCodes(
  nodes: readonly Node[],
  options: BlockTextOptions & { exclude?: (el: Element) => boolean; inlineBlocks?: boolean },
): { text: string; code: CodeSpan[] } {
  const breakText = options.inlineBlocks === true ? ' ' : '\n';
  const view = (nodes[0]?.ownerDocument?.defaultView as View | null) ?? null;
  const parts: string[] = [];
  const markerCode: string[] = [];
  const clean = (value: string): string => value.replace(/[\u0001\u0002]/g, '');
  const walk = (node: Node): void => {
    if (node.nodeType === 3) {
      parts.push(clean((node.nodeValue ?? '').replace(/\s+/g, ' ')));
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node as Element;
    const tag = el.tagName.toUpperCase();
    if (isSkipped(el, view, options)) return;
    if (options.exclude?.(el)) return;
    if (tag === 'BR') {
      parts.push(breakText);
      return;
    }
    const cell = tag === 'TD' || tag === 'TH';
    const block = !cell && isBlock(el, view);
    if (block) parts.push(breakText);
    if (tag === 'CODE' || tag === 'KBD' || tag === 'SAMP') {
      const raw = clean(textWithoutSkipped(el).replace(/\r\n?/g, '\n'));
      const code = raw.replace(/\s+/g, ' ').trim();
      // Пробелы по краям `code` остаются снаружи отрезка: `Use<code> git </code>now` → `Use git now`.
      const leading = /^\s/.test(raw);
      const trailing = /\s$/.test(raw);
      if (code === '') {
        if (leading || trailing) parts.push(' ');
      } else {
        if (leading) parts.push(' ');
        parts.push('\u0001', code, '\u0002');
        if (trailing) parts.push(' ');
        markerCode.push(code);
      }
    } else {
      for (const child of el.childNodes) walk(child);
      if (!block && (tag === 'TD' || tag === 'TH')) parts.push(' ');
    }
    if (block) parts.push(breakText);
  };
  for (const node of nodes) walk(node);

  const normalized = parts
    .join('')
    .split(/\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .join('\n');
  const marked = normalizeText(normalized.replace(/\n+/g, '\n\n'));

  // Снимаем маркеры и запоминаем, где оказался каждый отрезок кода.
  let text = '';
  const code: CodeSpan[] = [];
  let open: number | null = null;
  for (const ch of marked) {
    if (ch === '\u0001') {
      open = text.length;
    } else if (ch === '\u0002') {
      if (open !== null && text.length > open) code.push([open, text.length]);
      open = null;
    } else {
      text += ch;
    }
  }
  // Если маркер почему-то остался (текст кода сломался), отрезки не выдумываем.
  return { text, code: markerCode.length === code.length ? code : [] };
}

/** Текст `pre`: переводы строк, отступы и пустые строки внутри сохранены, пустые края убраны. */
export function preText(pre: Element): string {
  const lines = textWithoutSkipped(pre).replace(/\r\n?/g, '\n').split('\n');
  let first = 0;
  let last = lines.length - 1;
  while (first <= last && lines[first]!.trim() === '') first += 1;
  while (last >= first && lines[last]!.trim() === '') last -= 1;
  return first > last ? '' : lines.slice(first, last + 1).join('\n');
}

/** Есть ли внутри блочный потомок: обёртку тогда обходим как контейнер, а не берём абзацем. */
function hasBlockDescendant(el: Element, view: View | null, options: BlockTextOptions): boolean {
  for (const child of el.children) {
    if (isSkipped(child, view, options)) continue;
    if (blockLike(child, view) || hasBlockDescendant(child, view, options)) return true;
  }
  return false;
}

export function blocksText(root: Element, options: BlockTextOptions = {}): BlocksResult {
  const doc = root.ownerDocument;
  const view = (doc.defaultView as View | null) ?? null;
  const raw: RawBlock[] = [];

  const pushText = (type: RawType, nodes: readonly Node[], extra: Partial<RawBlock> = {}, exclude?: (el: Element) => boolean): void => {
    const { text, code } = textWithCodes(nodes, { ...options, exclude });
    if (text === '') return;
    raw.push({ type, text, code, ...extra });
  };

  /** Между элементом и остановкой есть пропускаемый предок (скрытый, мусор, свой skip). */
  const skippedBetween = (el: Element, stop: Element): boolean => {
    let node = el.parentElement;
    while (node !== null && node !== stop) {
      if (isSkipped(node, view, options)) return true;
      node = node.parentElement;
    }
    return false;
  };

  /** Таблица — по блоку на строку; текст строки тот же, что у старого `blockText`: ячейки через пробел. */
  const pushTable = (table: Element, type: 'paragraph' | 'quote'): void => {
    for (const row of table.querySelectorAll('tr')) {
      if (row.closest('table') !== table) continue;
      if (isSkipped(row, view, options) || skippedBetween(row, table)) continue;
      const { text, code } = textWithCodes([row], { ...options, inlineBlocks: true });
      if (text !== '') raw.push({ type, text, code });
    }
  };

  const walkList = (list: Element, depth: number): void => {
    const ordered = list.tagName.toUpperCase() === 'OL';
    for (const child of list.children) {
      if (child.tagName.toUpperCase() === 'LI') pushItem(child, depth, ordered);
      else walkElement(child, 'paragraph');
    }
  };

  const pushItem = (li: Element, depth: number, ordered: boolean): void => {
    const isList = (el: Element): boolean => LIST_TAGS.has(el.tagName.toUpperCase());
    const isPre = (el: Element): boolean => el.tagName.toUpperCase() === 'PRE';
    const exclude = (el: Element): boolean => isList(el) || isPre(el);
    const pushPre = (pre: Element): void => {
      const text = preText(pre);
      if (text !== '') raw.push({ type: 'code', text, code: [] });
    };
    // Прямые дети пункта по порядку: текст до вложенного списка или `pre` — сам пункт, текст после — абзац
    // (так он стоит и в старом тексте; иначе блоки не находятся в нём и пропадают целиком).
    let run: Node[] = [];
    let first = true;
    const flush = (): void => {
      if (run.length === 0) return;
      const before = raw.length;
      if (first) pushText('item', run, { ordered, depth: clampDepth(depth) }, exclude);
      else pushText('paragraph', run, {}, exclude);
      if (raw.length > before) first = false;
      run = [];
    };
    const wrapped: Element[] = [];
    for (const child of li.childNodes) {
      if (child.nodeType === 3) {
        run.push(child);
        continue;
      }
      if (child.nodeType !== 1) continue;
      const el = child as Element;
      if (isSkipped(el, view, options)) continue;
      if (isList(el)) {
        flush();
        first = false;
        walkList(el, depth + 1);
      } else if (isPre(el)) {
        flush();
        first = false;
        pushPre(el);
      } else {
        run.push(el);
        wrapped.push(el);
      }
    }
    flush();
    // Код и вложенные списки внутри обёрток пункта (div > ul и т. п.) — после текста пункта, как раньше.
    for (const wrapper of wrapped) {
      for (const pre of wrapper.querySelectorAll('pre')) {
        if (pre.closest('li') !== li) continue;
        if (isSkipped(pre, view, options) || skippedBetween(pre, li)) continue;
        pushPre(pre);
      }
      for (const nested of wrapper.querySelectorAll('ul, ol')) {
        if (nested.closest('li') !== li) continue;
        if (isSkipped(nested, view, options) || skippedBetween(nested, li)) continue;
        walkList(nested, depth + 1);
      }
    }
  };

  const walkElement = (el: Element, defaultType: 'paragraph' | 'quote'): void => {
    if (isSkipped(el, view, options)) return;
    const tag = el.tagName.toUpperCase();
    if (tag === 'PRE') {
      const text = preText(el);
      if (text !== '') raw.push({ type: 'code', text, code: [] });
      return;
    }
    const heading = HEADING_LEVEL[tag];
    if (heading !== undefined) {
      pushText('heading', [el], { level: heading });
      return;
    }
    if (LIST_TAGS.has(tag)) {
      walkList(el, 0);
      return;
    }
    if (tag === 'LI') {
      pushItem(el, 0, false);
      return;
    }
    if (tag === 'BLOCKQUOTE') {
      walkChildren(el, 'quote');
      return;
    }
    if (tag === 'TABLE') {
      pushTable(el, defaultType);
      return;
    }
    if (CONTAINER_TAGS.has(tag)) {
      walkChildren(el, defaultType);
      return;
    }
    if (tag === 'HR') return;
    // Неизвестная обёртка (markdown-accessiblity-table, dl/dd, td, кастомный элемент) с блочными потомками —
    // контейнер, а не один абзац: иначе внутри теряются pre, заголовки, списки и таблицы.
    if (hasBlockDescendant(el, view, options)) {
      walkChildren(el, defaultType);
      return;
    }
    pushText(defaultType, [el]);
  };

  /** Дети контейнера: подряд идущий строчный текст — абзац, блочные дети — свои блоки. */
  const walkChildren = (el: Element, defaultType: 'paragraph' | 'quote'): void => {
    let run: Node[] = [];
    const flush = (): void => {
      if (run.length > 0) pushText(defaultType, run);
      run = [];
    };
    for (const child of el.childNodes) {
      if (child.nodeType === 3) {
        run.push(child);
        continue;
      }
      if (child.nodeType !== 1) continue;
      const childEl = child as Element;
      if (isSkipped(childEl, view, options)) continue;
      if (blockLike(childEl, view)) {
        flush();
        walkElement(childEl, defaultType);
      } else if (hasBlockDescendant(childEl, view, options)) {
        // Строчная на вид обёртка с блочным потомком: спускаемся, чтобы не склеить его в текст.
        flush();
        walkChildren(childEl, defaultType);
      } else {
        run.push(child);
      }
    }
    flush();
  };

  walkChildren(root, 'paragraph');

  if (raw.length === 0) return { text: '', blocks: [] };

  // Без `pre` текст обязан побайтно совпасть со старым blockText: берём его и находим в нём блоки.
  const hasPre = raw.some((block) => block.type === 'code');
  let text = '';
  let starts: number[] = [];
  if (!hasPre) {
    const old = blockText(root, options);
    let cursor = 0;
    starts = [];
    for (const block of raw) {
      const at = old.indexOf(block.text, cursor);
      if (at < 0) {
        // Разметка не сходится со старым текстом — не выдумываем новый: отдаём прежний текст без блоков.
        return { text: old, blocks: null };
      }
      starts.push(at);
      cursor = at + block.text.length;
    }
    text = old;
  } else {
    // Страница с `pre`: собираем из блоков, сохраняя код как есть.
    const parts: string[] = [];
    starts = [];
    let cursor = 0;
    for (const block of raw) {
      if (parts.length > 0) cursor += 2; // разделитель \n\n
      parts.push(block.text);
      starts.push(cursor);
      cursor += block.text.length;
    }
    text = parts.join('\n\n');
  }

  const totalCode = raw.reduce((sum, block) => sum + block.code.length, 0);
  const tooMany =
    raw.length > LIMITS.blocks || raw.some((block) => block.code.length > LIMITS.blockCode) || totalCode > LIMITS.codeSpans;
  const blocks: TextBlock[] = [];
  if (!tooMany) {
    for (let i = 0; i < raw.length; i += 1) {
      const block = raw[i]!;
      const start = starts[i]!;
      const end = start + block.text.length;
      if (block.type !== 'heading' && block.type !== 'code' && block.code.length > 0) {
        blocks.push({
          type: block.type,
          start,
          end,
          ...(block.type === 'item' ? { ordered: block.ordered === true, depth: clampDepth(block.depth ?? 0) } : {}),
          code: block.code.map(([a, b]) => [a + start, b + start] as CodeSpan),
        } as TextBlock);
      } else if (block.type === 'heading') {
        blocks.push({ type: 'heading', start, end, level: block.level ?? 2 });
      } else if (block.type === 'code') {
        blocks.push({ type: 'code', start, end });
      } else if (block.type === 'item') {
        blocks.push({ type: 'item', start, end, ordered: block.ordered === true, depth: clampDepth(block.depth ?? 0) });
      } else {
        blocks.push({ type: block.type, start, end });
      }
    }
  }

  const checked = tooMany ? null : validateBlocks(blocks, text);
  return { text, blocks: checked?.ok ? checked.value : null };
}
