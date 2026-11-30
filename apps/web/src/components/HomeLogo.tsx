import type { MouseEvent } from 'react';
import { m } from '../i18n';
import { navigate } from '../router';

/**
 * Логотип «Workdesk» на всех страницах: обычная ссылка на чистую главную.
 * Средняя кнопка и клики с модификаторами остаются поведением браузера (как у `Link`).
 */
export function HomeLogo({ onHome }: { onHome?: () => void }) {
  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    if (onHome) onHome();
    else navigate('/');
  };
  return (
    <a href="/" className="logo-link" title={m().common.toHome} onClick={onClick}>
      <img src="/favicon.svg" alt="" className="logo-icon" width="24" height="24" />
      Workdesk
    </a>
  );
}

/** Логотип главной — заголовок страницы: `h1.logo > a.logo-link`. */
export function HomeLogoTitle({ onHome }: { onHome?: () => void }) {
  return (
    <h1 className="logo">
      <HomeLogo onHome={onHome} />
    </h1>
  );
}
