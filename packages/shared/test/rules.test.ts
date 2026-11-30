import { describe, expect, it } from 'vitest';
import {
  RECORD_FILTERS,
  parseRecordFilter,
  ruleSuggestion,
  validateDismissRequest,
  validateRuleRequest,
  validateTypeChange,
  type RuleItem,
} from '../src';

const rule = (domain: string, type: RuleItem['type']): RuleItem => ({ domain, type, createdAt: '2026-01-01T00:00:00.000Z' });
const rules = [rule('github.com', 'tool'), rule('medium.com', 'article'), rule('example.com', 'article')];
const dismissed = [{ domain: 'medium.com' }];

describe('ruleSuggestion', () => {
  it('нет правила — создать для домена без www.', () => {
    expect(ruleSuggestion({ host: 'www.example.org', type: 'service', rules, dismissed })).toEqual({ kind: 'create', domain: 'example.org', type: 'service' });
  });

  it('точное правило с другим типом — перенос с прежним типом', () => {
    expect(ruleSuggestion({ host: 'example.com', type: 'service', rules, dismissed })).toEqual({ kind: 'move', domain: 'example.com', from: 'article', type: 'service' });
  });

  it('правило родителя с другим типом — новое правило для поддомена', () => {
    expect(ruleSuggestion({ host: 'gist.github.com', type: 'article', rules, dismissed })).toEqual({ kind: 'create', domain: 'gist.github.com', type: 'article' });
  });

  it('самое точное правило уже с этим типом — предложения нет', () => {
    expect(ruleSuggestion({ host: 'gist.github.com', type: 'tool', rules, dismissed })).toBeNull();
    expect(ruleSuggestion({ host: 'www.example.com', type: 'article', rules, dismissed })).toBeNull();
  });

  it('отказ для родительского домена действует на поддомены', () => {
    expect(ruleSuggestion({ host: 'blog.medium.com', type: 'discussion', rules, dismissed })).toBeNull();
    expect(ruleSuggestion({ host: 'medium.com', type: 'discussion', rules, dismissed })).toBeNull();
  });

  it('IP, localhost, пустой хост — предложения нет', () => {
    expect(ruleSuggestion({ host: '192.168.0.1', type: 'service', rules, dismissed })).toBeNull();
    expect(ruleSuggestion({ host: 'localhost', type: 'service', rules, dismissed })).toBeNull();
    expect(ruleSuggestion({ host: '', type: 'service', rules, dismissed })).toBeNull();
    expect(ruleSuggestion({ host: null, type: 'service', rules, dismissed })).toBeNull();
  });
});

describe('проверка тел', () => {
  it('смена типа: только пять типов правил', () => {
    expect(validateTypeChange({ type: 'service' })).toEqual({ ok: true, value: { type: 'service' } });
    expect(validateTypeChange({ type: 'note' }).ok).toBe(false);
    expect(validateTypeChange({ type: 'garbage' }).ok).toBe(false);
    expect(validateTypeChange(null).ok).toBe(false);
  });

  it('правило: домен-строка до 2048, тип правила, move — только boolean', () => {
    expect(validateRuleRequest({ domain: 'https://www.example.org/path?x=1', type: 'tool' })).toMatchObject({ ok: true, value: { domain: 'https://www.example.org/path?x=1', type: 'tool' } });
    expect(validateRuleRequest({ domain: 'example.org', type: 'service', move: true })).toMatchObject({ ok: true });
    expect(validateRuleRequest({ domain: '', type: 'service' }).ok).toBe(false);
    expect(validateRuleRequest({ domain: 'x'.repeat(2049), type: 'service' }).ok).toBe(false);
    expect(validateRuleRequest({ domain: 'example.org', type: 'note' }).ok).toBe(false);
    expect(validateRuleRequest({ domain: 'example.org', type: 'service', move: 'yes' }).ok).toBe(false);
  });

  it('отказ: домен-строка до 2048', () => {
    expect(validateDismissRequest({ domain: 'medium.com' })).toEqual({ ok: true, value: { domain: 'medium.com' } });
    expect(validateDismissRequest({ domain: 'x'.repeat(2049) }).ok).toBe(false);
    expect(validateDismissRequest({}).ok).toBe(false);
  });
});

describe('фильтр', () => {
  it('все значения RecordFilter и неизвестное', () => {
    for (const f of RECORD_FILTERS) expect(parseRecordFilter(f)).toBe(f);
    expect(parseRecordFilter('')).toBe('all');
    expect(parseRecordFilter(null)).toBe('all');
    expect(parseRecordFilter('later')).toBeNull();
    expect(parseRecordFilter('bad')).toBeNull();
  });
});
