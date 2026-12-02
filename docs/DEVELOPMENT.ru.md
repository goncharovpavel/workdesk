# Workdesk — Разработка

[English](DEVELOPMENT.md) · **Русский**

Сборка и подпись плагина Firefox — [apps/extension/README.md](../apps/extension/README.md) (на английском).

Стек: TypeScript везде, Node 22 под arm64, pnpm workspaces. Сервер — Hono на Node, better-sqlite3, FTS5, sqlite-vec, transformers.js (эмбеддинги в `worker_threads`), OpenAI-совместимый SDK для AI. Интерфейс — React и Vite, собирается в статику и раздаётся тем же сервером. Плагин — WebExtension Manifest V3 для Firefox, сборка esbuild, внутри Readability.

Структура:

```
apps/server      сервер: Hono + better-sqlite3 + sqlite-vec, AI-обработка, поиск, эмбеддинги, бэкапы, автозапуск
apps/web         интерфейс: React 19 + Vite
apps/extension   плагин Firefox (Manifest V3, esbuild)
apps/landing     сайт проекта (Astro, Cloudflare Workers)
packages/shared  общие типы и функции
eval/            наборы запросов для замера поиска (корпус страниц не публикуется, см. eval/README.md)
reports/         отчёты e2e и замеров (в .gitignore)
```

Запуск в режиме разработки:

```sh
pnpm dev                              # сервер с перезапуском при изменениях
pnpm --filter @workdesk/web dev       # интерфейс на dev-сервере Vite, /api проксируется на 4791
```

Проверки:

```sh
pnpm typecheck
pnpm test
pnpm build:web
pnpm --filter @workdesk/extension build && pnpm --filter @workdesk/extension lint
```

`pnpm test` — это vitest для ядра: нормализация URL и дубли, извлечение карточки и текста на HTML-фикстурах, правила доменов, стемминг и поиск, конвейер обработки с подменённым AI, приватность, правила доступа к API.

Сквозной прогон гоняет настоящий headless Firefox из `/Applications/Firefox.app` на временном профиле и поддельный AI. Эмбеддинги в нём считает настоящая модель из `WORKDESK_MODELS_DIR`:

```sh
pnpm --filter @workdesk/extension e2e -- --port 4801 --tmp <временная папка> [--pages fixtures|no-reddit|all] [--only-8 …]
```

Он занимает порты с P по P+3. Отчёт пишется в `reports/e2e.json`.

Замер качества поиска, строгого и мягкого, полнотекстового и гибридного:

```sh
# на корпусе eval/ (нужен свой eval/corpus.json, см. eval/README.md)
pnpm --filter @workdesk/server eval:search -- --tmp <временная папка>
# на копии настоящей базы (исходник открывается только на чтение, в отчёте только ID и места)
pnpm --filter @workdesk/server eval:search -- --tmp <папка> --db <workdesk.db> --queries <файл.json> --report <файл.json>
```

Проверка автозапуска под настоящим launchd на отдельной метке `local.workdesk.e2e-<port>`, рабочий автозапуск она не трогает:

```sh
pnpm --filter @workdesk/server autostart:smoke -- --port 4801 --tmp <временная папка>
```
