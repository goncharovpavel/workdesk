# Демо-стенд для скриншотов лендинга

Отдельный Workdesk только для съёмки (BRIEF.md, пункт 10). Настоящие `~/Workdesk`, порт 4791 и личный Firefox не участвуют.

| Что | Где |
|---|---|
| Данные, конфиг, лог сервера | `~/WorkdeskDemo/` |
| Сервер | `http://127.0.0.1:4795` |
| Профиль Firefox | `~/WorkdeskDemo/firefox-profile/` (без аккаунтов и Sync, плагин 0.6.3 уже стоит) |
| Модель эмбеддингов | клон файлов из `~/Workdesk/models` (APFS, места не занимает) |
| Ключ AI | скопирован из `~/Workdesk/config.json` командой `key-in`; после съёмки — `key-out` |

Команды (из корня репозитория):

```sh
apps/landing/demo/stand.sh start     # запустить сервер стенда
apps/landing/demo/stand.sh stop      # остановить
apps/landing/demo/stand.sh firefox   # открыть Firefox с демо-профилем
apps/landing/demo/stand.sh token     # токен плагина — в буфер обмена, без вывода
apps/landing/demo/stand.sh check     # что лежит в демо-базе и как идёт AI-обработка
apps/landing/demo/stand.sh key-out   # убрать ключ AI после съёмки (потом restart)
```

## Первый запуск Firefox (2 минуты)

1. `apps/landing/demo/stand.sh firefox`. Откроется отдельное окно Firefox, во вкладке — демо-лента: четыре заметки («Доклад про отмену запросов», «Книги на зиму», «Чек-лист перед релизом», приватная «Подарок брату…»). Если видите свои записи — закройте окно и напишите мне.
2. Закрепите кнопку Workdesk на панели: значок пазла справа → у Workdesk «⚙» → «Закрепить на панели».
3. Настройки плагина: `about:addons` → Workdesk → «Настройки». Адрес `http://127.0.0.1:4795`. Токен: выполните `apps/landing/demo/stand.sh token` и вставьте из буфера. «Проверить».

## Что сохранить (20 ссылок, ~15 минут)

Открывайте ссылку, жмите кнопку Workdesk (или Control+Shift+S). Где указано «Зачем» — впишите в окошке; где «Прочитать позже» — поставьте галочку. Остальное оставляйте пустым. Порядок важен: последние сохранённые окажутся вверху ленты.

**Инструменты и обсуждения**

1. https://github.com/BurntSushi/ripgrep
2. https://github.com/junegunn/fzf
3. https://github.com/huggingface/transformers.js
4. https://github.com/asg017/sqlite-vec — Зачем: «посмотреть, как сделать поиск по смыслу прямо в SQLite»
5. https://news.ycombinator.com/item?id=21332957 — Ask HN: как вы собирали личную базу знаний
6. https://news.ycombinator.com/item?id=21581444 — Local-first software · **Прочитать позже**
7. https://excalidraw.com/ — сервис

**Википедия**

8. https://en.wikipedia.org/wiki/SQLite
9. https://en.wikipedia.org/wiki/Okapi_BM25
10. https://ru.wikipedia.org/wiki/Векторное_представление_слов
11. https://ru.wikipedia.org/wiki/Интервальные_повторения
12. https://en.wikipedia.org/wiki/Zettelkasten · **Прочитать позже**
13. https://en.wikipedia.org/wiki/Memex — Зачем: «откуда вообще идея личной памяти»

**MDN**

14. https://developer.mozilla.org/en-US/docs/Web/CSS/Guides/Grid_layout/Subgrid
15. https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Caching
16. https://developer.mozilla.org/en-US/docs/Web/API/Intersection_Observer_API
17. https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API/Using_web_workers · **Прочитать позже**
18. https://developer.mozilla.org/ru/docs/Web/JavaScript/Guide/Using_promises
19. https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API/Using_Fetch — здесь ещё выделите абзац про `AbortController` (раздел «Canceling a request») → правая кнопка → «Запомнить выделенное»
20. https://developer.mozilla.org/en-US/docs/Web/API/AbortController — Зачем: «чтобы разобраться с отменой запросов»

Последняя — главная героиня скриншотов: её окошко после сохранения, её карточка и её находка по русскому запросу.

Когда закончите — напишите мне. Я проверю базу (`check`), дождусь AI-обработки и начну съёмку.

## Сюжеты съёмки (для Claude)

- Сохранение: окошко плагина после сохранения №20, с «Зачем».
- Карточка: №20 — пересказ, «Зачем» на маркере, теги.
- Поиск: запрос «отменить запрос» → MDN AbortController по смыслу + заметка «Доклад про отмену запросов» с розовой подсветкой («AbortController позволяет отменить запрос через сигнал» — та же фраза, что в подписи на лендинге).
- «Спросить AI»: «Как отменить fetch и что будет с промисом?» → ответ со ссылками на MDN и заметку.
- Каждый кадр перед публикацией просматривает автор: миниатюры, адресная строка, источники в ответе AI.

## Английский стенд и кадры (`shoot.ts`)

Отдельная копия русского стенда: `~/WorkdeskDemoEn`, тот же порт 4795 (русский и английский стенды вместе не запускать). Плагин — подписанный `.xpi` с релиза.

```sh
export WORKDESK_DEMO_HOME=$HOME/WorkdeskDemoEn
export WORKDESK_DEMO_XPI=/tmp/wd-en-shots/xpi/workdesk-0.7.1.xpi        # gh release download v0.7.1 -D /tmp/wd-en-shots/xpi
cp -Rc ~/WorkdeskDemo "$WORKDESK_DEMO_HOME"                              # один раз; русский стенд не трогаем
apps/landing/demo/stand.sh init                                          # кладёт 0.7.1 в профиль
apps/landing/demo/stand.sh start
curl -X PUT -H 'Sec-Fetch-Site: same-origin' -H 'Origin: http://127.0.0.1:4795' -H 'content-type: application/json' \
  -d '{"language":"en"}' http://127.0.0.1:4795/api/settings/language    # язык интерфейса и AI
WORKDESK_DEMO_LANG=en apps/landing/demo/stand.sh notes                   # удаляет русские заметки и 3 русские страницы, создаёт английские
apps/landing/demo/stand.sh key-in && apps/landing/demo/stand.sh restart  # ключ нужен для seed и сцены 4-ask
pnpm build:web                                                           # интерфейс должен быть собран
cd apps/extension
pnpm exec tsx ../landing/demo/shoot.ts all                               # seed + ожидание AI + 16 кадров
```

- `shoot.ts seed` — стирает закладки и заново сохраняет 15 страниц + заметку из выделения + AbortController через настоящий плагин (так AI обрабатывает всё на английском, заметки оказываются старше закладок). `--resume` — досохранить недостающее после сбоя.
- `shoot.ts shots [--only 1-save,2-preview,3-search,4-ask]` — 16 PNG в `src/assets/shots/en/`. Сцены 2–4 снимаются в headless-Firefox (2400×1500 и 960×1200, как русские), сцена 1 — окно Firefox 1280×800 со вкладками и окошком плагина, собранное из снимков Marionette (на экране Stage Manager прячет окна фонового Firefox, обычный `screencapture` не годится).
- Пока Firefox стенда открыт, личный Firefox не трогается: отдельный профиль, `-no-remote`, остановка по PID.
- После съёмки: `stand.sh key-out`, `stand.sh restart` (или `stop`); в `config.json` ключа быть не должно.
