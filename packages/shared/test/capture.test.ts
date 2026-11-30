import { describe, expect, it } from 'vitest';
import { LIMITS, UnsupportedPageError, cleanUrl, normalizeCard, urlKey, validateCapturePayload, type CapturePayload } from '../src/capture';

describe('cleanUrl', () => {
  it.each(['about:blank', 'moz-extension://x/options.html', 'file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,hi', 'не адрес'])(
    '%s → ошибка',
    (url) => {
      expect(() => cleanUrl(url)).toThrow(UnsupportedPageError);
      expect(() => cleanUrl(url)).toThrow('эту страницу сохранить нельзя');
    },
  );

  it('убирает логин и пароль', () => {
    expect(cleanUrl('https://user:pass@example.com/a?b=1#c')).toBe('https://example.com/a?b=1#c');
  });

  it('остальное как есть: utm, якорь, хвостовой /', () => {
    expect(cleanUrl('https://example.com/a/?utm_source=x#top')).toBe('https://example.com/a/?utm_source=x#top');
  });

  it('параметры JS-проверки убираются только на Reddit', () => {
    expect(cleanUrl('https://www.reddit.com/r/a/comments/abc/t/?js_challenge=1&jsc_token=z&solution=q&keep=1')).toBe(
      'https://www.reddit.com/r/a/comments/abc/t/?keep=1',
    );
    expect(cleanUrl('https://old.reddit.com/r/a/?jsc_token=z')).toBe('https://old.reddit.com/r/a/');
    expect(cleanUrl('https://example.com/?js_challenge=1&jsc_token=z')).toBe('https://example.com/?js_challenge=1&jsc_token=z');
  });
});

describe('urlKey', () => {
  it.each([
    ['https://Example.COM:443/Path/', 'https://example.com/Path'],
    ['http://example.com:80/', 'http://example.com'],
    ['http://example.com:8080/a', 'http://example.com:8080/a'],
    ['https://example.com/a?utm_source=x&utm_medium=y&id=5&fbclid=1&gclid=2', 'https://example.com/a?id=5'],
    ['https://pixploder.com/#how', 'https://pixploder.com'],
    ['https://pixploder.com/', 'https://pixploder.com'],
    ['https://app.example.com/#/inbox/5', 'https://app.example.com#/inbox/5'],
    ['https://app.example.com/#!/page', 'https://app.example.com#!/page'],
    ['https://example.com/a/#section', 'https://example.com/a'],
    ['https://user:pw@example.com/a', 'https://example.com/a'],
    ['https://0x72.itch.io/dungeontileset-ii?utm_source=assethoard&utm_medium=referral', 'https://0x72.itch.io/dungeontileset-ii'],
  ])('%s → %s', (url, key) => {
    expect(urlKey(url)).toBe(key);
  });

  it('Reddit: www, old, комментарий, redd.it и параметры проверки дают один ключ', () => {
    const keys = [
      'https://www.reddit.com/r/accelerate/comments/1xs1cg8/claude_fable_52_scores/',
      'https://old.reddit.com/r/accelerate/comments/1xs1cg8/claude_fable_52_scores/',
      'https://www.reddit.com/r/accelerate/comments/1xs1cg8/comment/nabc123/',
      'https://www.reddit.com/r/accelerate/comments/1xs1cg8/claude_fable_52_scores/nabc123/?context=3',
      'https://reddit.com/comments/1xs1cg8',
      'https://redd.it/1xs1cg8',
      'https://www.reddit.com/r/accelerate/comments/1XS1CG8/x/?js_challenge=1&jsc_token=2',
    ].map(urlKey);
    expect(new Set(keys)).toEqual(new Set(['reddit:1xs1cg8']));
  });

  it('Reddit /r/<sub>/s/<код> — обычный ключ, код не ID поста', () => {
    expect(urlKey('https://www.reddit.com/r/accelerate/s/AbCdEf123/')).toBe('https://www.reddit.com/r/accelerate/s/AbCdEf123');
  });

  it('не-http(s) → ошибка', () => {
    expect(() => urlKey('about:blank')).toThrow(UnsupportedPageError);
  });
});

describe('normalizeCard', () => {
  const page = 'https://example.com/blog/post';

  it('пробелы схлопываются, пустое → null, не строка → null', () => {
    expect(normalizeCard({ title: '  Заголовок \n\t статьи  ', description: '   ', siteName: 42, pageType: undefined }, page)).toEqual({
      title: 'Заголовок статьи',
      description: null,
      siteName: null,
      pageType: null,
      publishedAt: null,
      imageUrl: null,
    });
    expect(normalizeCard(null, page).title).toBeNull();
  });

  it('обрезка по лимитам', () => {
    const card = normalizeCard({ title: 'я'.repeat(600), description: 'd'.repeat(3000), siteName: 's'.repeat(300), pageType: 't'.repeat(200) }, page);
    expect(card.title).toHaveLength(LIMITS.card.title);
    expect(card.description).toHaveLength(LIMITS.card.description);
    expect(card.siteName).toHaveLength(LIMITS.card.siteName);
    expect(card.pageType).toHaveLength(LIMITS.card.pageType);
  });

  it('обрезка не разрывает суррогатную пару', () => {
    const card = normalizeCard({ title: 'a'.repeat(499) + '😀😀' }, page);
    expect(card.title).toBe('a'.repeat(499));
  });

  it('imageUrl: относительный разрешается от адреса страницы', () => {
    expect(normalizeCard({ imageUrl: '../img/cover.png' }, page).imageUrl).toBe('https://example.com/img/cover.png');
    expect(normalizeCard({ imageUrl: '//cdn.example.org/a.jpg' }, page).imageUrl).toBe('https://cdn.example.org/a.jpg');
  });

  it.each(['javascript:alert(1)', 'data:image/png;base64,AAAA', 'https://user:pw@example.com/a.png', 'ftp://example.com/a.png', 'blob:https://example.com/x'])(
    'imageUrl %s → null',
    (imageUrl) => {
      expect(normalizeCard({ imageUrl }, page).imageUrl).toBeNull();
    },
  );

  it('imageUrl длиннее лимита → null', () => {
    expect(normalizeCard({ imageUrl: `https://example.com/${'a'.repeat(2100)}` }, page).imageUrl).toBeNull();
  });

  it('publishedAt: понятная дата → ISO, иначе null', () => {
    expect(normalizeCard({ publishedAt: '2026-03-01T10:00:00+03:00' }, page).publishedAt).toBe('2026-03-01T07:00:00.000Z');
    expect(normalizeCard({ publishedAt: '2026-03-01' }, page).publishedAt).toBe('2026-03-01T00:00:00.000Z');
    expect(normalizeCard({ publishedAt: 'вчера' }, page).publishedAt).toBeNull();
  });
});

describe('validateCapturePayload', () => {
  const valid = (): CapturePayload => ({
    captureId: '3f2b8c1e-1d2a-4b3c-8d4e-5f6a7b8c9d0e',
    capturedAt: '2026-11-20T10:00:00.000Z',
    url: 'https://example.com/a',
    tabTitle: 'Вкладка',
    card: { title: 'T', description: null, siteName: null, pageType: null, publishedAt: null, imageUrl: null },
    text: 'текст',
    blocks: null,
    textSource: 'readability',
    extractor: null,
    textTruncated: false,
    discussion: null,
    thumb: null,
  });

  it('верное тело проходит', () => {
    const r = validateCapturePayload(valid());
    expect(r.ok).toBe(true);
  });

  it('blocks: необязательное поле, undefined/null → null, не массив → ошибка', () => {
    const without = validateCapturePayload(valid());
    expect(without.ok && without.value.blocks).toBeNull();
    const explicitNull = validateCapturePayload({ ...valid(), blocks: null });
    expect(explicitNull.ok && explicitNull.value.blocks).toBeNull();
    const blocks = [{ type: 'paragraph', start: 0, end: 5 }];
    const withBlocks = validateCapturePayload({ ...valid(), blocks });
    expect(withBlocks.ok && withBlocks.value.blocks).toEqual(blocks);
    expect(validateCapturePayload({ ...valid(), blocks: {} }).ok).toBe(false);
  });

  it('discussion и thumb', () => {
    expect(validateCapturePayload({ ...valid(), discussion: { savedComments: 3, totalComments: null }, thumb: '/9j/4AAQ' }).ok).toBe(true);
    expect(validateCapturePayload({ ...valid(), discussion: { savedComments: -1, totalComments: null } }).ok).toBe(false);
    expect(validateCapturePayload({ ...valid(), thumb: 'не base64!' }).ok).toBe(false);
  });

  it.each(['captureId', 'capturedAt', 'url', 'tabTitle', 'card', 'text', 'textSource', 'extractor', 'textTruncated', 'discussion', 'thumb'] as const)(
    'нет поля %s → ошибка',
    (field) => {
      const body: Record<string, unknown> = { ...valid() };
      delete body[field];
      expect(validateCapturePayload(body).ok).toBe(false);
    },
  );

  it.each([
    ['captureId', 'not-a-uuid'],
    ['capturedAt', 'вчера'],
    ['url', 5],
    ['url', 'x'.repeat(5000)],
    ['tabTitle', null],
    ['card', 'строка'],
    ['text', ['массив']],
    ['textSource', 'html'],
    ['extractor', 1],
    ['textTruncated', 'false'],
    ['discussion', 'много'],
  ])('%s = %j → ошибка', (field, value) => {
    expect(validateCapturePayload({ ...valid(), [field]: value }).ok).toBe(false);
  });

  it('поле карточки не того типа или длиннее лимита', () => {
    expect(validateCapturePayload({ ...valid(), card: { ...valid().card, title: 5 } }).ok).toBe(false);
    expect(validateCapturePayload({ ...valid(), card: { ...valid().card, siteName: 's'.repeat(201) } }).ok).toBe(false);
  });

  it('большой текст → text_too_large', () => {
    const r = validateCapturePayload({ ...valid(), text: 'ж'.repeat(LIMITS.textBytes / 2 + 1) });
    expect(r).toEqual({ ok: false, error: 'text_too_large' });
  });

  it('не объект', () => {
    expect(validateCapturePayload(null).ok).toBe(false);
    expect(validateCapturePayload([]).ok).toBe(false);
  });
});
