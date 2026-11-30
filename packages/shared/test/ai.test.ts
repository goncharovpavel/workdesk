import { describe, expect, it } from 'vitest';
import { validateAiResult, validateKeywordsResult, validateRetryRequest } from '../src/ai';

const base = { title: 'Заголовок', summary: 'Короткий пересказ страницы. Второе предложение.', tags: ['Поиск', ' sqlite ', 'поиск'] };
const ask = { askType: true, knownType: null, note: false };

describe('validateAiResult', () => {
  it('статья: заголовок, пересказ, теги в нижнем регистре без повторов', () => {
    const r = validateAiResult(JSON.stringify({ ...base, type: 'article' }), ask);
    expect(r).toEqual({ ok: true, value: { type: 'article', title: 'Заголовок', summary: base.summary, tags: ['поиск', 'sqlite'], fields: {}, keywords: [] } });
  });

  it('сервис и инструмент: what, useFor, pricing', () => {
    for (const type of ['service', 'tool'] as const) {
      const r = validateAiResult({ ...base, type, what: 'Делает X', useFor: 'Для Y', pricing: 'freemium' }, ask);
      expect(r.ok && r.value.fields).toEqual({ what: 'Делает X', useFor: 'Для Y', pricing: 'freemium' });
    }
    const noPricing = validateAiResult({ ...base, type: 'tool', what: 'a', useFor: 'b' }, ask);
    expect(noPricing.ok && noPricing.value.fields.pricing).toBeNull();
    expect(validateAiResult({ ...base, type: 'tool', what: 'a', useFor: 'b', pricing: 'cheap' }, ask).ok).toBe(false);
    expect(validateAiResult({ ...base, type: 'tool', useFor: 'b' }, ask).ok).toBe(false);
  });

  it('обсуждение: about и keyPoints (0–5)', () => {
    const r = validateAiResult({ ...base, type: 'discussion', about: 'О чём', keyPoints: ['раз', 'два'] }, ask);
    expect(r.ok && r.value.fields).toEqual({ about: 'О чём', keyPoints: ['раз', 'два'] });
    expect(validateAiResult({ ...base, type: 'discussion', about: 'О чём', keyPoints: ['1', '2', '3', '4', '5', '6'] }, ask).ok).toBe(false);
    const empty = validateAiResult({ ...base, type: 'discussion', about: 'О чём' }, ask);
    expect(empty.ok && empty.value.fields.keyPoints).toEqual([]);
  });

  it('другое: без полей', () => {
    const r = validateAiResult({ ...base, type: 'other', what: 'лишнее' }, ask);
    expect(r.ok && r.value.fields).toEqual({});
  });

  it('тип известен (правило): тип не нужен, поля по известному типу', () => {
    const r = validateAiResult({ ...base, type: 'article', about: 'Тред', keyPoints: [] }, { askType: false, knownType: 'discussion', note: false });
    expect(r.ok && r.value.type).toBeUndefined();
    expect(r.ok && r.value.fields).toEqual({ about: 'Тред', keyPoints: [] });
  });

  it('поля чужого типа отброшены', () => {
    const r = validateAiResult({ ...base, type: 'article', what: 'x', useFor: 'y', about: 'z', keyPoints: ['k'], extra: 1 }, ask);
    expect(r.ok && r.value.fields).toEqual({});
    expect(r.ok && 'extra' in r.value).toBe(false);
  });

  it('заметка: только пересказ и теги', () => {
    const r = validateAiResult({ summary: base.summary, tags: ['идея'] }, { askType: false, knownType: 'note', note: true });
    expect(r).toEqual({ ok: true, value: { title: null, summary: base.summary, tags: ['идея'], fields: {}, keywords: [] } });
  });

  it('заметка из выделения: заголовок обязателен и не длиннее 200', () => {
    const opts = { askType: false, knownType: 'note' as const, note: true, selectionNote: true };
    expect(validateAiResult({ title: 'Выделение про таблицу', summary: base.summary, tags: ['идея'] }, opts)).toEqual({
      ok: true,
      value: { title: 'Выделение про таблицу', summary: base.summary, tags: ['идея'], fields: {}, keywords: [] },
    });
    expect(validateAiResult({ summary: base.summary, tags: ['идея'] }, opts)).toEqual({ ok: false, error: 'invalid title' });
    expect(validateAiResult({ title: '', summary: base.summary, tags: ['идея'] }, opts).ok).toBe(false);
    expect(validateAiResult({ title: 'я'.repeat(201), summary: base.summary, tags: ['идея'] }, opts).ok).toBe(false);
  });

  it('нет пересказа', () => {
    expect(validateAiResult({ ...base, type: 'article', summary: undefined }, ask)).toEqual({ ok: false, error: 'invalid summary' });
    expect(validateAiResult({ ...base, type: 'article', summary: '   ' }, ask).ok).toBe(false);
  });

  it('пересказ без кириллицы — не по схеме', () => {
    expect(validateAiResult({ ...base, type: 'article', summary: 'An English summary.' }, ask)).toEqual({ ok: false, error: 'summary is not in Russian' });
  });

  it('9 тегов и пустые теги — не по схеме', () => {
    const tags = Array.from({ length: 9 }, (_, i) => `тег${i}`);
    expect(validateAiResult({ ...base, type: 'article', tags }, ask).ok).toBe(false);
    expect(validateAiResult({ ...base, type: 'article', tags: [] }, ask).ok).toBe(false);
    expect(validateAiResult({ ...base, type: 'article', tags: ['x'.repeat(41)] }, ask).ok).toBe(false);
  });

  it('неверный тип и тип note от AI', () => {
    expect(validateAiResult({ ...base, type: 'blog' }, ask)).toEqual({ ok: false, error: 'invalid type' });
    expect(validateAiResult({ ...base, type: 'note' }, ask).ok).toBe(false);
    expect(validateAiResult({ ...base }, ask).ok).toBe(false);
  });

  it('keywords не обязательны: нет ключа, не массив, мусор — пустой список, ответ по схеме', () => {
    const noKey = validateAiResult({ ...base, type: 'article' }, ask);
    expect(noKey.ok && noKey.value.keywords).toEqual([]);
    for (const keywords of [null, 'вишлист', 42, { a: 'b' }]) {
      const r = validateAiResult({ ...base, type: 'article', keywords }, ask);
      expect(r.ok, String(keywords)).toBe(true);
      expect(r.ok && r.value.keywords, String(keywords)).toEqual([]);
    }
    // Плохие keywords при хороших остальных полях — всё равно ok.
    const bad = validateAiResult({ ...base, type: 'article', keywords: [1, null, { x: 1 }, '   ', 'я'.repeat(61)] }, ask);
    expect(bad.ok).toBe(true);
    expect(bad.ok && bad.value.keywords).toEqual([]);
    expect(bad.ok && bad.value.title).toBe('Заголовок');
  });

  it('keywords: пробелы схлопнуты, trim, строчные, повторы убраны, длинные и пустые отброшены', () => {
    const r = validateAiResult(
      {
        ...base,
        type: 'article',
        keywords: ['  Вишлист  ', 'WISHLIST', 'вишлист', 'список\nжелаемого', '', '   ', 'я'.repeat(61), 'steam wishlists'],
      },
      ask,
    );
    expect(r.ok && r.value.keywords).toEqual(['вишлист', 'wishlist', 'список желаемого', 'steam wishlists']);
  });

  it('keywords: больше 16 — берутся первые 16, лишние не ошибка', () => {
    const keywords = Array.from({ length: 20 }, (_, i) => `слово${i}`);
    const r = validateAiResult({ ...base, type: 'article', keywords }, ask);
    expect(r.ok && r.value.keywords).toEqual(keywords.slice(0, 16));
  });

  it('не JSON, пустой ответ, не объект', () => {
    expect(validateAiResult('не json {', ask)).toEqual({ ok: false, error: 'response is not JSON' });
    expect(validateAiResult('', ask)).toEqual({ ok: false, error: 'empty response' });
    expect(validateAiResult('[1,2]', ask).ok).toBe(false);
    expect(validateAiResult('null', ask).ok).toBe(false);
  });

  it('заголовок: обязателен и не длиннее 200', () => {
    expect(validateAiResult({ ...base, type: 'article', title: '' }, ask).ok).toBe(false);
    expect(validateAiResult({ ...base, type: 'article', title: 'я'.repeat(201) }, ask).ok).toBe(false);
  });
});

describe('validateKeywordsResult', () => {
  it('норма: чистка как у полного ответа', () => {
    expect(validateKeywordsResult(JSON.stringify({ keywords: ['  Вишлист ', 'wishlist', 'вишлист', '', 'x'.repeat(61)] }))).toEqual({
      ok: true,
      value: ['вишлист', 'wishlist'],
    });
    expect(validateKeywordsResult({ keywords: ['вишлисты'] })).toEqual({ ok: true, value: ['вишлисты'] });
  });

  it('пусто после чистки — ошибка', () => {
    for (const raw of [{ keywords: [] }, { keywords: ['', '   '] }, { keywords: 'x' }, {}, { keywords: ['x'.repeat(61)] }]) {
      expect(validateKeywordsResult(raw), JSON.stringify(raw)).toEqual({ ok: false, error: 'no keywords' });
    }
  });

  it('не JSON, пустой ответ, не объект — ошибка', () => {
    expect(validateKeywordsResult('не json {')).toEqual({ ok: false, error: 'response is not JSON' });
    expect(validateKeywordsResult('')).toEqual({ ok: false, error: 'empty response' });
    expect(validateKeywordsResult('[1,2]').ok).toBe(false);
    expect(validateKeywordsResult('null').ok).toBe(false);
  });
});

describe('validateRetryRequest', () => {
  it('пусто, recordId, kind', () => {
    expect(validateRetryRequest({})).toEqual({ ok: true, value: {} });
    expect(validateRetryRequest(null)).toEqual({ ok: true, value: {} });
    expect(validateRetryRequest({ recordId: 'abcdefgh12', kind: 'ai' })).toEqual({ ok: true, value: { recordId: 'abcdefgh12', kind: 'ai' } });
    expect(validateRetryRequest({ kind: 'x' }).ok).toBe(false);
    expect(validateRetryRequest({ recordId: '../' }).ok).toBe(false);
  });
});

describe('validateAiResult: язык пересказа', () => {
  const en = { ...ask, lang: 'en' as const };
  const enBase = { title: 'Title', summary: 'A short retelling of the page. A second sentence.', tags: ['search'] };

  it('en: английский пересказ принимается', () => {
    const r = validateAiResult({ ...enBase, type: 'article' }, en);
    expect(r.ok).toBe(true);
  });

  it('en: русский пересказ — ошибка', () => {
    expect(validateAiResult({ ...enBase, type: 'article', summary: 'Короткий пересказ страницы.' }, en)).toEqual({ ok: false, error: 'summary is not in English' });
  });

  it('en: единичные русские слова в английском пересказе допустимы', () => {
    expect(validateAiResult({ ...enBase, type: 'article', summary: 'A guide to the Яндекс search service and how it works.' }, en).ok).toBe(true);
  });

  it('ru: английский пересказ — ошибка, русский — ok; lang не задан — как ru', () => {
    expect(validateAiResult({ ...base, type: 'article', summary: 'An English summary.' }, { ...ask, lang: 'ru' })).toEqual({ ok: false, error: 'summary is not in Russian' });
    expect(validateAiResult({ ...base, type: 'article' }, { ...ask, lang: 'ru' }).ok).toBe(true);
    expect(validateAiResult({ ...base, type: 'article' }, ask).ok).toBe(true);
  });
});
