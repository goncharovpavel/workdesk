import type { RawCard } from '@workdesk/shared';
import { extractCard, reconcileCard } from './card';
import { pageText, type PageText } from './text';

/**
 * Внедряемый скрипт: собирает снимок страницы и возвращает его (страница не меняется).
 * Сборка добавляет в конец вызов `WorkdeskPage.snapshot()`: его значение и есть результат `executeScript`.
 */
export type PageSnapshot = PageText & {
  href: string;
  title: string;
  card: RawCard;
  /** Ошибка разбора, если что-то упало: снимок всё равно возвращается. */
  error: string | null;
};

export function snapshot(): PageSnapshot {
  const href = location.href;
  let card: RawCard = {};
  let error: string | null = null;
  try {
    card = extractCard(document, href);
  } catch (err) {
    error = `card: ${err instanceof Error ? err.message : String(err)}`;
  }
  let text: PageText = { text: '', blocks: null, textSource: 'none', extractor: null, textTruncated: false, discussion: null };
  try {
    text = pageText(document, href);
  } catch (err) {
    error = `${error ? `${error}; ` : ''}text: ${err instanceof Error ? err.message : String(err)}`;
  }
  const { pageTitle, ...rest } = text;
  return { href, title: document.title, card: reconcileCard(card, pageTitle), error, ...rest };
}
