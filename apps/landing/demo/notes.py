"""Заметки демо-базы. Создаёт их через API интерфейса; уже созданные (по первой строке) пропускает.

Запуск: python3 notes.py http://127.0.0.1:4795 [--lang ru|en]  (обычно через ./stand.sh notes).
Тексты — вымышленные; первая строка становится заголовком заметки.
С --lang en сначала удаляются русские заметки и русские страницы (ru.wikipedia.org, MDN /ru/), затем создаются английские.
"""
from __future__ import annotations

import json
import sys
import urllib.request

NOTES_RU = [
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


NOTES_EN = [
    {
        # Для шага «Найти»: запрос «how to cancel a request» даёт здесь розовую подсветку,
        # а рядом статья MDN находится по смыслу. Цитата совпадает с подписью на лендинге.
        "text": (
            "Talk on cancelling requests\n\n"
            "For the February meetup. AbortController lets you cancel a request with a signal: "
            "pass the signal to fetch, call abort(), and the promise rejects with an AbortError.\n\n"
            "Outline:\n"
            "— AbortSignal.timeout() instead of a hand-written setTimeout;\n"
            "— one signal for several requests;\n"
            "— in React, cancel in the effect cleanup;\n"
            "— what to do with the part of the response already read.\n\n"
            "Take the examples from MDN."
        ),
        "private": False,
    },
    {
        "text": (
            "Winter reading\n\n"
            "— Sönke Ahrens, \u201cHow to Take Smart Notes\u201d;\n"
            "— Don Norman, \u201cThe Design of Everyday Things\u201d;\n"
            "— reread Vannevar Bush, \u201cAs We May Think\u201d, the famous essay about the Memex."
        ),
        "private": False,
    },
    {
        "text": (
            "Pre-release checklist\n\n"
            "1. Run the tests and the type check.\n"
            "2. Bump the version, write the changelog.\n"
            "3. Look at the dark theme and the narrow screen.\n"
            "4. Update the README and the screenshots."
        ),
        "private": False,
    },
    {
        # Приватная: не уходит внешнему AI — для схемы «что остаётся на Mac».
        "text": (
            "Birthday gift for my brother\n\n"
            "Options: headphones or a photography course. Ask mom what he has mentioned. "
            "Budget: up to 150 euros."
        ),
        "private": True,
    },
]
SETS = {"ru": NOTES_RU, "en": NOTES_EN}


def call(base: str, method: str, path: str, body: dict | None = None) -> dict:
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(base + path, data=data, method=method)
    req.add_header("Sec-Fetch-Site", "same-origin")
    if data is not None:
        req.add_header("Content-Type", "application/json")
    with urllib.request.urlopen(req) as res:
        return json.load(res)


def purge_russian(base: str, feed: list[dict]) -> None:
    """Для английского стенда: русские заметки (по заголовкам набора ru) и русские страницы."""
    ru_titles = {n["text"].split("\n", 1)[0] for n in NOTES_RU}
    for item in feed:
        url = item.get("url") or ""
        russian_page = "://ru.wikipedia.org/" in url or "developer.mozilla.org/ru/" in url
        if item["title"] in ru_titles or russian_page:
            call(base, "DELETE", f"/api/records/{item['id']}")
            print(f"удалена:  {item['title']}")


def main() -> None:
    base = sys.argv[1].rstrip("/")
    lang = sys.argv[sys.argv.index("--lang") + 1] if "--lang" in sys.argv else "ru"
    feed = call(base, "GET", "/api/records?limit=100")["items"]
    if lang == "en":
        purge_russian(base, feed)
        feed = call(base, "GET", "/api/records?limit=100")["items"]
    have = {item["title"] for item in feed}
    for note in SETS[lang]:
        title = note["text"].split("\n", 1)[0]
        if title in have:
            print(f"есть:     {title}")
            continue
        call(base, "POST", "/api/notes", note)
        print(f"создана:  {title}{' (приватная)' if note['private'] else ''}")


if __name__ == "__main__":
    main()
