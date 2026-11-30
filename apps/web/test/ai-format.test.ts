import { describe, expect, it } from 'vitest';
import type { FullRecord, ProcessingResponse } from '@workdesk/shared';
import {
  FTS_FALLBACK_NOTICE,
  aiStateLabel,
  extensionVersionText,
  cardDescription,
  fieldRows,
  keyPoints,
  listTags,
  matchMark,
  processingMark,
  processingStatus,
  queueCounters,
  semanticNotice,
  typeLabel,
} from '../src/format';

const card = { title: 'Заголовок страницы', description: 'Описание со страницы', siteName: null, pageType: null, publishedAt: null, imageUrl: null };
const ai = { title: 'Заголовок AI', summary: 'Пересказ AI.', tags: ['a'], fields: {}, model: 'm', processedAt: 'now' };

describe('подписи AI', () => {
  it('типы по-русски', () => {
    expect(['article', 'discussion', 'service', 'tool', 'note', 'other'].map((t) => typeLabel(t as never))).toEqual(['статья', 'обсуждение', 'сервис', 'инструмент', 'заметка', 'другое']);
    expect(typeLabel(null)).toBeNull();
  });

  it('пометки в списке: обработка, «по смыслу», до 3 тегов', () => {
    expect(processingMark('pending')).toBe('обрабатывается');
    expect(processingMark('error')).toBe('ошибка обработки');
    expect(processingMark('done')).toBeNull();
    expect(processingMark('off')).toBeNull();
    expect(matchMark('meaning')).toBe('по смыслу');
    expect(matchMark('both')).toBeNull();
    expect(matchMark(undefined)).toBeNull();
    expect(listTags(['1', '2', '3', '4', '5', '6', '7'])).toEqual(['1', '2', '3']);
    expect(listTags(undefined)).toEqual([]);
  });

  it('плашка смыслового поиска: loading, unavailable, без поля', () => {
    expect(semanticNotice({ semantic: 'loading' })).toBe('Смысловой поиск загружается — пока по словам');
    expect(semanticNotice({ semantic: 'unavailable' })).toBe(FTS_FALLBACK_NOTICE);
    expect(semanticNotice({})).toBeNull();
    expect(semanticNotice(null)).toBeNull();
  });

  it('статус обработки в карточке', () => {
    const base = { processing: 'off' as const, processingError: null, aiConfigured: true, private: false, ai: null };
    expect(processingStatus({ ...base, processing: 'pending' })).toBe('Обрабатывается…');
    expect(processingStatus({ ...base, processing: 'error', processingError: 'AI: ключ не принят (401)' })).toBe('Ошибка обработки: AI: ключ не принят (401)');
    expect(processingStatus({ ...base, aiConfigured: false })).toBe('AI не настроен');
    expect(processingStatus({ ...base, aiConfigured: false, private: true })).toBeNull();
    expect(processingStatus(base)).toBeNull();
    expect(processingStatus({ ...base, processing: 'done', ai })).toBeNull();
  });

  it('описание: пересказ, иначе со страницы', () => {
    expect(cardDescription({ ai, card } as Pick<FullRecord, 'ai' | 'card'>)).toEqual({ text: 'Пересказ AI.', fromAi: true });
    expect(cardDescription({ ai: null, card })).toEqual({ text: 'Описание со страницы', fromAi: false });
    expect(cardDescription({ ai: null, card: { ...card, description: null } })).toBeNull();
  });

  it('поля по типу', () => {
    const fields = { what: 'Делает', useFor: 'Для', pricing: 'open-source' as const, about: 'Тред', keyPoints: ['раз'] };
    expect(fieldRows('tool', fields)).toEqual([
      ['Что делает', 'Делает'],
      ['Для чего', 'Для'],
      ['Распространение', 'open-source'],
    ]);
    expect(fieldRows('service', { what: 'Делает', useFor: 'Для', pricing: null })).toEqual([
      ['Что делает', 'Делает'],
      ['Для чего', 'Для'],
    ]);
    expect(fieldRows('discussion', fields)).toEqual([['О чём тред', 'Тред']]);
    expect(keyPoints('discussion', fields)).toEqual(['раз']);
    expect(keyPoints('article', fields)).toEqual([]);
    expect(fieldRows('article', fields)).toEqual([]);
  });

  it('настройки: AI настроен или подсказка с путём к config.json; счётчики', () => {
    expect(aiStateLabel({ configured: true, model: 'deepseek-flash' }, null)).toBe('Настроен (deepseek-flash)');
    expect(aiStateLabel({ configured: false, model: 'deepseek-flash' }, '/Users/x/Workdesk/config.json')).toBe(
      'Не настроен: добавьте ключ в ai.processing.apiKey в /Users/x/Workdesk/config.json и перезапустите сервер',
    );
    const z = { pending: 0, running: 0, done: 0, error: 0, skipped: 0 };
    const jobs: ProcessingResponse['jobs'] = { ai: { ...z, pending: 2, error: 1 }, embed: { ...z, running: 1, done: 4 } };
    expect(queueCounters(jobs)).toEqual([
      { label: 'В очереди', value: 2 },
      { label: 'В работе', value: 1 },
      { label: 'С ошибками', value: 1 },
      { label: 'Готово', value: 4 },
    ]);
  });
});

describe('extensionVersionText', () => {
  it('неизвестна, совпадает, расходится со сборкой', () => {
    expect(extensionVersionText({ version: null, seenAt: null, built: '0.6.1' })).toEqual({
      text: 'Версия плагина: пока неизвестна — сохраните страницу или нажмите «Проверить соединение» в настройках плагина. Собрана версия 0.6.1.',
      problem: false,
    });
    const same = extensionVersionText({ version: '0.6.1', seenAt: '2026-11-23T11:10:00.000Z', built: '0.6.1' });
    expect(same.problem).toBe(false);
    expect(same.text).toMatch(/^Версия плагина: 0\.6\.1 \(запрос .+\)\.$/);
    const old = extensionVersionText({ version: '0.5.0', seenAt: null, built: '0.6.1' });
    expect(old).toEqual({ text: 'Версия плагина: 0.5.0. Собрана 0.6.1 — перезагрузите плагин в about:debugging.', problem: true });
    expect(extensionVersionText({ version: '0.6.1', seenAt: null, built: null }).problem).toBe(false);
  });
});
