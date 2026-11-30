import { useCallback, useEffect, useState } from 'react';
import { RULE_TYPES, type RuleType, type RulesResponse } from '@workdesk/shared';
import { addRule, applyRule, deleteRule, fetchRules, HttpError, undismissRule } from '../api';
import {
  badDomainText,
  ruleAppliedText,
  rulesConflictText,
  rulesDeleteText,
  rulesEditorApplyText,
  rulesExistsText,
} from '../format';
import { m } from '../i18n';

type Conflict = { domain: string; current: RuleType; next: RuleType };
type ApplyPrompt = { domain: string; type: RuleType; n: number };

/** Настройки → «Правила по доменам»: добавить, перенести, удалить, применить к сохранённым, отказы. */
export function RulesEditor() {
  const [data, setData] = useState<RulesResponse | null>(null);
  const [failed, setFailed] = useState(false);
  const [domain, setDomain] = useState('');
  const [type, setType] = useState<RuleType>('article');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [applyPrompt, setApplyPrompt] = useState<ApplyPrompt | null>(null);

  const load = useCallback((signal?: AbortSignal) => {
    fetchRules(signal)
      .then((r) => {
        setData(r);
        setFailed(false);
      })
      .catch(() => {
        if (!signal?.aborted) setFailed(true);
      });
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const add = (value: string, next: RuleType, move: boolean) => {
    setBusy(true);
    setNotice(null);
    addRule(value, next, move)
      .then((r) => {
        setConflict(null);
        setDomain('');
        setNotice(r.from === r.rule.type ? rulesExistsText(r.rule.domain, r.rule.type) : null);
        // Предложение применить не теряется после «Не сейчас»: повторное добавление того же типа
        // тоже возвращает affected > 0, и правило можно применить к уже сохранённым записям.
        if (r.affected > 0) setApplyPrompt({ domain: r.rule.domain, type: r.rule.type, n: r.affected });
        else setApplyPrompt(null);
        load();
      })
      .catch((err: unknown) => {
        if (err instanceof HttpError && err.status === 400) {
          setNotice(badDomainText());
        } else if (err instanceof HttpError && err.status === 409) {
          const body = (err.payload ?? {}) as { domain?: unknown; type?: unknown };
          const current = (RULE_TYPES as readonly string[]).includes(String(body.type)) ? (body.type as RuleType) : null;
          if (current) setConflict({ domain: typeof body.domain === 'string' ? body.domain : value, current, next });
          else setNotice(m().rules.saveFailed);
        } else {
          setNotice(m().rules.saveFailed);
        }
      })
      .finally(() => setBusy(false));
  };

  const submit = () => {
    if (domain.trim() === '') return;
    add(domain.trim(), type, false);
  };

  const changeType = (rule: { domain: string; type: RuleType }, next: RuleType) => {
    if (next !== rule.type) add(rule.domain, next, true);
  };

  const remove = (ruleDomain: string) => {
    if (!window.confirm(rulesDeleteText(ruleDomain))) return;
    setBusy(true);
    deleteRule(ruleDomain)
      .then(() => load())
      .catch(() => setNotice(m().rules.deleteFailed))
      .finally(() => setBusy(false));
  };

  const apply = () => {
    if (!applyPrompt) return;
    setBusy(true);
    applyRule(applyPrompt.domain)
      .then((r) => {
        setNotice(ruleAppliedText(r.updated));
        setApplyPrompt(null);
        load();
      })
      .catch(() => setNotice(m().rules.applyFailed))
      .finally(() => setBusy(false));
  };

  const undismiss = (value: string) => {
    setBusy(true);
    undismissRule(value)
      .then(() => load())
      .catch(() => setNotice(m().rules.undismissFailed))
      .finally(() => setBusy(false));
  };

  // Одна таблица: по типу (в порядке RULE_TYPES), затем по домену.
  const rules = [...(data?.rules ?? [])].sort((a, b) => RULE_TYPES.indexOf(a.type) - RULE_TYPES.indexOf(b.type) || a.domain.localeCompare(b.domain));

  return (
    <div className="rules-editor">
      <p className="hint">
        {m().rules.intro} <code>gist.github.com</code> {m().rules.introStronger} <code>github.com</code>.
      </p>
      {failed ? <p className="hint problem">{m().common.serverUnavailable}</p> : null}

      {rules.length > 0 ? (
        <table className="rules-table">
          <tbody>
            {rules.map((rule) => (
              <tr key={rule.domain} className="rule-item" data-domain={rule.domain} data-rule-type={rule.type}>
                <td className="rule-domain">{rule.domain}</td>
                <td>
                  <select
                    className="rule-select"
                    value={rule.type}
                    disabled={busy}
                    aria-label={m().rules.typeFor(rule.domain)}
                    onChange={(e) => changeType(rule, e.target.value as RuleType)}
                  >
                    {RULE_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {m().types[t]}
                      </option>
                    ))}
                  </select>
                </td>
                <td>
                  <button type="button" className="rule-delete" aria-label={m().rules.deleteFor(rule.domain)} disabled={busy} onClick={() => remove(rule.domain)}>
                    ×
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {data !== null && rules.length === 0 ? <p className="hint">{m().rules.empty}</p> : null}

      <div className="rule-add">
        <input
          className="rule-domain-input"
          value={domain}
          maxLength={2048}
          placeholder={m().rules.domainPlaceholder}
          aria-label={m().rules.domainLabel}
          onChange={(e) => setDomain(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') submit();
          }}
        />
        <select className="rule-add-type" value={type} disabled={busy} aria-label={m().rules.typeLabel} onChange={(e) => setType(e.target.value as RuleType)}>
          {RULE_TYPES.map((t) => (
            <option key={t} value={t}>
              {m().types[t]}
            </option>
          ))}
        </select>
        <button type="button" className="rule-add-button" disabled={busy} onClick={submit}>
          {m().rules.add}
        </button>
      </div>

      {conflict ? (
        <div className="rule-conflict">
          <p>{rulesConflictText(conflict.domain, conflict.current, conflict.next)}</p>
          <div className="rule-actions">
            <button type="button" className="rule-move" disabled={busy} onClick={() => add(conflict.domain, conflict.next, true)}>
              {m().rules.move}
            </button>
            <button type="button" className="rule-cancel" disabled={busy} onClick={() => setConflict(null)}>
              {m().common.cancel}
            </button>
          </div>
        </div>
      ) : null}

      {notice ? <p className="hint rule-notice">{notice}</p> : null}

      {applyPrompt ? (
        <div className="rule-apply-prompt">
          <p>{rulesEditorApplyText(applyPrompt.n, applyPrompt.domain, applyPrompt.type)}</p>
          <div className="rule-actions">
            <button type="button" className="rule-apply" disabled={busy} onClick={apply}>
              {m().common.apply}
            </button>
            <button type="button" className="rule-later" disabled={busy} onClick={() => setApplyPrompt(null)}>
              {m().rules.notNow}
            </button>
          </div>
        </div>
      ) : null}

      {data && data.dismissed.length > 0 ? (
        <div className="dismissed-rules">
          <h3>{m().rules.dismissedTitle}</h3>
          <ul className="dismissed-list">
            {data.dismissed.map((d) => (
              <li key={d.domain} className="dismissed-item" data-domain={d.domain}>
                <span className="rule-domain">{d.domain}</span>
                <button type="button" className="undismiss" disabled={busy} onClick={() => undismiss(d.domain)}>
                  {m().rules.undismiss}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
