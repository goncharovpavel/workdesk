import type Database from 'better-sqlite3';
import { matchDomainRule, normalizeDomain, type RuleDismissal, type RuleItem, type RuleType, type TypeSource } from '@workdesk/shared';

/**
 * Правила «домен → тип» в базе. Тип по правилу ставится при приёме и обновлении закладки в той же транзакции.
 * Тип с источником `manual` или `note` правило не трогает. Удаление правила не меняет тип сохранённых записей.
 * `affected`/`apply` считают только закладки, для которых это правило — самое точное, и не трогают ручной выбор.
 */

type RuleRecord = { seq: number; id: string; host: string | null; type: string | null; type_source: TypeSource | null };

export type RulesRepoOptions = {
  /** Переставить задачу `ai` после смены типа (RecordsRepo.schedule с `embed: false`). */
  schedule?: (recordId: string) => void;
};

export class RulesRepo {
  private readonly q;
  private readonly schedule?: (recordId: string) => void;

  constructor(
    readonly db: Database.Database,
    options: RulesRepoOptions = {},
  ) {
    this.schedule = options.schedule;
    this.q = {
      list: db.prepare('SELECT domain, type, created_at AS createdAt FROM domain_rules ORDER BY type, domain'),
      one: db.prepare('SELECT domain, type, created_at AS createdAt FROM domain_rules WHERE domain = ?'),
      upsert: db.prepare(`INSERT INTO domain_rules (domain, type, created_at) VALUES (?, ?, ?)
        ON CONFLICT (domain) DO UPDATE SET type = excluded.type`),
      remove: db.prepare('DELETE FROM domain_rules WHERE domain = ?'),
      dismissed: db.prepare('SELECT domain, created_at AS createdAt FROM rule_dismissals ORDER BY domain'),
      dismiss: db.prepare('INSERT INTO rule_dismissals (domain, created_at) VALUES (?, ?) ON CONFLICT (domain) DO NOTHING'),
      undismiss: db.prepare('DELETE FROM rule_dismissals WHERE domain = ?'),
      bookmark: db.prepare("SELECT seq, id, host, type, type_source FROM records WHERE kind = 'bookmark' ORDER BY seq"),
      bookmarkOne: db.prepare("SELECT seq, id, host, type, type_source FROM records WHERE id = ? AND kind = 'bookmark'"),
      setType: db.prepare("UPDATE records SET type = ?, type_source = 'rule' WHERE id = ?"),
      setSource: db.prepare("UPDATE records SET type_source = 'rule' WHERE id = ?"),
    };
  }

  list(): RuleItem[] {
    return this.q.list.all() as RuleItem[];
  }

  get(input: string): RuleItem | null {
    const domain = normalizeDomain(input);
    return domain === null ? null : ((this.q.one.get(domain) as RuleItem | undefined) ?? null);
  }

  /** Правило для хоста (самое точное) или null. */
  match(host: string | null): RuleItem | null {
    return matchDomainRule(host, this.list());
  }

  listDismissed(): RuleDismissal[] {
    return this.q.dismissed.all() as RuleDismissal[];
  }

  /** Отказ от предложений; возвращает нормализованный домен или null. */
  dismiss(input: string, now: string = new Date().toISOString()): string | null {
    const domain = normalizeDomain(input);
    if (!domain) return null;
    this.q.dismiss.run(domain, now);
    return domain;
  }

  undismiss(input: string): boolean {
    const domain = normalizeDomain(input);
    return domain !== null && this.q.undismiss.run(domain).changes > 0;
  }

  /** Добавить или перенести правило. Неверный домен — null. */
  set(input: string, type: RuleType, now: string = new Date().toISOString()): string | null {
    const domain = normalizeDomain(input);
    if (!domain) return null;
    this.q.upsert.run(domain, type, now);
    return domain;
  }

  remove(input: string): boolean {
    const domain = normalizeDomain(input);
    return domain !== null && this.q.remove.run(domain).changes > 0;
  }

  /** Закладки, для которых правило `domain` — самое точное (по всем правилам сейчас). */
  private underRule(domain: string): RuleRecord[] {
    const rules = this.list();
    return (this.q.bookmark.all() as RuleRecord[]).filter((r) => matchDomainRule(r.host, rules)?.domain === domain);
  }

  /**
   * Сколько сохранённых закладок получат тип правила, если его применить:
   * не ручной выбор и тип ещё не определён или отличается.
   */
  affected(domain: string, type: RuleType): number {
    return this.underRule(domain).filter((r) => r.type_source !== 'manual' && r.type_source !== 'note' && (r.type === null || r.type !== type)).length;
  }

  /**
   * Применить правило к сохранённым закладкам одной транзакцией: тип и `type_source = 'rule'`,
   * заново поставить задачу `ai`. Закладки того же типа с источником `ai` получают `rule` без обработки.
   */
  apply(domain: string, type: RuleType): number {
    return this.db.transaction(() => {
      let updated = 0;
      for (const r of this.underRule(domain)) {
        if (r.type_source === 'manual' || r.type_source === 'note') continue;
        if (r.type === null || r.type !== type) {
          this.q.setType.run(type, r.id);
          this.schedule?.(r.id);
          updated += 1;
        } else if (r.type_source === 'ai') {
          this.q.setSource.run(r.id);
        }
      }
      return updated;
    })();
  }

  /**
   * Тип по правилу для закладки: ставится, если правило есть и тип не выбран вручную.
   * Возвращает true, если тип задан правилом (тогда AI тип не спрашивают).
   */
  applyToRecord(recordId: string): boolean {
    const row = this.q.bookmarkOne.get(recordId) as { host: string | null; type_source: TypeSource | null } | undefined;
    if (!row) return false;
    if (row.type_source === 'manual' || row.type_source === 'note') return false;
    const rule = this.match(row.host);
    if (!rule) return false;
    this.q.setType.run(rule.type, recordId);
    return true;
  }
}
