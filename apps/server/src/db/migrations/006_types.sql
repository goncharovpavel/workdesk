-- Этап 6: отказ от предложения правила для домена. Домен уже нормализован (normalizeDomain).
CREATE TABLE rule_dismissals (
  domain TEXT PRIMARY KEY,
  created_at TEXT NOT NULL
);
