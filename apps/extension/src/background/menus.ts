import { MENU_REMEMBER_SELECTION, MENU_REMEMBER_SELECTION_TITLE } from './selection';

/** Пункты меню правой кнопки. Создаются при установке и запуске браузера. */

export const MENU_SAVE_PAGE = 'save-page';

export type MenuItem = { id: string; title: string; contexts: browser.menus.ContextType[] };

export const MENU_ITEMS: readonly MenuItem[] = [
  { id: MENU_SAVE_PAGE, title: 'Сохранить страницу в Workdesk', contexts: ['page', 'selection'] },
  { id: MENU_REMEMBER_SELECTION, title: MENU_REMEMBER_SELECTION_TITLE, contexts: ['selection'] },
];
