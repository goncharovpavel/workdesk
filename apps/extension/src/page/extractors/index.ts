import type { Discussion } from '@workdesk/shared';
import { redditNew } from './reddit-new';
import { redditOld } from './reddit-old';

/** Экстрактор сайта: свой текст для страниц, где Readability берёт не то (баннер cookies и т. п.). */
/** `title` — заголовок со страницы (поста): по нему сверяется карточка из `<head>`, которая на сайтах-приложениях устаревает. */
export type ExtractorResult = { text: string; discussion: Discussion | null; title?: string | null };

export type Extractor = {
  name: string;
  /** Адрес страницы: хост и путь (на одном хосте бывают разные виды страниц). */
  matches(url: URL): boolean;
  /** null — разметка не та (например, не тред или другой дизайн), пробуется следующий экстрактор. */
  extract(doc: Document): ExtractorResult | null;
};

/** По порядку: побеждает первый, кто вернул не null. Оба Reddit — на любом хосте Reddit, выбор по разметке. */
const REGISTRY: Extractor[] = [redditNew, redditOld];

export function extractorsFor(url: URL): Extractor[] {
  return REGISTRY.filter((e) => e.matches(url));
}

/** Первый подходящий по адресу (для отчётов и тестов). */
export function extractorFor(url: URL): Extractor | null {
  return extractorsFor(url)[0] ?? null;
}
