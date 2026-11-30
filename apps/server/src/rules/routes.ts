import type { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import {
  normalizeDomain,
  validateDismissRequest,
  validateRuleRequest,
  type DismissResponse,
  type RuleApplyResponse,
  type RuleChangeResponse,
  type RulesResponse,
} from '@workdesk/shared';
import { readJson } from '../records/routes';
import type { Services } from '../services';

/** `/api/rules*` — редактор правил и отказов в настройках (same-origin, токен плагина — 403). */

const MAX_BODY = 4096;

export function registerRules(app: Hono, s: Services): void {
  app.get('/api/rules', (c) => {
    const body: RulesResponse = { rules: s.rules.list(), dismissed: s.rules.listDismissed() };
    return c.json(body);
  });

  app.post('/api/rules', bodyLimit({ maxSize: MAX_BODY, onError: (c) => c.json({ error: 'body_too_large' }, 413) }), async (c) => {
    const read = await readJson(c);
    if (!read.ok) return c.json({ error: 'bad_json' }, 400);
    const checked = validateRuleRequest(read.body);
    if (!checked.ok) return c.json({ error: 'bad_payload', field: checked.error }, 400);
    const domain = normalizeDomain(checked.value.domain);
    if (!domain) return c.json({ error: 'bad_domain' }, 400);
    const existing = s.rules.get(domain);
    if (existing && existing.type !== checked.value.type && checked.value.move !== true) {
      return c.json({ error: 'rule_exists', domain, type: existing.type }, 409);
    }
    const from = existing?.type ?? null;
    if (!existing || existing.type !== checked.value.type) s.rules.set(domain, checked.value.type);
    const rule = s.rules.get(domain);
    if (!rule) return c.json({ error: 'internal' }, 500);
    const body: RuleChangeResponse = { rule, from, affected: s.rules.affected(domain, checked.value.type) };
    return c.json(body);
  });

  app.post('/api/rules/dismissed', bodyLimit({ maxSize: MAX_BODY, onError: (c) => c.json({ error: 'body_too_large' }, 413) }), async (c) => {
    const read = await readJson(c);
    if (!read.ok) return c.json({ error: 'bad_json' }, 400);
    const checked = validateDismissRequest(read.body);
    if (!checked.ok) return c.json({ error: 'bad_payload', field: checked.error }, 400);
    const domain = s.rules.dismiss(checked.value.domain);
    if (!domain) return c.json({ error: 'bad_domain' }, 400);
    const body: DismissResponse = { domain };
    return c.json(body);
  });

  app.delete('/api/rules/dismissed/:domain', (c) => {
    if (!s.rules.undismiss(c.req.param('domain'))) return c.json({ error: 'not_found' }, 404);
    return c.json({ deleted: true });
  });

  app.delete('/api/rules/:domain', (c) => {
    if (!s.rules.remove(c.req.param('domain'))) return c.json({ error: 'not_found' }, 404);
    return c.json({ deleted: true });
  });

  app.post('/api/rules/:domain/apply', bodyLimit({ maxSize: MAX_BODY, onError: (c) => c.json({ error: 'body_too_large' }, 413) }), (c) => {
    const rule = s.rules.get(c.req.param('domain'));
    if (!rule) return c.json({ error: 'not_found' }, 404);
    const body: RuleApplyResponse = { updated: s.rules.apply(rule.domain, rule.type) };
    return c.json(body);
  });
}
