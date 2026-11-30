"""Сводка демо-базы: сколько записей, типы, статус AI-обработки. Читает JSON ленты из stdin."""
import json
import sys

items = json.load(sys.stdin)["items"]
print(f"Записей: {len(items)}")
for r in items:
    where = r["host"] or "заметка"
    flags = " ".join(f for f in ("приватная" if r["private"] else "", f"AI:{r['processing']}") if f)
    print(f"  {r['type'] or '—':12} {where:26} {flags:18} {r['title'][:60]}")
