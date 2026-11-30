import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ListItem } from '@workdesk/shared';
import { describe, expect, it } from 'vitest';
import { RecordItem, rowClickSelects } from '../src/components/RecordItem';

/** Подмена элемента: `closest` находит предка-ссылку/кнопку или нет. */
const el = (insideControl: boolean) => ({ closest: (selector: string) => (insideControl && selector.includes('a') ? {} : null) }) as unknown as EventTarget;

describe('rowClickSelects', () => {
  it('клик по строке выбирает запись', () => {
    expect(rowClickSelects(el(false), '')).toBe(true);
  });

  it('клик по ссылке или кнопке внутри строки — не выбор', () => {
    expect(rowClickSelects(el(true), '')).toBe(false);
  });

  it('выделение текста мышью — не выбор', () => {
    expect(rowClickSelects(el(false), 'кусок текста')).toBe(false);
  });

  it('пробелы в выделении не мешают выбору', () => {
    expect(rowClickSelects(el(false), '  ')).toBe(true);
  });
});

describe('RecordItem', () => {
  const item = {
    id: 'rec-1',
    kind: 'bookmark',
    private: false,
    noteSource: null,
    url: 'https://example.com/a',
    host: 'example.com',
    type: 'article',
    title: 'Заголовок записи',
    siteName: null,
    description: 'Фрагмент описания',
    summary: null,
    tags: ['тег', 'второй', 'третий'],
    processing: 'done',
    createdAt: '2026-11-22T14:05:00.000Z',
    capturedAt: null,
    thumbUrl: null,
    cardOnly: false,
    textTruncated: false,
    discussion: null,
    why: 'нужно для дела',
    readLater: true,
  } as ListItem;

  it('четыре слоя: заголовок, мета со словом, «Зачем», фрагмент; тегов и пилюль нет', () => {
    const html = renderToStaticMarkup(createElement(RecordItem, { item }));
    expect(html).toContain('Заголовок записи');
    expect(html).toContain('Зачем: нужно для дела');
    expect(html).toContain('Фрагмент описания');
    expect(html).toContain('статья');
    expect(html).toContain('прочитать позже');
    expect(html).not.toContain('class="tag"');
    expect(html).not.toContain('class="marks"');
    expect(html).toContain('class="snippet"');
  });

  it('строка закладки: домен первым в span.meta-host, тип после него', () => {
    const html = renderToStaticMarkup(createElement(RecordItem, { item }));
    const host = html.indexOf('<span class="meta-host">example.com</span>');
    expect(host).toBeGreaterThan(0);
    expect(html.indexOf('статья')).toBeGreaterThan(host);
    expect(html.split('class="meta-host"').length - 1).toBe(1);
  });

  it('вправду нет пустого фрагмента: description даёт snippet', () => {
    const html = renderToStaticMarkup(
      createElement(RecordItem, { item: { ...item, description: null, snippet: { text: 'Найденный фрагмент', ranges: [[0, 9]] } } as ListItem }),
    );
    expect(html).toContain('class="snippet"');
    expect(html).toContain('<mark>Найденный</mark>');
  });
});
