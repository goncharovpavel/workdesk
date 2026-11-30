import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  aiStateLabel,
  discussionLabel,
  feedGroup,
  feedGroups,
  formatBytes,
  formatDate,
  formatDateTime,
  itemMarks,
  listDate,
  lookingText,
  moreSourcesText,
  noteHeading,
  pageTextLabel,
  pluralComments,
  privacyNotice,
  recordMeta,
  recordMetaText,
  recordsLineText,
  ruleApplyText,
  ruleSuggestionText,
  savedLabel,
  typeLabel,
  wordCountLabel,
} from '../src/format';
import { setLang } from '../src/i18n';

const NOW = new Date(2026, 10, 30, 15, 0, 0);
const at = (days: number, hour = 10) => new Date(2026, 10, 30 - days, hour, 5, 0).toISOString();

describe('format на английском', () => {
  beforeEach(() => setLang('en'));
  afterEach(() => setLang('ru'));

  it('даты и группы ленты', () => {
    expect(formatDate(new Date(2026, 2, 1, 12).toISOString())).toBe('March 1, 2026');
    expect(feedGroup(at(0), NOW)).toBe('Today');
    expect(feedGroup(at(1), NOW)).toBe('Yesterday');
    expect(feedGroup(at(3), NOW)).toBe('This week');
    expect(feedGroup(at(20), NOW)).toBe('November');
    expect(feedGroup(new Date(2025, 8, 3).toISOString(), NOW)).toBe('September 2025');
    expect(feedGroup('bad', NOW)).toBe('No date');
    expect(feedGroups([{ createdAt: at(0) }, { createdAt: at(1) }], NOW).map((g) => g.label)).toEqual(['Today', 'Yesterday']);
  });

  it('listDate: время, сегодня/вчера, день недели, день и месяц', () => {
    expect(listDate(at(0, 9), NOW)).toMatch(/^9:05\s?AM$/);
    expect(listDate(at(0, 9), NOW, { grouped: false })).toMatch(/^today, 9:05\s?AM$/);
    expect(listDate(at(1, 14), NOW, { grouped: false })).toMatch(/^yesterday, 2:05\s?PM$/);
    expect(listDate(at(3, 9), NOW)).toMatch(/^\w{3}, 9:05\s?AM$/);
    expect(listDate(new Date(2026, 8, 3, 9).toISOString(), NOW)).toBe('September 3');
    expect(listDate(new Date(2025, 8, 3, 9).toISOString(), NOW)).toBe('September 3, 2025');
    expect(formatDateTime(new Date(2026, 2, 1, 14, 5).toISOString())).toMatch(/^March 1, 2026, 2:05\s?PM$/);
  });

  it('склонения и подписи', () => {
    expect([1, 2, 5, 21].map(pluralComments)).toEqual(['comment', 'comments', 'comments', 'comments']);
    expect(discussionLabel({ savedComments: 3, totalComments: 10 } as never)).toBe('saved 3 of 10 comments');
    expect(discussionLabel({ savedComments: 1, totalComments: null } as never)).toBe('saved 1 comment');
    expect(lookingText(1)).toBe('Looking at 1 item');
    expect(lookingText(5)).toBe('Looking at 5 items');
    expect(moreSourcesText(2)).toBe('2 more items viewed');
    expect(wordCountLabel(1)).toBe('~1 word');
    expect(wordCountLabel(104)).toBe('~100 words');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(0)).toBe('0 B');
  });

  it('типы, метки и строки сведений', () => {
    expect(['article', 'discussion', 'service', 'tool', 'note', 'other'].map((t) => typeLabel(t as never))).toEqual(['article', 'discussion', 'service', 'tool', 'note', 'other']);
    expect(itemMarks({ kind: 'bookmark', readLater: true, cardOnly: true, textTruncated: false, discussion: null })).toEqual(['read later', 'card only']);
    expect(recordMetaText({ kind: 'bookmark', type: 'article', host: 'example.com', noteSource: null, createdAt: at(0), readLater: true, match: 'meaning' }, '9:05 AM')).toBe(
      'example.com · article · 9:05 AM · read later · by meaning',
    );
    expect(recordMeta({ kind: 'note', type: 'note', host: null, noteSource: 'selection', createdAt: at(0) }, 'x').map((p) => p.text)).toEqual(['note', 'from selection', 'x']);
    expect(noteHeading({ noteSource: null, recordTitle: null, text: '', isNew: true })).toBe('New note');
    expect(noteHeading({ noteSource: null, recordTitle: null, text: '', isNew: false })).toBe('Note');
    expect(savedLabel(new Date(2026, 2, 1, 12).toISOString(), new Date(2026, 2, 3, 12).toISOString())).toBe('Saved March 1, 2026 · updated March 3, 2026');
    expect(pageTextLabel({ cardOnly: false, createdAt: new Date(2026, 10, 22, 12).toISOString(), refreshedAt: null })).toBe('Page text · saved November 22');
  });

  it('правила, приватность, настройки', () => {
    expect(ruleApplyText(3, 'tool')).toContain('Apply to the other 3 items from this domain?');
    expect(ruleSuggestionText({ kind: 'add', domain: 'a.com', type: 'tool' } as never)).toBe('Always do this for this domain? Make a.com → tool a rule?');
    expect(privacyNotice(true, null, true)?.text).toBe('In time: AI has not received this text.');
    expect(aiStateLabel({ configured: true, model: 'm1' } as never, null)).toBe('Configured (m1)');
    expect(recordsLineText({ total: 3, ready: 3, queued: 0, failed: 0 } as never, { bookmarks: 2, notes: 1 })).toBe('3 items (2 bookmarks, 1 note), all processed');
  });
});
