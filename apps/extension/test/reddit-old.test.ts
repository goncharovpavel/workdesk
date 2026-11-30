import { describe, expect, it } from 'vitest';
import { extractorsFor } from '../src/page/extractors/index';
import { extractRedditOld } from '../src/page/extractors/reddit-old';
import { pageText } from '../src/page/text';
import { htmlDoc, loadDoc } from './helpers';

const THREAD = 'https://old.reddit.com/r/AskReddit/comments/1abcde/whats_a_cheap_habit/';
const SUBREDDIT = 'https://old.reddit.com/r/AskReddit/';

describe('reddit-old на фикстуре треда', () => {
  const doc = loadDoc('reddit-old-thread.html', THREAD);
  const r = extractRedditOld(doc)!;
  const blocks = r.text.split('\n\n');

  it('N из M: M из data-comments-count, N — загруженные без удалённых', () => {
    expect(r.discussion).toEqual({ savedComments: 9, totalComments: 4327 });
  });

  it('заголовок и тело поста первыми', () => {
    expect(blocks[0]).toBe("What's a cheap habit you tried once and kept forever?");
    expect(blocks[1]).toMatch(/^Looking for small frugal habits/);
  });

  it('вложенные — по одному разу, без текста ответов в родителе', () => {
    for (const phrase of ['store brand of almost everything', 'store brand bran flakes', 'Refilling a water bottle', 'next to the keys']) {
      expect(r.text.split(phrase)).toHaveLength(2);
    }
    const parent = blocks.find((b) => b.includes('store brand of almost everything'))!;
    expect(parent).not.toContain('bran flakes');
    // Порядок как на странице: родитель, затем ответы.
    expect(r.text.indexOf('store brand of almost')).toBeLessThan(r.text.indexOf('bran flakes'));
  });

  it('удалённый и [removed] пропущены, ответ удалённому взят', () => {
    expect(r.text).not.toContain('[deleted]');
    expect(r.text).not.toContain('[removed]');
    expect(r.text).toContain('meal prepping on Sunday');
  });

  it('свёрнутый по рейтингу взят; «load more comments», форма ответа, боковая панель — нет', () => {
    expect(r.text).toContain('Cancelling every subscription');
    expect(r.text).not.toContain('load more comments');
    expect(r.text).not.toContain('Draft text in the reply box');
    expect(r.text).not.toContain('thought-provoking');
    expect(r.text).not.toMatch(/permalink|reply|points/);
  });

  it('абзацы и списки комментария сохраняются', () => {
    expect(r.text).toContain('Library card. Books, audiobooks, even a museum pass in my city.\n');
    expect(r.text).toContain('ebooks through the app');
  });

  it('через pageText: источник extractor, reddit-old (reddit-new вернул null)', () => {
    const t = pageText(doc, THREAD);
    expect(t).toMatchObject({ textSource: 'extractor', extractor: 'reddit-old', discussion: { savedComments: 9, totalComments: 4327 } });
  });

  it('www.reddit.com со старым дизайном — тоже reddit-old (выбор по разметке)', () => {
    const www = 'https://www.reddit.com/r/AskReddit/comments/1abcde/whats_a_cheap_habit/';
    expect(pageText(loadDoc('reddit-old-thread.html', www), www).extractor).toBe('reddit-old');
  });
});

describe('reddit-old: M и пустой тред', () => {
  const thread = (post: string, area: string) =>
    htmlDoc(`<div id="siteTable">${post}</div><div class="commentarea">${area}</div>`, THREAD);
  const post = (attrs = '') => `<div class="thing link" data-fullname="t3_x" ${attrs}><div class="entry"><p class="title"><a class="title">Пост без комментариев</a></p></div></div>`;

  it('пост без комментариев сохраняется: savedComments 0', () => {
    const r = extractRedditOld(thread(post('data-comments-count="0"'), '<div class="panestack-title"><span class="title">no comments (yet)</span></div>'));
    expect(r).toEqual({ text: 'Пост без комментариев', discussion: { savedComments: 0, totalComments: 0 }, title: 'Пост без комментариев' });
  });

  it('без data-comments-count — из заголовка блока; «top 200» — не всего', () => {
    expect(extractRedditOld(thread(post(), '<div class="panestack-title"><span class="title">all 1,470 comments</span></div>'))?.discussion?.totalComments).toBe(1470);
    expect(extractRedditOld(thread(post(), '<div class="panestack-title"><span class="title">top 200 comments</span> <a>show all 4327</a></div>'))?.discussion?.totalComments).toBe(4327);
    expect(extractRedditOld(thread(post(), '<div class="panestack-title"><span class="title">top 200 comments</span></div>'))?.discussion?.totalComments).toBeNull();
    expect(extractRedditOld(thread(post(), ''))?.discussion?.totalComments).toBeNull();
  });

  it('один и тот же data-fullname — один раз', () => {
    const c = '<div class="thing comment" data-fullname="t1_a"><div class="entry"><div class="usertext-body"><div class="md"><p>один</p></div></div></div></div>';
    expect(extractRedditOld(thread(post(), c + c))?.discussion?.savedComments).toBe(1);
  });
});

describe('сабреддит и реестр', () => {
  it('лента сабреддита: экстрактор не выбран, общий путь', () => {
    expect(extractorsFor(new URL(SUBREDDIT))).toEqual([]);
    const doc = loadDoc('reddit-old-subreddit.html', SUBREDDIT);
    // Даже на адресе треда разметка ленты (без .commentarea) не даёт результата.
    expect(extractRedditOld(doc)).toBeNull();
    const t = pageText(doc, SUBREDDIT);
    expect(t.extractor).toBeNull();
    expect(t.discussion).toBeNull();
  });

  it('новый Reddit на old-хосте → reddit-new (первым по порядку)', () => {
    const t = pageText(loadDoc('reddit-thread.html', THREAD), THREAD);
    expect(t.extractor).toBe('reddit-new');
  });

  it('реестр по порядку: reddit-new, затем reddit-old; на треде нового Reddit reddit-old не нужен', () => {
    expect(extractorsFor(new URL(THREAD)).map((e) => e.name)).toEqual(['reddit-new', 'reddit-old']);
    // Разметка нового Reddit: reddit-old на ней вернул бы null — побеждает первый.
    expect(extractRedditOld(loadDoc('reddit-thread.html', THREAD))).toBeNull();
  });
});
