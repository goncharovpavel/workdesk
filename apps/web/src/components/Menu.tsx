import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { m } from '../i18n';

/** Меню «⋯» для карточки и заметки: Esc, клик снаружи, стрелки и Enter. */

export type MenuItem = { label: string; onSelect(): void; disabled?: boolean; danger?: boolean };

export function Menu({ items, label = m().common.more }: { items: MenuItem[]; label?: string }) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);

  const close = (focusToggle = false) => {
    setOpen(false);
    if (focusToggle) root.current?.querySelector<HTMLButtonElement>('.menu-toggle')?.focus();
  };

  useEffect(() => {
    if (!open) return;
    setActive(0);
    const onDown = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close(true);
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  useEffect(() => {
    if (open) buttons.current[active]?.focus();
  }, [open, active]);

  const choose = (item: MenuItem) => {
    if (item.disabled) return;
    close();
    item.onSelect();
  };

  const onMenuKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const enabled = items.map((item, i) => ({ item, i })).filter(({ item }) => !item.disabled);
    if (enabled.length === 0) return;
    const at = enabled.findIndex(({ i }) => i === active);
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActive(enabled[(at + 1) % enabled.length]!.i);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActive(enabled[(at - 1 + enabled.length) % enabled.length]!.i);
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      const item = items[active];
      if (item) choose(item);
    }
  };

  return (
    <div className="menu" ref={root}>
      <button
        type="button"
        className="menu-toggle"
        aria-haspopup="menu"
        aria-label={label}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown') {
            event.preventDefault();
            setOpen(true);
          }
        }}
      >
        ⋯
      </button>
      {open ? (
        <div className="menu-popup" role="menu" onKeyDown={onMenuKey}>
          {items.map((item, i) => (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              ref={(el) => {
                buttons.current[i] = el;
              }}
              className={item.danger ? 'menu-item danger' : 'menu-item'}
              disabled={item.disabled}
              tabIndex={i === active ? 0 : -1}
              onMouseEnter={() => setActive(i)}
              onClick={() => choose(item)}
            >
              {item.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
