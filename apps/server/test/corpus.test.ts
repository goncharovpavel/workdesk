import { describe, expect, it } from 'vitest';
import { redditJsonToText } from '../scripts/lib/corpus';

const t1 = (body: string, replies: unknown = '') => ({ kind: 't1', data: { body, replies } });
const listing = (children: unknown[]) => ({ kind: 'Listing', data: { children } });

describe('redditJsonToText', () => {
  it('заголовок, текст поста и все комментарии, включая вложенные', () => {
    const json = [
      listing([{ kind: 't3', data: { title: 'Заголовок', selftext: 'Текст поста' } }]),
      listing([t1('первый', listing([t1('вложенный'), { kind: 'more', data: { count: 3, children: ['x'] } }])), t1('второй')]),
    ];
    const result = redditJsonToText(json);
    expect(result?.comments).toBe(3);
    expect(result?.text).toBe('Заголовок\n\nТекст поста\n\nпервый\n\nвложенный\n\nвторой');
  });

  it('пост без текста, комментарии пустые', () => {
    expect(redditJsonToText([listing([{ kind: 't3', data: { title: 'Только заголовок', selftext: '' } }]), listing([])])).toEqual({
      text: 'Только заголовок',
      comments: 0,
    });
  });

  it('не тред — null', () => {
    expect(redditJsonToText({ error: 403 })).toBeNull();
    expect(redditJsonToText([])).toBeNull();
  });
});
