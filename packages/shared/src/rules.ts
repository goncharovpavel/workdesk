import type { RuleItem, RuleType } from './ai';
import { isRecord } from './capture';
import { matchDomainRule, normalizeDomain, type DomainRule } from './domains';

/** Правила по доменам: предложение после ручной смены типа, проверка тел запросов, типы ответов. */

export const RULE_DOMAIN_MAX = 2048;

export type RuleDismissal = { domain: string; createdAt: string };
export type RulesResponse = { rules: RuleItem[]; dismissed: RuleDismissal[] };

export type RuleSuggestion =
  | { kind: 'create'; domain: string; type: RuleType }
  | { kind: 'move'; domain: string; from: RuleType; type: RuleType };

export type RuleChangeResponse = { rule: RuleItem; from: RuleType | null; affected: number };
export type RuleApplyResponse = { updated: number };
export type DismissedResponse = { dismissed: RuleDismissal[] };
export type DismissResponse = { domain: string };

export type SuggestionInput = {
  host: string | null | undefined;
  type: RuleType;
  rules: readonly Pick<RuleItem, 'domain' | 'type'>[];
  dismissed: readonly Pick<RuleDismissal, 'domain'>[];
};

/**
 * «Всегда так для этого домена?» после ручной смены типа.
 * - нет хоста, домен не прошёл проверку или для домена/родителя есть отказ — null;
 * - самое точное правило уже даёт выбранный тип — null;
 * - правило ровно для домена с другим типом — перенос; иначе — новое правило для домена.
 */
export function ruleSuggestion({ host, type, rules, dismissed }: SuggestionInput): RuleSuggestion | null {
  const domain = normalizeDomain(host ?? '');
  if (!domain) return null;
  if (matchDomainRule(host, dismissed)) return null;
  const best = matchDomainRule(host, rules);
  if (best && best.type === type) return null;
  const exact = rules.find((r) => r.domain === domain);
  if (exact && exact.type !== type) return { kind: 'move', domain, from: exact.type, type };
  return { kind: 'create', domain, type };
}

type Fail = { ok: false; error: string };
const fail = (error: string): Fail => ({ ok: false, error });

export type TypeChangeRequest = { type: RuleType };
export const RULE_TYPES_SET: readonly string[] = ['article', 'discussion', 'service', 'tool', 'other'];

/** `PUT /api/records/:id/type`: только тип правила, без заметки и мусора. */
export function validateTypeChange(body: unknown): { ok: true; value: TypeChangeRequest } | Fail {
  if (!isRecord(body)) return fail('body');
  if (typeof body.type !== 'string' || !RULE_TYPES_SET.includes(body.type)) return fail('type');
  return { ok: true, value: { type: body.type as RuleType } };
}

export type RuleRequest = { domain: string; type: RuleType; move?: boolean };

/** `POST /api/rules`: домен или URL до 2048 символов, тип правила, `move` — только boolean. */
export function validateRuleRequest(body: unknown): { ok: true; value: RuleRequest } | Fail {
  if (!isRecord(body)) return fail('body');
  if (typeof body.domain !== 'string') return fail('domain');
  const domain = body.domain.trim();
  if (domain.length === 0 || domain.length > RULE_DOMAIN_MAX) return fail('domain');
  if (typeof body.type !== 'string' || !RULE_TYPES_SET.includes(body.type)) return fail('type');
  if (body.move !== undefined && typeof body.move !== 'boolean') return fail('move');
  return { ok: true, value: { domain, type: body.type as RuleType, ...(body.move === undefined ? {} : { move: body.move }) } };
}

export type DismissRequest = { domain: string };

/** `POST /api/rules/dismissed`: домен или URL до 2048 символов. */
export function validateDismissRequest(body: unknown): { ok: true; value: DismissRequest } | Fail {
  if (!isRecord(body)) return fail('body');
  if (typeof body.domain !== 'string') return fail('domain');
  const domain = body.domain.trim();
  if (domain.length === 0 || domain.length > RULE_DOMAIN_MAX) return fail('domain');
  return { ok: true, value: { domain } };
}

export type RuleDomain = DomainRule;
