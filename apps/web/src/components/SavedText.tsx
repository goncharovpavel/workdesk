import { useEffect, useRef, useState, type ReactNode } from 'react';
import { validateBlocks, type CodeSpan, type TextBlock } from '@workdesk/shared';
import { paragraphs } from '../format';
import { m } from '../i18n';

/**
 * Сохранённый текст карточки: блоки разметки из плагина или обычные абзацы старой записи.
 * Только React-элементы, без HTML из страницы.
 */

type ParagraphBlock = Extract<TextBlock, { type: 'paragraph' }>;
type QuoteBlock = Extract<TextBlock, { type: 'quote' }>;
type ItemBlock = Extract<TextBlock, { type: 'item' }>;

/** Текст с отрезками кода: только текст и `<code>`, без ссылок и картинок. */
function Inline({ text, code }: { text: string; code?: CodeSpan[] }) {
  if (!code || code.length === 0) return <>{text}</>;
  const parts: ReactNode[] = [];
  let pos = 0;
  for (const [start, end] of code) {
    if (start < pos || end > text.length || start >= end) continue;
    if (start > pos) parts.push(text.slice(pos, start));
    parts.push(<code key={start}>{text.slice(start, end)}</code>);
    pos = end;
  }
  if (pos < text.length) parts.push(text.slice(pos));
  return <>{parts}</>;
}

async function copyToClipboard(value: string): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value);
      return;
    } catch {
      /* ниже — запасной путь без разрешения буфера */
    }
  }
  if (typeof document === 'undefined') throw new Error('no clipboard');
  const area = document.createElement('textarea');
  area.value = value;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.append(area);
  area.select();
  const ok = typeof document.execCommand === 'function' && document.execCommand('copy');
  area.remove();
  if (!ok) throw new Error('copy failed');
}

function CodeBlock({ code }: { code: string }) {
  const [state, setState] = useState<'idle' | 'done' | 'error'>('idle');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (timer.current !== null) clearTimeout(timer.current);
  }, []);

  const onCopy = () => {
    void copyToClipboard(code)
      .then(() => setState('done'))
      .catch(() => setState('error'))
      .finally(() => {
        if (timer.current !== null) clearTimeout(timer.current);
        timer.current = setTimeout(() => setState('idle'), 2000);
      });
  };

  const label = state === 'done' ? m().copy.done : state === 'error' ? m().copy.error : m().copy.idle;
  return (
    <div className="code-block">
      <div className="code-actions">
        <button type="button" className="code-copy" onClick={onCopy}>
          {label}
        </button>
      </div>
      <pre>
        <code>{code}</code>
      </pre>
    </div>
  );
}

type Placed<T> = T & { text: string; localCode?: CodeSpan[] };
type ListEntry = { block: Placed<ItemBlock>; children: ListTree[] };
type ListTree = { ordered: boolean; entries: ListEntry[] };

/** Подряд идущие пункты → вложенные ul/ol по depth; номера ol — по порядку. */
function buildLists(items: Placed<ItemBlock>[]): ListTree[] {
  const roots: ListTree[] = [];
  const stack: ListTree[] = [];
  for (const block of items) {
    const depth = block.depth;
    while (stack.length > depth + 1) stack.pop();
    let list = stack[depth];
    if (!list || list.ordered !== block.ordered) {
      list = { ordered: block.ordered, entries: [] };
      stack.length = depth;
      const parent = stack[depth - 1];
      const parentEntry = parent?.entries[parent.entries.length - 1];
      if (depth === 0 || !parentEntry) roots.push(list);
      else parentEntry.children.push(list);
      stack[depth] = list;
    }
    list.entries.push({ block, children: [] });
  }
  return roots;
}

function renderLists(lists: ListTree[], keyPrefix = 'list'): ReactNode[] {
  return lists.map((list, index) => {
    const Tag = list.ordered ? 'ol' : 'ul';
    return (
      <Tag key={`${keyPrefix}-${index}`}>
        {list.entries.map((entry, itemIndex) => (
          <li className={entry.block.text.includes('\n') ? 'block-multiline' : undefined} key={`${keyPrefix}-${index}-${itemIndex}`}>
            <Inline text={entry.block.text} code={entry.block.localCode} />
            {entry.children.length > 0 ? renderLists(entry.children, `${keyPrefix}-${index}-${itemIndex}`) : null}
          </li>
        ))}
      </Tag>
    );
  });
}

/** Отрезки `code` из координат текста — в координаты текста блока. */
function localCode(block: { start: number; code?: CodeSpan[] }): CodeSpan[] | undefined {
  return block.code?.map(([start, end]) => [start - block.start, end - block.start] as CodeSpan);
}

/** В блоке несколько абзацев — не склеивать их: `white-space: pre-line`. */
const blockClass = (text: string): string => (text.includes('\n') ? 'block-p block-multiline' : 'block-p');

/** Между блоками группы есть настоящий текст (не только пробелы/переводы строк) — группа кончается. */
const cleanGap = (text: string, from: number, to: number): boolean => text.slice(from, to).trim() === '';

function Blocks({ blocks, text }: { blocks: TextBlock[]; text: string }) {
  const out: ReactNode[] = [];
  let i = 0;
  let gap = 0;
  const addGap = (end: number): void => {
    if (end <= gap) return;
    const chunk = text.slice(gap, end);
    paragraphs(chunk).forEach((p, n) => out.push(<p className={blockClass(p)} key={`gap-${gap}-${n}`}>{p}</p>));
  };

  while (i < blocks.length) {
    const block = blocks[i]!;
    addGap(block.start);
    if (block.type === 'heading') {
      const Tag = block.level === 2 ? 'h2' : block.level === 3 ? 'h3' : 'h4';
      out.push(<Tag key={`b-${i}`}>{text.slice(block.start, block.end)}</Tag>);
      i += 1;
    } else if (block.type === 'code') {
      out.push(<CodeBlock key={`b-${i}`} code={text.slice(block.start, block.end)} />);
      i += 1;
    } else if (block.type === 'item') {
      const items: Placed<ItemBlock>[] = [];
      let end = block.end;
      while (i < blocks.length && blocks[i]!.type === 'item' && cleanGap(text, end, blocks[i]!.start)) {
        const item = blocks[i] as ItemBlock;
        items.push({ ...item, text: text.slice(item.start, item.end), localCode: localCode(item) });
        end = item.end;
        i += 1;
      }
      out.push(...renderLists(buildLists(items), `items-${block.start}`));
    } else if (block.type === 'quote') {
      const quotes: Placed<QuoteBlock>[] = [];
      let end = block.end;
      while (i < blocks.length && blocks[i]!.type === 'quote' && cleanGap(text, end, blocks[i]!.start)) {
        const quote = blocks[i] as QuoteBlock;
        quotes.push({ ...quote, text: text.slice(quote.start, quote.end), localCode: localCode(quote) });
        end = quote.end;
        i += 1;
      }
      out.push(
        <blockquote key={`quote-${block.start}`}>
          {quotes.map((quote, n) => (
            <p className={blockClass(quote.text)} key={n}>
              <Inline text={quote.text} code={quote.localCode} />
            </p>
          ))}
        </blockquote>,
      );
    } else {
      const paragraph = block as ParagraphBlock;
      const value = text.slice(paragraph.start, paragraph.end);
      out.push(
        <p className={blockClass(value)} key={`b-${i}`}>
          <Inline text={value} code={localCode(paragraph)} />
        </p>,
      );
      i += 1;
    }
    gap = blocks[i - 1]!.end;
  }
  addGap(text.length);
  return <>{out}</>;
}

export function SavedText({ text, blocks }: { text: string; blocks: TextBlock[] | null }) {
  if (text !== '' && blocks !== null && blocks.length > 0) {
    const checked = validateBlocks(blocks, text);
    if (checked.ok) return <Blocks blocks={checked.value} text={text} />;
  }
  return (
    <>
      {paragraphs(text).map((p, i) => (
        <p key={i}>{p}</p>
      ))}
    </>
  );
}
