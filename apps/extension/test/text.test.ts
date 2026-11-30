import { describe, expect, it } from 'vitest';
import { LIMITS, truncateUtf8, utf8Length } from '@workdesk/shared';
import { extractorsFor, extractorFor } from '../src/page/extractors/index';
import { extractRedditNew } from '../src/page/extractors/reddit-new';
import { MIN_TEXT_CHARS, pageText } from '../src/page/text';
import { visibleText } from '../src/page/visible-text';
import { htmlDoc, loadDoc } from './helpers';

const text = (name: string, url = `https://fixtures.test/${name}`) => pageText(loadDoc(name, url), url);
const THREAD = 'https://www.reddit.com/r/frugal/comments/abc123/which_tiny_habit/';

describe('текст: источники', () => {
  it('статья → Readability, без навигации, подвала и баннера cookies', () => {
    const t = text('article.html');
    expect(t.textSource).toBe('readability');
    expect(t.extractor).toBeNull();
    expect(t.text).toContain('Главный инструмент управления — заголовок Cache-Control.');
    expect(t.text).toContain('If-None-Match');
    expect(t.text).not.toMatch(/cookies|Обо мне|Все права защищены/);
    // Абзацы разделены пустой строкой.
    expect(t.text).toMatch(/выбросить\.\n\nГлавный инструмент/);
  });

  it('лендинг → видимый текст без nav, footer, aside, окна cookies и скрытого; header остаётся', () => {
    const t = text('landing.html');
    expect(t.textSource).toBe('visible');
    expect(t.text).toContain('Lumenframe lights your negatives evenly');
    expect(t.text).toContain('Masks for 35 mm, medium format and four by five sheets snap on with magnets.');
    expect(t.text).not.toMatch(/Pricing ·|Sign in|Imprint|privacy|Related: other gadgets|Secret hidden promo/i);
    expect(t.text).not.toMatch(/\n{3,}/);
  });

  it('короткая полезная страница (~300 символов) сохраняется', () => {
    const t = text('short.html');
    expect(t.textSource).not.toBe('none');
    expect(t.text.length).toBeGreaterThanOrEqual(MIN_TEXT_CHARS);
    expect(t.text).toContain('лимонной кислотой');
  });

  it('страница только с title и description: видимый текст', () => {
    const t = text('meta-only.html');
    expect(t.textSource).toBe('visible');
    expect(t.text).toContain('searchable visible text');
  });

  it.each([
    ['только баннер cookies и меню', 'cookie-only.html'],
    ['оболочка canvas-приложения с подписями кнопок', 'canvas-app.html'],
  ])('«только карточка»: %s', (_name, file) => {
    const t = text(file);
    expect(t).toEqual({ text: '', blocks: null, textSource: 'none', extractor: null, textTruncated: false, discussion: null });
  });

  it('«только карточка»: короче 200 символов', () => {
    const t = pageText(htmlDoc('<body><p>Короткий текст, всего одна строка.</p></body>'), 'https://example.com/');
    expect(t.textSource).toBe('none');
    expect(t.text).toBe('');
  });

  it('экстрактор сайта главнее Readability', () => {
    const t = text('reddit-thread.html', THREAD);
    expect(t.textSource).toBe('extractor');
    expect(t.extractor).toBe('reddit-new');
    expect(t.text).not.toContain('cookies');
  });

  it('видимый текст не меняет страницу', () => {
    const doc = loadDoc('landing.html');
    const before = doc.documentElement.outerHTML;
    visibleText(doc);
    pageText(doc, doc.URL);
    expect(doc.documentElement.outerHTML).toBe(before);
  });
});

describe('текст: обрезка 1 МБ', () => {
  it('кириллица: по байтам UTF-8, по границе абзаца, с флагом', () => {
    const paragraph = 'Сохранённый абзац текста на кириллице. '.repeat(50);
    const big = Array.from({ length: 800 }, (_, i) => `${i} ${paragraph}`).join('\n\n');
    expect(utf8Length(big)).toBeGreaterThan(LIMITS.textBytes);
    const doc = htmlDoc(`<body>${big.split('\n\n').map((p) => `<div>${p}</div>`).join('')}</body>`);
    const t = pageText(doc, 'https://example.com/');
    expect(t.textTruncated).toBe(true);
    expect(utf8Length(t.text)).toBeLessThanOrEqual(LIMITS.textBytes);
    expect(t.text.endsWith('кириллице.')).toBe(true);
  });

  it('без абзацев — по границе символа, суррогатные пары целы', () => {
    const s = '😀'.repeat(300_000);
    const cut = truncateUtf8(s);
    expect(cut.truncated).toBe(true);
    expect(utf8Length(cut.text)).toBeLessThanOrEqual(LIMITS.textBytes);
    expect(cut.text.length % 2).toBe(0);
    expect(truncateUtf8('коротко')).toEqual({ text: 'коротко', truncated: false });
  });
});

describe('новый Reddit', () => {
  it('N из M, вложенный ответ по одному разу, пустой пропускается', () => {
    const r = extractRedditNew(loadDoc('reddit-thread.html', 'https://www.reddit.com/r/frugal/comments/abc123/x/'));
    expect(r?.discussion).toEqual({ savedComments: 3, totalComments: 1234 });
    const t = r?.text ?? '';
    expect(t.startsWith('Which tiny habit saved you the most money?')).toBe(true);
    expect(t).toContain('I started writing down every purchase for a month.');
    expect(t.match(/lentils work too/g)).toHaveLength(1);
    expect(t.match(/big pot of beans/g)).toHaveLength(1);
    // Тело родителя без вложенного ответа: ответ идёт отдельным абзацем после.
    expect(t.indexOf('beans')).toBeLessThan(t.indexOf('lentils'));
    expect(t).not.toContain('cookies');
  });

  it('повтор thingid считается один раз', () => {
    const doc = htmlDoc('<shreddit-post post-title="T" comment-count="2"></shreddit-post><shreddit-comment thingid="a"><div slot="comment">один</div></shreddit-comment><shreddit-comment thingid="a"><div slot="comment">один</div></shreddit-comment>');
    expect(extractRedditNew(doc)?.discussion).toEqual({ savedComments: 1, totalComments: 2 });
  });

  it('пост без комментариев сохраняется (savedComments: 0)', () => {
    const t = text('reddit-empty.html', 'https://www.reddit.com/r/woodworking/comments/xyz9/show_me/');
    expect(t.textSource).toBe('extractor');
    expect(t.discussion).toEqual({ savedComments: 0, totalComments: null });
    expect(t.text).toContain('laminated beech top');
  });

  it('нет comment-count → totalComments null', () => {
    const r = extractRedditNew(htmlDoc('<shreddit-post post-title="Пост"></shreddit-post>'));
    expect(r?.discussion?.totalComments).toBeNull();
    // Заголовок поста — для сверки карточки из <head>.
    expect(r?.title).toBe('Пост');
    expect(pageText(htmlDoc('<shreddit-post post-title="Пост"></shreddit-post>'), 'https://www.reddit.com/r/x/comments/abc/post/').pageTitle).toBe('Пост');
  });

  it('не тред → общий путь; old.reddit.com — оба экстрактора Reddit, выбор по разметке', () => {
    expect(extractRedditNew(htmlDoc('<p>нет поста</p>'))).toBeNull();
    const at = (u: string) => extractorFor(new URL(u))?.name ?? null;
    expect(at(THREAD)).toBe('reddit-new');
    expect(at('https://reddit.com/comments/abc123')).toBe('reddit-new');
    expect(at('https://www.reddit.com/r/frugal/comments/abc123/x/comment/def/')).toBe('reddit-new');
    expect(extractorsFor(new URL('https://old.reddit.com/r/frugal/comments/abc123/x/')).map((e) => e.name)).toEqual(['reddit-new', 'reddit-old']);
    expect(at('https://notreddit.com/r/frugal/comments/abc123/')).toBeNull();
    for (const u of ['https://www.reddit.com/', 'https://www.reddit.com/r/foo/', 'https://www.reddit.com/user/someone/', 'https://www.reddit.com/r/foo/s/AbC123/']) {
      expect(at(u)).toBeNull();
    }
  });

  it('лента сабреддита с несколькими постами → не экстрактор, общий путь', () => {
    const posts = [1, 2, 3]
      .map((i) => `<shreddit-post post-title="Пост ${i}" comment-count="${i}"><div slot="text-body"><p>${'Текст поста ленты номер ' + i + '. '.repeat(1)}${'Ещё немного слов в теле поста. '.repeat(5)}</p></div></shreddit-post><shreddit-comment thingid="t1_${i}"><div slot="comment">Чужой комментарий ${i}</div></shreddit-comment>`)
      .join('');
    const url = 'https://www.reddit.com/r/foo/';
    const t = pageText(htmlDoc(`<body><main>${posts}</main></body>`, url), url);
    expect(t.extractor).toBeNull();
    expect(t.textSource).not.toBe('extractor');
    expect(t.discussion).toBeNull();
  });
});

describe('видимый текст: display: contents', () => {
  it('обёртка display: contents не прячет детей, вложенный display: none — прячет', () => {
    const doc = htmlDoc(
      '<body><astro-island id="wrap"><section><p id="shown">Текст внутри острова Astro.</p><p id="gone">Скрытый абзац.</p></section></astro-island><p>Обычный абзац.</p></body>',
    );
    const win = doc.defaultView as Window & typeof globalThis;
    const original = win.getComputedStyle.bind(win);
    win.getComputedStyle = ((el: Element) => {
      const real = original(el);
      const display = el.id === 'wrap' ? 'contents' : el.id === 'gone' ? 'none' : real.display;
      return { display, visibility: real.visibility } as CSSStyleDeclaration;
    }) as typeof win.getComputedStyle;
    // Как в Firefox: у элемента без своего бокса и у display: none checkVisibility() — false.
    (win.Element.prototype as Element & { checkVisibility?: () => boolean }).checkVisibility = function (this: Element) {
      return this.id !== 'wrap' && this.id !== 'gone';
    };
    try {
      const t = visibleText(doc);
      expect(t).toContain('Текст внутри острова Astro.');
      expect(t).toContain('Обычный абзац.');
      expect(t).not.toContain('Скрытый абзац');
    } finally {
      Reflect.deleteProperty(win.Element.prototype, 'checkVisibility');
    }
  });
});
