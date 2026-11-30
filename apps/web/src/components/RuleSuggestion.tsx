import { useState } from 'react';
import type { RuleSuggestion } from '@workdesk/shared';
import { m } from '../i18n';
import { addRule, applyRule, dismissRule } from '../api';
import { ruleSavedText, ruleAppliedText, ruleApplyText, ruleDismissedText, ruleSuggestionText } from '../format';

/** Предложение «Всегда так для этого домена?»: создать/перенести правило, применить к сохранённым, отказ. */
export function RuleSuggestionBlock({ suggestion, onHide }: { suggestion: RuleSuggestion; onHide(): void }) {
  const [phase, setPhase] = useState<'offer' | 'apply' | 'done' | 'dismissed'>('offer');
  const [affected, setAffected] = useState(0);
  const [updated, setUpdated] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const domain = suggestion.domain;

  const save = () => {
    setBusy(true);
    setFailed(false);
    addRule(domain, suggestion.type, suggestion.kind === 'move')
      .then((r) => {
        if (r.affected > 0) {
          setAffected(r.affected);
          setPhase('apply');
        } else {
          setPhase('done');
        }
      })
      .catch(() => setFailed(true))
      .finally(() => setBusy(false));
  };

  const apply = () => {
    setBusy(true);
    setFailed(false);
    applyRule(domain)
      .then((r) => {
        setUpdated(r.updated);
        setPhase('done');
      })
      .catch(() => setFailed(true))
      .finally(() => setBusy(false));
  };

  const dismiss = () => {
    setBusy(true);
    setFailed(false);
    dismissRule(domain)
      .then(() => setPhase('dismissed'))
      .catch(() => setFailed(true))
      .finally(() => setBusy(false));
  };

  return (
    <div className="rule-suggestion" data-kind={suggestion.kind}>
      {phase === 'offer' ? (
        <>
          <p className="rule-suggestion-text">{ruleSuggestionText(suggestion)}</p>
          <div className="rule-actions">
            <button type="button" className="rule-save" disabled={busy} onClick={save}>
              {suggestion.kind === 'move' ? m().rules.move : m().rules.makeRule}
            </button>
            <button type="button" className="rule-no" disabled={busy} onClick={onHide}>
              {m().common.no}
            </button>
            <button type="button" className="rule-dismiss" disabled={busy} onClick={dismiss}>
              {m().rules.dontSuggest(domain)}
            </button>
          </div>
        </>
      ) : null}
      {phase === 'apply' ? (
        <>
          <p className="rule-suggestion-text">{ruleApplyText(affected, suggestion.type)}</p>
          <div className="rule-actions">
            <button type="button" className="rule-apply" disabled={busy} onClick={apply}>
              {m().common.apply}
            </button>
            <button type="button" className="rule-no" disabled={busy} onClick={onHide}>
              {m().common.no}
            </button>
          </div>
        </>
      ) : null}
      {phase === 'done' ? <p className="rule-suggestion-text rule-done">{updated === null ? ruleSavedText() : ruleAppliedText(updated)}</p> : null}
      {phase === 'dismissed' ? <p className="rule-suggestion-text rule-dismissed">{ruleDismissedText(domain)}</p> : null}
      {failed ? <p className="hint problem">{m().rules.saveFailed}</p> : null}
    </div>
  );
}
