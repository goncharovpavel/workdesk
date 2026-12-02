# Workdesk

[English](README.md) · **Русский**

[![Последний релиз](https://img.shields.io/github/v/release/goncharovpavel/workdesk)](https://github.com/goncharovpavel/workdesk/releases/latest) [![Лицензия: MIT](https://img.shields.io/github/license/goncharovpavel/workdesk)](LICENSE)

Страница сохраняется из Firefox одной кнопкой, потом её находят по смыслу или спрашивают AI по своей базе. Входящих, папок и ручных тегов нет. Всё работает локально на вашем Mac. Сайт: https://workdesk.goncharov.me/ru/

![Поиск в Workdesk](apps/landing/src/assets/shots/3-search-light.png)

## Требования

- Mac на Apple Silicon.
- Firefox 142 или новее.
- Свой ключ AI: DeepSeek или другой OpenAI-совместимый. Без него всё работает, кроме пересказов и «Спросить AI».
- Агент для установки: Claude Code, Codex, OpenCode или похожий. Он же при необходимости поставит Node 22 под arm64 и pnpm.

## Установка

Дайте своему агенту эту фразу:

```
Install Workdesk following https://github.com/goncharovpavel/workdesk/blob/main/INSTALL-AGENT.md
```

Агент поставит сервер с автозапуском и проверит, что всё работает, — около 10 минут. Потом три вещи вы делаете сами:

1. **Ключ AI:** Workdesk → «Настройки» → «Обработка». Ключ агенту не давайте.
2. **Плагин Firefox:** установите `.xpi` из [Releases](https://github.com/goncharovpavel/workdesk/releases/latest).
3. **Токен:** Workdesk → «Настройки» → «Плагин» → «Скопировать», затем вставьте в настройки плагина.

Обновление: `git pull && pnpm install && pnpm autostart:restart` в папке Workdesk (или попросите агента), а новый `.xpi` ставьте, если так сказано в заметках релиза.

Вопросы и новости: канал в Telegram https://t.me/workdesk_app.

## Что умеет

- **Сохранить** кнопкой на панели или `Control+Shift+S`: ссылка, карточка страницы, чистый текст и миниатюра, плюс «зачем», если хотите. Правая кнопка → «Запомнить выделенное» сохраняет выделенный текст как заметку.
- **Автообработка:** AI определяет тип записи и пишет пересказ и теги.
- **Поиск** по словам и по смыслу, на вашем Mac, без интернета. Русский запрос находит английскую страницу.
- **«Спросить AI»** отвечает по вашей базе со ссылками на источники.
- **Заметки** сохраняются сами; приватные никогда не уходят AI.

Провайдеру AI уходит только текст неприватных записей и ваши вопросы в «Спросить AI». DeepSeek обрабатывает данные в Китае; если это важно, укажите другого провайдера.

## Документация

- [Справка](docs/REFERENCE.ru.md): модель эмбеддингов, конфиг, ключ AI, автозапуск, данные и снимки.
- [Устройство и решения](docs/DESIGN.ru.md): как устроены сохранение, обработка, поиск и безопасность и почему так.
- [Разработка](docs/DEVELOPMENT.ru.md): стек, проверки, e2e, замер поиска. Сборка и подпись плагина — [apps/extension/README.md](apps/extension/README.md) (на английском).

## Лицензия

[MIT](LICENSE). Модель EmbeddingGemma в репозиторий не входит и распространяется Google на условиях [Gemma Terms of Use](https://ai.google.dev/gemma/terms); её вы скачиваете сами.
