import { describe, expect, it } from 'vitest';
import { matchDomainRule, normalizeDomain } from '../src/domains';

describe('normalizeDomain', () => {
  it('целый URL → домен', () => {
    expect(normalizeDomain('https://www.reddit.com/r/foo/comments/1?x=1#c')).toBe('reddit.com');
    expect(normalizeDomain('http://gist.github.com/user/abc')).toBe('gist.github.com');
  });
  it('www., регистр, точка в конце', () => {
    expect(normalizeDomain('WWW.Habr.COM')).toBe('habr.com');
    expect(normalizeDomain('medium.com.')).toBe('medium.com');
    expect(normalizeDomain('  news.ycombinator.com  ')).toBe('news.ycombinator.com');
  });
  it('порт и путь без схемы', () => {
    expect(normalizeDomain('example.com:8080')).toBe('example.com');
    expect(normalizeDomain('https://example.com:8443/a')).toBe('example.com');
    expect(normalizeDomain('example.com/path?q=1')).toBe('example.com');
  });
  it('неверное → null', () => {
    for (const bad of ['', '   ', 'localhost', 'exa mple.com', 'пример', '-bad.com', 'bad-.com', 'a..b', '127.0.0.1', 'https://', 'foo_bar.com']) {
      expect(normalizeDomain(bad), bad).toBeNull();
    }
  });
});

describe('matchDomainRule', () => {
  const rules = [
    { domain: 'reddit.com', type: 'discussion' as const },
    { domain: 'github.com', type: 'tool' as const },
    { domain: 'gist.github.com', type: 'other' as const },
  ];
  it('поддомен наследует правило', () => {
    expect(matchDomainRule('old.reddit.com', rules)?.domain).toBe('reddit.com');
    expect(matchDomainRule('www.reddit.com', rules)?.domain).toBe('reddit.com');
    expect(matchDomainRule('reddit.com', rules)?.domain).toBe('reddit.com');
  });
  it('более точное побеждает, порядок правил не важен', () => {
    expect(matchDomainRule('gist.github.com', rules)?.type).toBe('other');
    expect(matchDomainRule('gist.github.com', [...rules].reverse())?.type).toBe('other');
    expect(matchDomainRule('api.github.com', rules)?.type).toBe('tool');
  });
  it('совпадение только по границе метки', () => {
    expect(matchDomainRule('notreddit.com', rules)).toBeNull();
    expect(matchDomainRule('reddit.com.evil.org', rules)).toBeNull();
    expect(matchDomainRule('fixtures.test', rules)).toBeNull();
    expect(matchDomainRule(null, rules)).toBeNull();
  });
});
