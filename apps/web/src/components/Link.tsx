import { useEffect, type MouseEvent, type ReactNode } from 'react';
import { m } from '../i18n';
import { escapeBack } from '../keys';
import { goBack, navigate, searchPath } from '../router';

/** Ссылка внутри приложения: без перезагрузки страницы. */
export function Link({ to, children, className, title, dataN }: { to: string; children: ReactNode; className?: string; title?: string; dataN?: number }) {
  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    navigate(to);
  };
  return (
    <a href={to} onClick={onClick} className={className} title={title} data-n={dataN}>
      {children}
    </a>
  );
}

/**
 * «← Назад» на карточке, в заметке и настройках: обычный клик возвращает туда, откуда пришли,
 * а средняя кнопка и «открыть в новой вкладке» ведут на поиск, как раньше.
 */
export function BackLink() {
  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    goBack();
  };
  return (
    <a href={searchPath()} className="back" onClick={onClick}>
      {m().common.back}
    </a>
  );
}

/** Esc на странице: назад, если фокус не в поле, меню закрыто и миниатюра не раскрыта. */
export function useEscapeBack(dialogOpen = false): void {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const element = document.activeElement;
      const inInput = Boolean(element instanceof Element && (element.matches('input, textarea, select') || (element as HTMLElement).isContentEditable));
      const menuOpen = Boolean(document.querySelector('.menu-popup'));
      if (!escapeBack(event, { inInput, menuOpen, dialogOpen })) return;
      event.preventDefault();
      goBack();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [dialogOpen]);
}
