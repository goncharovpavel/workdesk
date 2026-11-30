import { describe, expect, it } from 'vitest';
import {
  BAD_DOMAIN_TEXT,
  dativeRecords,
  genitiveRecords,
  recordsWillGet,
  ruleAppliedText,
  ruleApplyText,
  ruleDismissedText,
  rulesConflictText,
  rulesDeleteText,
  rulesEditorApplyText,
  rulesExistsText,
  ruleSuggestionText,
  typeSourceLabel,
} from '../src/format';
import { FILTER_LABELS, FILTER_PARAM, filterButtonText, filterFromParam } from '../src/components/Filters';

describe('подписи источника типа', () => {
  it('правило, AI, вручную, ещё не определён', () => {
    expect(typeSourceLabel('rule', 'article')).toBe('по правилу домена');
    expect(typeSourceLabel('ai', 'discussion')).toBe('определил AI');
    expect(typeSourceLabel('manual', 'service')).toBe('выбран вручную');
    expect(typeSourceLabel(null, null)).toBe('ещё не определён');
    expect(typeSourceLabel('ai', null)).toBe('ещё не определён');
    expect(typeSourceLabel('note', 'note')).toBe('заметка');
  });
});

describe('тексты предложения правила', () => {
  it('create и move', () => {
    expect(ruleSuggestionText({ kind: 'create', domain: 'example.com', type: 'service' })).toBe('Всегда так для этого домена? Сделать example.com → сервис правилом?');
    expect(ruleSuggestionText({ kind: 'move', domain: 'example.com', from: 'article', type: 'service' })).toBe(
      'Всегда так для этого домена? Перенести example.com из «статья» в «сервис»?',
    );
  });

  it('склонения: к остальным N записям, N записей получат, у N записей', () => {
    expect([1, 2, 5, 11, 21].map(dativeRecords)).toEqual(['записи', 'записям', 'записям', 'записям', 'записи']);
    expect([1, 3, 5, 21].map(recordsWillGet)).toEqual(['1 запись получит', '3 записи получат', '5 записей получат', '21 запись получит']);
    expect([1, 3, 21].map(genitiveRecords)).toEqual(['записи', 'записей', 'записи']);
    expect(ruleApplyText(2, 'service')).toBe('Применить к остальным 2 записям с этого домена? Они получат тип «сервис» и обработаются заново.');
    expect(ruleAppliedText(5)).toBe('Готово: тип изменён у 5 записей.');
    expect(ruleAppliedText(1)).toBe('Готово: тип изменён у 1 записи.');
  });

  it('отказ', () => {
    expect(ruleDismissedText('example.com')).toBe('Больше не предложу для example.com. Отменить отказ можно в настройках.');
  });
});

describe('тексты редактора правил', () => {
  it('400, 409, тот же тип, применение и удаление', () => {
    expect(BAD_DOMAIN_TEXT).toBe('Неверный домен: нужен адрес вида example.com');
    expect(rulesConflictText('example.org', 'tool', 'service')).toBe('«example.org» уже в «инструмент». Перенести в «сервис»?');
    expect(rulesExistsText('example.org', 'article')).toBe('«example.org» уже в «статья».');
    expect([1, 3, 5, 11, 21].map((n) => rulesEditorApplyText(n, 'example.com', 'service'))).toEqual([
      '1 сохранённая запись с example.com получит тип «сервис». Применить?',
      '3 сохранённые записи с example.com получат тип «сервис». Применить?',
      '5 сохранённых записей с example.com получат тип «сервис». Применить?',
      '11 сохранённых записей с example.com получат тип «сервис». Применить?',
      '21 сохранённая запись с example.com получит тип «сервис». Применить?',
    ]);
    expect(rulesDeleteText('example.com')).toBe('Удалить правило example.com? Тип уже сохранённых записей не изменится.');
  });
});

describe('фильтры', () => {
  it('подписи в порядке ленты', () => {
    expect(FILTER_LABELS.map(([f, label]) => `${f}:${label}`)).toEqual([
      'all:Все',
      'article:Статьи',
      'discussion:Обсуждения',
      'service:Сервисы',
      'tool:Инструменты',
      'other:Другое',
      'notes:Заметки',
      'readLater:Прочитать позже',
    ]);
  });

  it('счётчик «Прочитать позже»: 0 — без счётчика, 4 — «· 4», 100 — «· 99+»', () => {
    expect(filterButtonText('readLater', 0)).toBe('Прочитать позже');
    expect(filterButtonText('readLater', 4)).toBe('Прочитать позже · 4');
    expect(filterButtonText('readLater', 100)).toBe('Прочитать позже · 99+');
    expect(filterButtonText('article', 4)).toBe('Статьи');
  });

  it('?f= ↔ RecordFilter, старые notes и later', () => {
    expect(FILTER_PARAM.all).toBeNull();
    expect(FILTER_PARAM.article).toBe('article');
    expect(FILTER_PARAM.notes).toBe('notes');
    expect(FILTER_PARAM.readLater).toBe('later');
    for (const [filter, param] of Object.entries(FILTER_PARAM)) {
      if (param === null) expect(filterFromParam(null)).toBe('all');
      else expect(filterFromParam(param)).toBe(filter);
    }
    expect(filterFromParam('later')).toBe('readLater');
    expect(filterFromParam('notes')).toBe('notes');
    expect(filterFromParam('bad')).toBe('all');
  });
});
