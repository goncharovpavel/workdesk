import { useEffect, useState } from 'react';
import { RULE_TYPES, type FullRecord, type ProcessingState, type RuleSuggestion, type RuleType, type TypeSource } from '@workdesk/shared';
import { changeType } from '../api';
import { typeSourceLabel } from '../format';
import { m } from '../i18n';
import { RuleSuggestionBlock } from './RuleSuggestion';

export type TypeChange = { type: RuleType; typeSource: 'manual'; processing: ProcessingState };

/**
 * Тип закладки в карточке: список из пяти типов и подпись источника в одной строке. Ручной выбор главнее правил и AI;
 * после смены сервер заново ставит AI-обработку, а в ответе приходит предложение правила для домена.
 */
export function TypeControl({ record, onChange }: { record: FullRecord; onChange(change: TypeChange): void }) {
  const [type, setType] = useState<RuleType | null>((record.type as RuleType | null) ?? null);
  const [source, setSource] = useState<TypeSource | null>(record.typeSource);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [suggestion, setSuggestion] = useState<RuleSuggestion | null>(null);

  // Опрос карточки приносит новый тип после обработки, но ручной выбор и предложение не сбрасывает.
  useEffect(() => {
    setType((record.type as RuleType | null) ?? null);
    setSource(record.typeSource);
  }, [record.id, record.type, record.typeSource]);

  const choose = (value: string) => {
    const next = value as RuleType;
    const previous = type;
    // Новый выбор типа отменяет прежнее предложение: иначе «Применить» относилось бы к старому правилу.
    setSuggestion(null);
    setBusy(true);
    setFailed(false);
    changeType(record.id, next)
      .then((r) => {
        setType(r.type);
        setSource(r.typeSource);
        setSuggestion(r.suggestion);
        onChange({ type: r.type, typeSource: r.typeSource, processing: r.processing });
      })
      .catch(() => {
        setFailed(true);
        setType(previous);
      })
      .finally(() => setBusy(false));
  };

  return (
    <div className="type-control">
      <div className="type-line">
        <label className="type-row">
          <span className="type-caption">{m().rules.typeCaption}</span>
          <select className="type-select" value={type ?? ''} disabled={busy} onChange={(e) => choose(e.target.value)} aria-label={m().rules.typeLabelAria}>
            <option value="" disabled>
              {m().rules.typeNone}
            </option>
            {RULE_TYPES.map((t) => (
              <option key={t} value={t}>
                {m().types[t]}
              </option>
            ))}
          </select>
        </label>
        <span className="type-sep">·</span>
        <span className="type-source">{typeSourceLabel(source, type)}</span>
      </div>
      {failed ? <p className="hint problem type-error">{m().rules.typeFailed}</p> : null}
      {suggestion ? (
        <RuleSuggestionBlock
          key={`${suggestion.kind}:${suggestion.domain}:${suggestion.type}`}
          suggestion={suggestion}
          onHide={() => setSuggestion(null)}
        />
      ) : null}
    </div>
  );
}
