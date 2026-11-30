import { describe, expect, it } from 'vitest';
import type { FeedResponse, ListItem } from '@workdesk/shared';
import { appendMore, homeReset, type FeedKey } from '../src/search-state';

const item = (id: string): ListItem => ({
  id,
  kind: 'bookmark',
  private: false,
  noteSource: null,
  url: `https://example.com/${id}`,
  host: 'example.com',
  type: 'article',
  title: id,
  siteName: null,
  description: null,
  summary: null,
  tags: [],
  processing: 'done',
  createdAt: '2026-03-01T12:00:00.000Z',
  capturedAt: null,
  thumbUrl: null,
  cardOnly: false,
  textTruncated: false,
  discussion: null,
  why: null,
  readLater: false,
});

describe('подгрузка ленты', () => {
  const state = { items: [item('a')], nextCursor: 'cursor-1' };
  const response: FeedResponse = { items: [item('b')], nextCursor: 'cursor-2' };
  const requested: FeedKey = { query: '', filter: 'all', generation: 1 };

  it('ответ на актуальный запрос дописывается', () => {
    expect(appendMore(state, response, requested, { ...requested })).toEqual({ items: [state.items[0], response.items[0]], nextCursor: 'cursor-2' });
  });

  it('после смены фильтра или запроса старый ответ не дописывается', () => {
    expect(appendMore(state, response, requested, { ...requested, filter: 'article' })).toBe(state);
    expect(appendMore(state, response, requested, { ...requested, query: 'чайник' })).toBe(state);
    expect(appendMore(state, response, requested, { ...requested, generation: 2 })).toBe(state);
  });
});

describe('клик по логотипу главной', () => {
  it('сбрасывает запрос, фильтр и выбранную запись', () => {
    expect(homeReset()).toEqual({ query: '', filter: 'all', selected: null });
  });
});
