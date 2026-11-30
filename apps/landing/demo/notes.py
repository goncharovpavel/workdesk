"""Заметки демо-базы. Создаёт их через API интерфейса; уже созданные (по первой строке) пропускает.

Запуск: python3 notes.py http://127.0.0.1:4795  (обычно через ./stand.sh notes).
Тексты — вымышленные; первая строка становится заголовком заметки.
"""
from __future__ import annotations

import json
import sys
import urllib.request

NOTES = [
    {
        # Для шага «Найти»: русский запрос «отменить запрос» даёт здесь розовую подсветку,
        # а рядом английская статья MDN находится по смыслу. Цитата совпадает с подписью на лендинге.
        "text": (
            "Доклад про отмену запросов\n\n"
            "Для митапа в феврале. AbortController позволяет отменить запрос через сигнал: "
            "передаём signal в fetch, вызываем abort(), промис отклоняется с AbortError.\n\n"
            "Тезисы:\n"
            "— AbortSignal.timeout() вместо ручного setTimeout;\n"
            "— один сигнал на несколько запросов;\n"
            "— в React отменять в cleanup эффекта;\n"
            "— что делать с уже прочитанной частью ответа.\n\n"
            "Примеры взять из MDN."
        ),
        "private": False,
    },
    {
        "text": (
            "Книги на зиму\n\n"
            "— Зёнке Аренс, «Как делать полезные заметки»;\n"
            "— Дональд Норман, «Дизайн привычных вещей»;\n"
            "— перечитать Ванневара Буша, «As We May Think» — та самая статья про Memex."
        ),
        "private": False,
    },
    {
        "text": (
            "Чек-лист перед релизом\n\n"
            "1. Прогнать тесты и проверку типов.\n"
            "2. Поднять версию, собрать список изменений.\n"
            "3. Посмотреть тёмную тему и узкий экран.\n"
            "4. Обновить README и скриншоты."
        ),
        "private": False,
    },
    {
        # Приватная: не уходит внешнему AI — для схемы «что остаётся на Mac».
        "text": (
            "Подарок брату на день рождения\n\n"
            "Варианты: наушники или курс по фотографии. Спросить у мамы, что он уже говорил. "
            "Бюджет — до 15 тысяч."
        ),
        "private": True,
    },
]


def call(base: str, method: str, path: str, body: dict | None = None) -> dict:
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(base + path, data=data, method=method)
    req.add_header("Sec-Fetch-Site", "same-origin")
    if data is not None:
        req.add_header("Content-Type", "application/json")
    with urllib.request.urlopen(req) as res:
        return json.load(res)


def main() -> None:
    base = sys.argv[1].rstrip("/")
    feed = call(base, "GET", "/api/records?limit=100")["items"]
    have = {item["title"] for item in feed}
    for note in NOTES:
        title = note["text"].split("\n", 1)[0]
        if title in have:
            print(f"есть:     {title}")
            continue
        call(base, "POST", "/api/notes", note)
        print(f"создана:  {title}{' (приватная)' if note['private'] else ''}")


if __name__ == "__main__":
    main()
