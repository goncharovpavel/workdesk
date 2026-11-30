import { describe, expect, it } from 'vitest';
import { normalizeCard } from '@workdesk/shared';
import { extractCard, jsonLdNodes, pickPageEntity, reconcileCard } from '../src/page/card';
import { htmlDoc, loadDoc } from './helpers';

const ld = (...blocks: string[]): string => blocks.map((b) => `<script type="application/ld+json">${b}</script>`).join('');

describe('карточка: фикстура статьи', () => {
  const url = 'https://fixtures.test/blog/article.html';
  const card = normalizeCard(extractCard(loadDoc('article.html', url), url), url);

  it('OG главнее Twitter, JSON-LD и meta description; при повторе берётся первое', () => {
    expect(card.title).toBe('Кеширование ответов: как не потерять свежесть');
    expect(card.description).toBe('Разбираем заголовки Cache-Control, ETag и устаревание данных на практике.');
    expect(card.pageType).toBe('article');
  });

  it('og:* читается и из name', () => {
    expect(card.siteName).toBe('Заметки разработчика');
  });

  it('дата и относительный og:image', () => {
    expect(card.publishedAt).toBe('2026-03-01T07:00:00.000Z');
    expect(card.imageUrl).toBe('https://fixtures.test/img/cover.png');
  });

  it('заголовок вкладки в карточку не подмешивается', () => {
    const doc = loadDoc('meta-only.html');
    const c = normalizeCard(extractCard(doc, doc.URL), doc.URL);
    expect(c.title).toBeNull();
    expect(c.description).toBe('A page that has nothing but a title tag and a meta description.');
    expect(c.siteName).toBeNull();
  });
});

describe('карточка: порядок источников', () => {
  it('Twitter — из name, а не из property', () => {
    const doc = htmlDoc('<head><meta property="twitter:title" content="из property"><meta name="twitter:title" content="из name"><meta name="twitter:image" content="/tw.png"></head>');
    const c = extractCard(doc, doc.URL);
    expect(c.title).toBe('из name');
    expect(c.imageUrl).toBe('/tw.png');
  });

  it('Twitter → JSON-LD → meta description', () => {
    const doc = htmlDoc(`<head><meta name="description" content="meta"><meta name="twitter:description" content="tw">${ld('{"@type":"Article","description":"ld"}')}</head>`);
    expect(extractCard(doc, doc.URL).description).toBe('tw');
    const doc2 = htmlDoc(`<head><meta name="description" content="meta">${ld('{"@type":"Article","description":"ld"}')}</head>`);
    expect(extractCard(doc2, doc2.URL).description).toBe('ld');
    const doc3 = htmlDoc('<head><meta name="description" content="meta"></head>');
    expect(extractCard(doc3, doc3.URL).description).toBe('meta');
  });

  it('og:image → og:image:url → og:image:secure_url → twitter:image → JSON-LD image', () => {
    const doc = htmlDoc('<head><meta property="og:image:secure_url" content="https://e/s.png"><meta property="og:image:url" content="https://e/u.png"></head>');
    expect(extractCard(doc, doc.URL).imageUrl).toBe('https://e/u.png');
    const doc2 = htmlDoc(`<head>${ld('{"@type":"Article","headline":"h","image":"https://e/str.png"}')}</head>`);
    expect(extractCard(doc2, doc2.URL).imageUrl).toBe('https://e/str.png');
    const doc3 = htmlDoc(`<head>${ld('{"@type":"Article","headline":"h","image":{"url":"https://e/obj.png"}}')}</head>`);
    expect(extractCard(doc3, doc3.URL).imageUrl).toBe('https://e/obj.png');
  });

  it('пустой content пропускается', () => {
    const doc = htmlDoc('<head><meta property="og:title" content="  "><meta property="og:title" content="второй"></head>');
    expect(extractCard(doc, doc.URL).title).toBe('второй');
  });
});

describe('карточка: JSON-LD', () => {
  it('несколько блоков, массивы, @graph; битый блок пропускается', () => {
    const doc = htmlDoc(`<head>${ld('[{"@type":"Person","name":"A"},{"@type":"Thing","name":"B"}]', '{не json', '{"@graph":[{"@type":"WebSite","name":"Сайт"},{"@type":"NewsArticle","headline":"Новость"}]}')}</head>`);
    expect(jsonLdNodes(doc).map((n) => n.name ?? n.headline)).toEqual(['A', 'B', 'Сайт', 'Новость']);
    const c = extractCard(doc, doc.URL);
    expect(c.title).toBe('Новость');
    expect(c.pageType).toBe('NewsArticle');
    expect(c.siteName).toBe('Сайт');
  });

  it('блок больше 1 МБ пропускается', () => {
    const big = `{"@type":"Article","headline":"большой","x":"${'a'.repeat(1_000_001)}"}`;
    const doc = htmlDoc(`<head>${ld(big)}</head>`);
    expect(jsonLdNodes(doc)).toEqual([]);
  });

  it('сущность: сначала совпадение адреса, потом тип статьи, потом первый с name', () => {
    const page = 'https://example.com/post/1';
    const nodes = [
      { '@type': 'Article', headline: 'Чужая статья', url: 'https://example.com/post/2' },
      { '@type': 'Thing', name: 'Эта страница', mainEntityOfPage: { '@id': 'https://example.com/post/1/' } },
    ];
    expect(pickPageEntity(nodes, page)?.name).toBe('Эта страница');
    expect(pickPageEntity([{ '@type': 'Thing', name: 'X' }, { '@type': ['Product', 'Thing'], name: 'Товар' }], page)?.name).toBe('Товар');
    expect(pickPageEntity([{ '@type': 'Organization' }, { '@type': 'Thing', name: 'Первый с name' }], page)?.name).toBe('Первый с name');
    expect(pickPageEntity([], page)).toBeNull();
  });

  it('@type массивом: берётся первый; siteName из publisher.name раньше WebSite.name', () => {
    const doc = htmlDoc(`<head>${ld('{"@type":"WebSite","name":"Сайт"}', '{"@type":["BlogPosting","Article"],"headline":"Пост","publisher":{"name":"Издатель"},"datePublished":"2025-01-02"}')}</head>`);
    const c = extractCard(doc, doc.URL);
    expect(c.pageType).toBe('BlogPosting');
    expect(c.siteName).toBe('Издатель');
    expect(c.publishedAt).toBe('2025-01-02');
  });
});

describe('карточка: сверка с заголовком страницы', () => {
  const stale = { title: 'reddit', description: 'Reddit is where millions of people gather', siteName: 'Reddit', pageType: 'website', publishedAt: null, imageUrl: 'https://www.redditstatic.com/x.png' };

  it('устаревшая карточка из <head> (переход внутри Reddit): заголовок поста, остальное отброшено, имя сайта осталось', () => {
    expect(reconcileCard(stale, 'A short pixel-art incremental game')).toEqual({
      title: 'A short pixel-art incremental game',
      description: null,
      siteName: 'Reddit',
      pageType: null,
      publishedAt: null,
      imageUrl: null,
    });
  });

  it('совпадает (без учёта регистра и пробелов) или заголовка нет — карточка как есть', () => {
    const fresh = { ...stale, title: 'Which tiny  habit saved you' };
    expect(reconcileCard(fresh, 'which tiny habit saved you')).toBe(fresh);
    expect(reconcileCard(stale, null)).toBe(stale);
    expect(reconcileCard(stale, '  ')).toBe(stale);
  });

  it('пустая карточка получает заголовок поста', () => {
    expect(reconcileCard({}, 'Пост')).toMatchObject({ title: 'Пост', siteName: null });
  });
});
