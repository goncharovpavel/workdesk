import type { RuleType } from './ai';

/** Правила по доменам: нормализация ввода и выбор правила для хоста. */

export type DomainRule = { domain: string; type: RuleType };

const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;

/**
 * Целый URL или домен → домен в нижнем регистре, без `www.`, без порта и точки в конце.
 * Неверный ввод (пусто, пробелы внутри, IP-адрес, одна метка, неверные символы) → null.
 */
export function normalizeDomain(input: string): string | null {
  let value = input.trim().toLowerCase();
  if (value === '' || /\s/.test(value)) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//.test(value)) {
    try {
      value = new URL(value).hostname;
    } catch {
      return null;
    }
  } else {
    // Домен с путём, запросом или портом: «example.com/path», «example.com:8080».
    value = value.split(/[/?#]/, 1)[0] ?? '';
    const at = value.lastIndexOf('@');
    if (at >= 0) value = value.slice(at + 1);
    value = value.replace(/:\d*$/, '');
  }
  value = value.replace(/\.+$/, '');
  if (value.startsWith('www.')) value = value.slice(4);
  if (value.length === 0 || value.length > 253) return null;
  const labels = value.split('.');
  if (labels.length < 2) return null;
  if (!labels.every((l) => LABEL.test(l))) return null;
  // IPv4 — не домен.
  if (labels.every((l) => /^\d+$/.test(l))) return null;
  return value;
}

/**
 * Правило для хоста: поддомены наследуют правило домена, побеждает самое точное (длинное) совпадение.
 * Совпадение — только по границе метки: `notreddit.com` не подходит под `reddit.com`.
 */
export function matchDomainRule<R extends { domain: string }>(host: string | null | undefined, rules: readonly R[]): R | null {
  if (!host) return null;
  const h = host.toLowerCase().replace(/\.+$/, '');
  let best: R | null = null;
  for (const rule of rules) {
    const d = rule.domain;
    if (h === d || h.endsWith(`.${d}`)) {
      if (!best || d.length > best.domain.length) best = rule;
    }
  }
  return best;
}
