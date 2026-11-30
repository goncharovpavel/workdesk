# eval

Query sets for measuring search quality (`pnpm --filter @workdesk/server eval:search`).

- `test-set.json` — test pages and "query → expected record" pairs.
- `similar.json` — groups of similar pages for the "Similar" block.

The page corpus (`corpus.json`: tab titles and extracted text of the test pages, including Reddit threads) is **not published**: it is third-party content. To run the corpus mode, build your own `corpus.json` in the same shape (`{ "version": 1, "pages": [{ "id", "url", "title", "textSource", "text" }] }`) from pages you have the right to use, or run `eval:search` against a copy of your own database with `--db`.

---

Наборы запросов для замера поиска. Корпус страниц (`corpus.json`) не публикуется: это чужие тексты. Для режима корпуса соберите свой `corpus.json` в той же форме или замеряйте на копии своей базы (`--db`).
