import type { FullRecord } from '@workdesk/shared';
import { describe, expect, it } from 'vitest';
import { PreviewLoader, previewDescription, type PreviewState } from '../src/components/RecordPreview';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function record(id: string): FullRecord {
  return { id, title: `Запись ${id}` } as FullRecord;
}

describe('previewDescription', () => {
  const base = { description: null, summary: null, ai: null, card: { title: null, description: null, siteName: null, pageType: null, publishedAt: null, imageUrl: null } };
  const ai = { summary: 'Пересказ AI' } as unknown as FullRecord['ai'];

  it('у заметки — description с сервера, а не пересказ AI', () => {
    expect(previewDescription({ ...base, kind: 'note', description: 'Начало текста заметки', summary: 'Пересказ AI' })).toBe('Начало текста заметки');
  });

  it('у заметки пусто — summary', () => {
    expect(previewDescription({ ...base, kind: 'note', description: '  ', summary: 'Пересказ AI' })).toBe('Пересказ AI');
  });

  it('у закладки — пересказ AI, затем описание карточки', () => {
    expect(previewDescription({ ...base, kind: 'bookmark', summary: 'Пересказ AI', ai, card: { ...base.card, description: 'Описание карточки' } })).toBe('Пересказ AI');
    expect(previewDescription({ ...base, kind: 'bookmark', card: { ...base.card, description: 'Описание карточки' } })).toBe('Описание карточки');
  });

  it('у закладки всё пусто — summary', () => {
    expect(previewDescription({ ...base, kind: 'bookmark', summary: 'Запасной пересказ' })).toBe('Запасной пересказ');
  });
});

describe('PreviewLoader', () => {
  it('выбор записи → один запрос и показанная запись', async () => {
    const calls: string[] = [];
    const states: PreviewState[] = [];
    const loader = new PreviewLoader(
      async (id) => {
        calls.push(id);
        return record(id);
      },
      (s) => states.push(s),
      1,
    );
    loader.select('a');
    await sleep(20);
    expect(calls).toEqual(['a']);
    expect(states.at(-1)).toMatchObject({ status: 'ready', id: 'a', record: { id: 'a' } });
  });

  it('быстрая смена выбора отменяет предыдущий запрос и показывает последнюю запись', async () => {
    const calls: string[] = [];
    const aborted: string[] = [];
    const states: PreviewState[] = [];
    const loader = new PreviewLoader(
      (id, signal) =>
        new Promise<FullRecord>((resolve, reject) => {
          calls.push(id);
          const timer = setTimeout(() => resolve(record(id)), 20);
          signal.addEventListener('abort', () => {
            aborted.push(id);
            clearTimeout(timer);
            reject(new Error('aborted'));
          });
        }),
      (s) => states.push(s),
      1,
    );
    loader.select('a');
    await sleep(5);
    loader.select('b');
    await sleep(40);
    expect(calls).toEqual(['a', 'b']);
    expect(aborted).toEqual(['a']);
    expect(states.at(-1)).toMatchObject({ status: 'ready', id: 'b', record: { id: 'b' } });
    expect(states.some((s) => s.status === 'ready' && s.id === 'a')).toBe(false);
  });

  it('быстрый выбор до задержки не делает запрос по первой записи', async () => {
    const calls: string[] = [];
    const loader = new PreviewLoader(
      async (id) => {
        calls.push(id);
        return record(id);
      },
      () => undefined,
      10,
    );
    loader.select('a');
    loader.select('b');
    await sleep(30);
    expect(calls).toEqual(['b']);
    loader.dispose();
  });

  it('сброс выбора — чистое состояние без запроса', async () => {
    const calls: string[] = [];
    const states: PreviewState[] = [];
    const loader = new PreviewLoader(
      async (id) => {
        calls.push(id);
        return record(id);
      },
      (s) => states.push(s),
      1,
    );
    loader.select('a');
    loader.select(null);
    await sleep(10);
    expect(calls).toEqual([]);
    expect(states.at(-1)).toEqual({ status: 'idle', id: null, record: null });
  });
});
