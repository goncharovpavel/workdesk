import { m } from '../i18n';
import { MENU_REMEMBER_SELECTION } from './selection';

/** Пункты меню правой кнопки. Создаются при установке и запуске браузера и заново — при смене языка. */

export const MENU_SAVE_PAGE = 'save-page';

export type MenuItem = { id: string; title: string; contexts: browser.menus.ContextType[] };

export const menuItems = (): readonly MenuItem[] => [
  { id: MENU_SAVE_PAGE, title: m().menus.savePage, contexts: ['page', 'selection'] },
  { id: MENU_REMEMBER_SELECTION, title: m().menus.rememberSelection, contexts: ['selection'] },
];
