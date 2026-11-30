import { useCallback, useEffect, useState } from 'react';
import { RULE_TYPES, TYPE_LABELS, type RuleType, type RulesResponse } from '@workdesk/shared';
import { addRule, applyRule, deleteRule, fetchRules, HttpError, undismissRule } from '../api';
import {
  BAD_DOMAIN_TEXT,
  ruleAppliedText,
  rulesConflictText,
  rulesDeleteText,
  rulesEditorApplyText,
  rulesExistsText,
} from '../format';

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
          setNotice(BAD_DOMAIN_TEXT);
        } else if (err instanceof HttpError && err.status === 409) {
          const body = (err.payload ?? {}) as { domain?: unknown; type?: unknown };
          const current = (RULE_TYPES as readonly string[]).includes(String(body.type)) ? (body.type as RuleType) : null;
          if (current) setConflict({ domain: typeof body.domain === 'string' ? body.domain : value, current, next });
          else setNotice('Не удалось сохранить правило');
        } else {
          setNotice('Не удалось сохранить правило');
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
      .catch(() => setNotice('Не удалось удалить правило'))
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
      .catch(() => setNotice('Не удалось применить правило'))
      .finally(() => setBusy(false));
  };

  const undismiss = (value: string) => {
    setBusy(true);
    undismissRule(value)
      .then(() => load())
      .catch(() => setNotice('Не удалось отменить отказ'))
      .finally(() => setBusy(false));
  };

  // Одна таблица: по типу (в порядке RULE_TYPES), затем по домену.
  const rules = [...(data?.rules ?? [])].sort((a, b) => RULE_TYPES.indexOf(a.type) - RULE_TYPES.indexOf(b.type) || a.domain.localeCompare(b.domain));

  return (
    <div className="rules-editor">
      <p className="hint">
        Тип по домену ставится без AI. Поддомены наследуют правило, более точное важнее: <code>gist.github.com</code> сильнее <code>github.com</code>.
      </p>
      {failed ? <p className="hint problem">Сервер недоступен</p> : null}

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
                    aria-label={`Тип для ${rule.domain}`}
                    onChange={(e) => changeType(rule, e.target.value as RuleType)}
                  >
                    {RULE_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {TYPE_LABELS[t]}
                      </option>
                    ))}
                  </select>
                </td>
                <td>
                  <button type="button" className="rule-delete" aria-label={`Удалить правило для ${rule.domain}`} disabled={busy} onClick={() => remove(rule.domain)}>
                    ×
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {data !== null && rules.length === 0 ? <p className="hint">Правил пока нет.</p> : null}

      <div className="rule-add">
        <input
          className="rule-domain-input"
          value={domain}
          maxLength={2048}
          placeholder="домен или ссылка"
          aria-label="Домен или ссылка"
          onChange={(e) => setDomain(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') submit();
          }}
        />
        <select className="rule-add-type" value={type} disabled={busy} aria-label="Тип правила" onChange={(e) => setType(e.target.value as RuleType)}>
          {RULE_TYPES.map((t) => (
            <option key={t} value={t}>
              {TYPE_LABELS[t]}
            </option>
          ))}
        </select>
        <button type="button" className="rule-add-button" disabled={busy} onClick={submit}>
          Добавить
        </button>
      </div>

      {conflict ? (
        <div className="rule-conflict">
          <p>{rulesConflictText(conflict.domain, conflict.current, conflict.next)}</p>
          <div className="rule-actions">
            <button type="button" className="rule-move" disabled={busy} onClick={() => add(conflict.domain, conflict.next, true)}>
              Перенести
            </button>
            <button type="button" className="rule-cancel" disabled={busy} onClick={() => setConflict(null)}>
              Отмена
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
              Применить
            </button>
            <button type="button" className="rule-later" disabled={busy} onClick={() => setApplyPrompt(null)}>
              Не сейчас
            </button>
          </div>
        </div>
      ) : null}

      {data && data.dismissed.length > 0 ? (
        <div className="dismissed-rules">
          <h3>Не предлагать правило для</h3>
          <ul className="dismissed-list">
            {data.dismissed.map((d) => (
              <li key={d.domain} className="dismissed-item" data-domain={d.domain}>
                <span className="rule-domain">{d.domain}</span>
                <button type="button" className="undismiss" disabled={busy} onClick={() => undismiss(d.domain)}>
                  Отменить отказ
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
