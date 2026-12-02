# Workdesk

**English** · [Русский](README.ru.md)

A personal digital memory that works on a "save it and forget it" basis. You save a page from Firefox with one click or write a note in the app. Later you find it with search or ask an AI about your own collection. There is no inbox, no folders and no manual tags.

Everything runs locally on your Mac for a single user. The server listens on `127.0.0.1` only. Workdesk never fetches websites itself: the text comes from the page that is already open in your browser. So paywalls (if you have a subscription), scripts and captchas don't get in the way, sites see no extra requests, and there is nothing for them to block. Only the text of non-private records is sent to the external AI; private notes are never sent.

How it works and why is described in "Design and decisions" below.

**Status:** a personal project the author uses every day. It runs only on macOS with Apple Silicon and in Firefox. The interface is in English or Russian (switch in the settings); AI summaries and tags follow the interface language, and search works across both languages. The easiest way to install is to give [INSTALL-AGENT.md](INSTALL-AGENT.md) to your coding agent (Claude Code, Codex and the like); the manual steps are below. Website: https://workdesk.goncharov.me; news in the Telegram channel https://t.me/workdesk_app (in Russian).

## Features

- **Firefox extension.** Saves the link, a page card (title, description, site), clean text and a thumbnail. The "Remember selection" menu item saves the selected text as a note linking to its source. If the server is unreachable, the page waits in a queue and is sent later.
- **Automatic processing.** The AI picks the record type (article, discussion, service, tool, other) and writes a summary and tags in the interface language, plus keywords in Russian and English. The bookmark keeps the page's own title; the title from the AI only goes into the search index and is shown only when the page has no title of its own. Per-domain rules run first, the AI is used only where no rule matched. Rules are edited in the settings, and the type can be changed by hand right from the record card.
- **Search.** Full-text with Russian and English morphology and a soft fallback, plus semantic search on local embeddings (EmbeddingGemma-300m q4). A Russian query finds an English page. Filters, match highlighting and a "Similar" block.
- **"Ask AI".** A streamed answer over your own collection with links to the source records; if the answer isn't there, it says "Not found in the collection."
- **Reading.** Saved text can be read in the app even if the original is gone: no layout or images, but with headings, lists, code and quotes.
- **Notes** with autosave and a "Private" flag.
- **Operations.** Autostart via launchd, daily database snapshots, a "Data" section in the settings, a rotating log.

## Not included

- Multi-user mode, manual editing of tags and summaries. The record type can be changed by hand, see "Changing the type manually".
- A full copy of the page with layout and images (SingleFile), see "Accepted limitations". It can be added later if the text, card and thumbnail turn out not to be enough.
- Saving a link without opening the page: that would require the server to download pages itself, which Reddit, paywalls and bot protection block, and bulk downloading risks an IP ban.
- Maybe later, if needed: a VPS and access from a phone (the extension's host list would grow then), PDF.

## Requirements

- macOS on Apple Silicon.
- **Node 22 for arm64** (`.nvmrc`). Local embeddings run on `onnxruntime-node`, which has no build for x64 Node on macOS. Under x64 (Rosetta) the server starts, but semantic search is unavailable and `autostart:install` refuses to install. Check: `node -p process.arch` must print `arm64`.
- pnpm 10.
- Firefox 142 or newer.
- A DeepSeek API key or a key for another OpenAI-compatible API. Without a key everything works except AI processing and "Ask AI".

## Installation

**With a coding agent:** give it [INSTALL-AGENT.md](INSTALL-AGENT.md). It installs and checks the server; you enter the AI key, install the extension and paste the token yourself — the key never goes through the agent.

**Manually:**

```sh
pnpm install
```

### Embedding model

The server never downloads models from the network. Put them once into `~/Workdesk/models` using the `<org>/<name>/…` layout that transformers.js expects. You need `onnx-community/embeddinggemma-300m-ONNX` in the q4 variant, i.e. the files `onnx/model_q4.onnx`, `onnx/model_q4.onnx_data`, plus the config and tokenizer. For example:

```sh
hf download onnx-community/embeddinggemma-300m-ONNX \
  --include "onnx/model_q4.onnx*" "*.json" \
  --local-dir ~/Workdesk/models/onnx-community/embeddinggemma-300m-ONNX
```

The models folder can be changed with `embeddings.modelsDir` in `config.json` or the `WORKDESK_MODELS_DIR` variable (the variable wins). If the model is missing, full-text search still works and the reason is shown in the app settings.

### First run and config

```sh
pnpm start
```

This builds the UI and starts the server at http://localhost:4791. On first run it creates:

- `~/Workdesk/config.json` with mode `600`: port, data folder, extension token, AI and embedding settings;
- `~/Workdesk/data`, the data folder.

A different home folder can be set with the `WORKDESK_HOME` variable.

### AI key

Open Workdesk (`http://localhost:4791`) → "Settings" → "Processing". Enter the API address, the model and the key, click "Check" (it should say the key works), then "Save". The key starts working right away, no server restart needed; records waiting for AI get processed on their own. Any OpenAI-compatible API will do, e.g. `https://api.deepseek.com` with the model `deepseek-flash`. The `Use for "Ask AI" too` checkbox writes the same settings for answers.

The key is stored only in `~/Workdesk/config.json` (mode `600`) and goes only to the AI provider: the server never returns it to the page and never writes it to the log. To change the address, enter the key again — a saved key is never sent to a new address.

You can still edit the file by hand: `ai.processing` is used for processing records, `ai.answers` for "Ask AI"; restart the server after that.

```json
"ai": {
  "processing": { "baseUrl": "https://api.deepseek.com", "apiKey": "…", "model": "deepseek-flash" },
  "answers":    { "baseUrl": "https://api.deepseek.com", "apiKey": "…", "model": "deepseek-flash" }
}
```

### Keywords for older records

New records get Russian and English keywords during processing. For records saved before that, request them while the server is running:

```sh
pnpm ai:keywords -- --dry-run   # how many records lack keywords and how many are already queued
pnpm ai:keywords                # queue the jobs; the server runs them one at a time
```

It is done when `--dry-run` shows 0 without keywords and 0 queued. If the queue is empty but records remain, they have an AI error; running the command again re-queues them.

## Firefox extension

**Ready-made build.** Download `workdesk-<version>.xpi` from [Releases](https://github.com/goncharovpavel/workdesk/releases/latest) (signed by Mozilla), then in Firefox: `about:addons` → gear icon → "Install Add-on From File…". Continue with "Setup" below. Build and sign the extension yourself only if you change it. Keep the server and the extension on the same release.

Build:

```sh
pnpm --filter @workdesk/extension build    # output: apps/extension/dist/
```

**Temporary install** (for development, gone after a Firefox restart): `about:debugging#/runtime/this-firefox` → "Load Temporary Add-on" → `apps/extension/dist/manifest.json`.

**Permanent install.** The extension is signed by Mozilla as unlisted, i.e. for personal installation without being listed in the catalog. Only the committed sources of the extension and `packages/shared` are sent to Mozilla.

1. Get API keys at https://addons.mozilla.org/developers/addon/api/key/ and store them outside the repository, e.g. in `~/.config/workdesk/amo.env` with mode `600`:
   ```sh
   export WEB_EXT_API_KEY='user:…'
   export WEB_EXT_API_SECRET='…'
   ```
2. Bump `version` in `apps/extension/manifest.json`: Mozilla never signs the same version twice.
3. Sign:
   ```sh
   source ~/.config/workdesk/amo.env
   pnpm --filter @workdesk/extension sign          # --check: everything except uploading to Mozilla
   ```
   The signed `.xpi` appears in `apps/extension/web-ext-artifacts/`.
4. Install the `.xpi`: `about:addons` → gear icon → "Install Add-on From File…".

Remove the temporary Workdesk in `about:debugging` before installing the signed `.xpi`; you will have to enter the extension settings (address and token) again.

The add-on ID in `manifest.json` (`browser_specific_settings.gecko.id`) belongs to the author's AMO account. To sign your own build, change it to an ID of your own.

**Updating** the signed extension: steps 2–4. The new `.xpi` installs over the old one, no need to remove the previous version, settings are kept. A signed extension has no "Reload" button in `about:debugging`.

**Setup.** `about:addons` → Workdesk → "Options". Enter the address `http://localhost:4791` and the token, then click "Check". Copy the token in Workdesk: "Settings" → "Plugin" → "Copy". Only a local address (`localhost` or `127.0.0.1`) is accepted.

**Usage:**

- the toolbar button or `Control+Shift+S` saves the page and opens a popup with a "why" field and a "read later" checkbox;
- right click → "Save page to Workdesk" saves without the popup, the status shows on the icon;
- select text → right click → "Remember selection" creates a note from the selection.

Update the server and the extension together: an older server may not know newer routes.

## Autostart (launchd)

The server can be installed as the LaunchAgent `local.workdesk.server`. It starts at login and restarts after a crash.

```sh
pnpm autostart:install     # build the UI and install the LaunchAgent (the port must be free)
pnpm autostart:status      # plist, launchd, PID, Node path, health, logs
pnpm autostart:restart     # after a code update: rebuild the UI and restart
pnpm autostart:uninstall   # remove autostart; data, config and logs stay
```

Stop a manual `pnpm start` before `install`. `install` checks that Node is arm64 and version 22 or newer and that the UI is built, then writes the absolute path of the current Node and `WORKDESK_HOME` into the plist. The path is pinned because nvm may switch versions; if that Node version is removed, reinstall autostart. To see the plist without installing: `pnpm --filter @workdesk/server autostart install --dry-run`.

After a code update: if only the UI changed, `pnpm build:web` is enough; if the server changed, `pnpm autostart:restart`; if the extension changed, sign it again.

## Data

Contents of `~/Workdesk/data`:

| Path | What's there |
|---|---|
| `workdesk.db` (+ `-wal`, `-shm`) | SQLite database: records, texts, full-text index, vectors, rules, job queue |
| `thumbs/` | page thumbnails |
| `backups/` | database snapshots: `workdesk-*.db` (last 3 daily) and `pre-migration-*.db` (last 2, taken before schema migrations) |
| `logs/workdesk.log` | server log; rotated to `workdesk.log.1` at 5 MB |
| `logs/launchd-stderr.log` | only crashes under launchd before the logger starts |

Sizes and counters are shown in the "Data" section of the app settings (http://localhost:4791/settings).

- **Snapshots** are consistent copies of the database made with SQLite itself. A daily snapshot is taken if the last one is older than a day. If disk space is low, the snapshot is skipped and the reason goes to the log and the settings.
- **Thumbnails** are not part of snapshots. Each has its own file name: updating a bookmark writes a new file, and the old one is deleted only after the record switches to the new one. So after a restore, records whose thumbnails were replaced later may show no image — a rare case we accept.
- **Losing the disk** is on your side: Time Machine or a copy of the data folder on another disk. Copying while the server runs is fine: the copy contains consistent snapshots.

### Restoring from a snapshot

1. Stop the server: `pnpm autostart:uninstall` or Ctrl+C for a manual run.
2. Move all three files `workdesk.db`, `workdesk.db-wal` and `workdesk.db-shm` aside.
3. Copy the snapshot you need from `backups/` into the data folder as `workdesk.db`.
4. Start the server (`pnpm autostart:install` or `pnpm start`) and check your records.

If the snapshot uses an older schema, the server applies the migrations itself, taking one more snapshot first.

## Environment variables

| Variable | Purpose |
|---|---|
| `WORKDESK_HOME` | home folder instead of `~/Workdesk` |
| `WORKDESK_MODELS_DIR` | embedding models folder, overrides `embeddings.modelsDir` |
| `WORKDESK_LOG_CONSOLE=0` | log to the file only (this is how autostart runs) |
| `WEB_EXT_API_KEY`, `WEB_EXT_API_SECRET` | Mozilla keys for signing the extension |

## Design and decisions

### Record types

| Type | What it is | How it is determined |
|---|---|---|
| Article | Blog post, news, Habr, Medium | Domain rule, otherwise AI |
| Discussion | A thread whose value is in the comments | Domain rule, otherwise AI |
| Service | A product used online | Domain rule, otherwise AI |
| Tool | A library, CLI, open-source project, something you install | Domain rule, otherwise AI |
| Note | Your own text | Created by hand or via "Remember selection". Neither the AI nor rules change its type |
| Other | Fallback type | AI |

Domain rules run first; the AI is used only where no rule matched. It is cheaper and more reliable.

#### Domain rules

- **Stored in the database and edited in the app settings:** add a domain to a type, move a domain to another type, delete a rule.
- **A rule is a "domain → type" pair.** Rule types: article, discussion, service, tool, other. Note doesn't fit: it is not a link.
- **One domain, one rule.** Adding a domain already bound to another type offers to move it to the new type.
- **Subdomains inherit the rule.** `reddit.com` covers both `old.reddit.com` and `www.reddit.com`. If there are rules for both a subdomain and its domain, the more specific wins: `gist.github.com` beats `github.com`.
- **Input is normalized.** You can paste a whole URL (`https://www.reddit.com/r/...`); only the domain is stored. The domain is validated before saving.
- **Default rules** on first run: discussion — `reddit.com`, `news.ycombinator.com`; tool — `github.com`; article — `habr.com`, `medium.com`. They can be changed and deleted like any others.
- **Already saved records.** When a rule is added or changed, the UI shows how many saved records from that domain would get the new type and offers to apply the rule to them. Those records go through AI processing again to fill in the fields of the new type. Records whose type was chosen by hand are left alone. Deleting a rule doesn't change the type of saved records.

#### Changing the type manually

- **Choices:** article, discussion, service, tool, other. A note's type can't change, and a link can't become a note.
- **A manual choice wins over everything.** The record is marked "type chosen manually", and neither rules nor repeated AI processing change it again.
- **After the change the record goes through AI processing again** to fill in the fields of the new type. The summary and tags are refreshed too.
- **"Always do this for this domain?"** If the domain has no rule: "Make `example.com` → service a rule?"; if the domain is bound to another type: "Move `example.com` from article to service?". Agreeing creates or moves the rule, followed by the usual "Apply to the other N records from this domain?". Declining changes nothing but this record's type.
- **If you don't want a rule.** You can decline the offer permanently for a given domain, e.g. `medium.com`, which hosts all kinds of things. Such domains are listed in the rule settings, and the decline can be undone.

#### Card fields by type

- All types: title, a 2–3 sentence summary, tags, link, date, "why" (if you entered it), thumbnail.
- Service and tool also have: what it does in one line, what it's useful for, distribution model (free, paid, open-source) if the page says so.
- Discussion also has: what the thread is about, key points from the comments, how many comments were saved.

### How the extension saves a page

- **The hotkey** `Control+Shift+S` is declared in the manifest as `MacCtrl+Shift+S`: on macOS Firefox turns plain `Ctrl` into `Cmd`. `Cmd+Shift+S` won't do: in Firefox it takes a screenshot.
- **The popup after saving** is opened by the button and the hotkey. The menu item saves without the popup, the status shows on the icon; to add a "why", just press the button on the same page. Statuses:
  - "saved" — only after the server has stored the whole bookmark (see "Processing on save");
  - "already in memory" — with an offer to update the bookmark;
  - "queued on this Mac" — the server is unreachable, the page will be sent later;
  - "couldn't save" — with the reason. For example, extensions aren't allowed on Firefox's own pages (`about:`, addons.mozilla.org).
- **"Remember selection":** each selection becomes a separate note linking to its source. Such notes are not private: private things are written as notes in the app. In the app a note from a selection is shown as a quote with an "Edit" button.
- **What is captured in the browser**, in order. Everything is read from the already open page, with no requests to the site:
  1. A screenshot of the visible area as a thumbnail (JPEG). It is taken first, at the moment of the click, so as not to capture another tab. After that the capture is bound to the original tab.
  2. The page card: title, description, site name, page type, publication date, preview image URL — from Open Graph, Twitter Cards, JSON-LD and `<meta name="description">`; whatever is missing stays empty, and the title then comes from the tab. Card fields are stored as received, separate from what the AI writes. The preview image isn't downloaded, only its URL is stored.
  3. Clean text with structure (headings, lists, code, quotes): first a site-specific extractor (Reddit), then Mozilla Readability, and if the page doesn't look like an article (a landing page) — the visible text. If there is no text at all (canvas, as in Google Docs or Figma), the bookmark is saved with the card and thumbnail and marked "card only".
- **Reddit:** the post and comments are taken from the page only. A thread's `.json` returns 403 without login, and extra requests risk a block. There are separate extractors for new Reddit (`shreddit-post`, `shreddit-comment`) and old Reddit. Only loaded comments are saved (on new Reddit that's sometimes 2–17%); the card shows "saved N of M comments". If a thread matters, expand the branches or open it on `old.reddit.com`. The JS challenge parameters `js_challenge` and `jsc_token` are stripped from the URL.
- **Offline queue:** every save is first written to the extension's IndexedDB and only then sent. If the server is unreachable, saves wait there and are sent at browser startup and on a timer (`alarms`): Firefox unloads an idle extension background, so the queue can't be kept in memory. If a queued save arrives and the page is already in memory, the bookmark is not updated: updating is only possible from the popup.
- **Saving a page again:** the original URL is stored as is, and a key is built for duplicate detection: without `utm_*`, `fbclid`, `gclid`, without anchors (except app routes like `#/…` and `#!…`), without a trailing `/`. For Reddit the key is the post ID: a link to a comment means the whole thread, and `old.reddit.com` and `www.reddit.com` are the same record. If the record exists — "already in memory" with an offer to update: the new text, card and thumbnail replace the old ones. Notes from selections aren't checked for duplicates.
- **Extension permissions:** `activeTab`, `scripting`, `menus`, `alarms`, `storage` and the hosts `localhost` and `127.0.0.1`. `activeTab` grants access to the tab when you press the button, the hotkey or the menu item; in Firefox that access lasts until the tab is closed or navigates away from that page. There is no access to all sites and no permanent `tabs` permission.
- **Manifest:** minimum Firefox version 142 and the `data_collection_permissions` declaration (`websiteContent`, `browsingActivity`) — Mozilla won't sign without it.

### User interface

- **Header on every page:** the logo leads home, next to it "New note", "Settings" in the corner.
- **Main screen:** the search box (results as you type), below it a feed of records by day ("today", "yesterday", …), type filters and a "Read later" column. Clicking a row opens a preview on the right; double click or the title opens the card.
- **"Ask AI" mode:** a button next to search. The answer streams into the main column in the interface language, and the search results below it collapse. Links to source records are numbered consecutively in order of mention. If nothing fitting is found — "not found in the collection". Under the input is a line saying the question and the found fragments go to the AI provider; space for it is reserved up front so the UI doesn't jump. While the question is being edited, the previous answer stays (dimmed) until the next "Ask AI".
- **Record card:**
  - title, the "Why" under it on a highlighter (empty — an input field); type-specific fields and a link to the original;
  - the saved page text: expanded for articles, collapsed behind a "~N words — show" button for other types; if there's no text — "card only";
  - "read later" / "read", type change with a rule offer (see "Changing the type manually"), similar records, delete.
- **Notes:** created and edited in the app with autosave, a "private" toggle with a hint about its state. A private note never goes to the external AI — neither during processing nor in "Ask AI".
- **Settings:** appearance (theme: system, light or dark, stored in the browser; language: English or Russian, stored on the server and used by the extension and the AI); domain rules and declined offers; data (size, snapshots); processing status (queue, errors) and retrying errors; extension version.
- **Look — "highlighter in the margins":** cool paper and ink; the lemon highlighter is only for "Why", pink for search matches. The Golos Text and Literata fonts are bundled with the app. Light and dark themes: system by default, any can be chosen in the settings. The icon is a green frog-bookmark (`apps/extension/icons/workdesk.svg`, also `apps/web/public/favicon.svg`).
- Interface language: English or Russian. A new empty library starts in the browser's language; a library that already has records stays in Russian after the update. Existing summaries and tags keep their original language.

### Processing on save

1. **Intake.** The extension sends the card, thumbnail and text. Each click has its own save ID: a retry with the same ID (the response was lost, the queue sent it again) returns the earlier result and creates no duplicate. The server writes the thumbnail under a new name, then commits the record, card, text, thumbnail, background jobs and full-text index in one transaction. Only then does the extension get "saved". The record is immediately findable by full-text search; until there's a summary, the page description is shown.
2. **Background jobs** are stored in SQLite, retried on errors and don't wait for each other:
   - **Embeddings** (locally, in a separate thread): the card, the text in chunks of ~300–400 tokens with overlap, and the summary plus "Why" as a separate part.
   - **AI processing:**
     1. Type by domain rules. Skipped if the type was chosen by hand or the record is a note.
     2. DeepSeek: type (unless set by a rule, by you, or it's a note), title (for search; the card shows the page title), summary, tags, type-specific fields — in the interface language; keywords — in Russian and English (synonyms and translations you might search with). The response is JSON. Only the extracted text and the card are sent, without HTML, length-limited, as data inside delimiters with an instruction not to follow instructions from them. For "card only" bookmarks the AI works from the card.
     3. The response is validated against a schema (keywords softly: broken ones are dropped). If the response is empty or doesn't match the schema — up to 2 retries, then the record is marked with an error (visible in the settings, can be retried).
     4. The summary and keywords go into the full-text index, the summary gets an embedding.
   - **Keywords only** for older records: `pnpm ai:keywords` queues records that haven't been asked for them yet (`record_ai.keywords IS NULL`). Such a job requests only keywords and doesn't touch the summary, type or embeddings — provided the record's fields match its type; otherwise full processing runs.
3. **Stale results.** Before writing its result, a job checks the record didn't change during processing. If it did (note edited, type changed, bookmark updated), the result is discarded: a new job is already queued. Deleting a record deletes its jobs, index entries, vectors and thumbnail.
4. **Private records** never leave the machine: the flag is checked before every external request, both during processing and in "Ask AI". Only local embeddings and the full-text index work for them.

### Search

- **Full-text:** SQLite FTS5 over Snowball-stemmed text (Russian and English), and the query is processed the same way: "кеширование" finds "кешированию". Input is escaped: an unclosed quote, `C++` or a colon don't break search. Three columns with `bm25` weights: title (card, tab, "Why", AI title and tags) — 5.0; description (card, summary, keywords) — 2.0; text — 1.0.
- **Soft fallback:** if strict search (all words) returns fewer than 5 records, records matching any significant word (stop words excluded) are added. They rank below strict matches and never above the first semantic one; only real matches are highlighted.
- **Semantic:** embeddings in sqlite-vec, a multilingual model (see "AI and embeddings"): a Russian query finds an English article. Distance threshold 0.65. Results found by meaning only are labeled "by meaning". The model name and dimension are stored in the database: changing the model means reindexing.
- **Merging:** chunks are grouped by record (a record's score is its best chunk), then the lists are merged with Reciprocal Rank Fusion (k = 60). A long thread with dozens of similar chunks doesn't take over the results.
- **"Similar"** on the card — by local vectors, threshold 0.55, up to 5 records.
- **"Ask AI":** the top non-private records from hybrid search are taken, their summaries and matching chunks are passed to the model under numbers, and it answers citing those numbers. The server checks the numbers against what was passed and removes nonexistent ones. If there are no fitting records — "not found in the collection", without guesses from general knowledge.
- **Quality measurement:** `eval:search` (commands in "Development"). On 28 queries against a real database, hybrid soft search gives hit@1 0.714, hit@3 1.00, MRR 0.845. Any change to search is confirmed by measurement, not by eye.

### AI and embeddings

- **Model:** DeepSeek `deepseek-flash` for both processing and "Ask AI".
- **Provider:** any OpenAI-compatible API. Base URL, key and model are configured separately for processing and for answers.
- **Cost:** about $0.001–0.003 per record, under $1 a month with active use.
- **Privacy:** DeepSeek processes data in China. The text of non-private records goes there, along with your "Ask AI" questions and the found fragments. If that matters to you, configure another provider.
- **Embeddings:** locally via transformers.js, EmbeddingGemma-300m q4 (`onnx-community/embeddinggemma-300m-ONNX`, 768 dimensions). The expected record comes first in 95% of queries versus 64% for multilingual-e5-small (e5 fails Russian queries against English pages), peak memory ~0.8 GB, ~5 chunks per second. q8 is no better and takes twice the memory.
- **Computed only in a separate thread** (`worker_threads`): in the main thread the server stopped responding for up to 16 seconds, in a separate one the latency is up to 12 ms. The model loads on first use and unloads after idling: free memory is scarce.

### Security

- The server listens on `127.0.0.1` only. The `Host` header is checked: only `localhost` and `127.0.0.1` with our port (DNS rebinding protection).
- **Who may do what:**
  1. **Open the UI:** a direct navigation from a bookmark or the address bar (`Sec-Fetch-Site: none`) or navigation within the app.
  2. **UI API:** only requests from our origin (`Sec-Fetch-Site: same-origin`).
  3. **Intake from the extension:** only with the secret token in a header.

  Requests from other sites are rejected. All cases are covered by tests.
- The extension manifest allows requests only to `localhost` and `127.0.0.1`, so the token and texts can't go to another address.
- **Page texts, card fields and AI answers are rendered as text**, never as raw HTML: otherwise a saved page could run code with the UI's privileges. The UI doesn't load the preview image URL: otherwise a third-party site would learn about every view.
- The DeepSeek key and the token live in the local config (`~/Workdesk/config.json`, mode `600`), not in the repository. Mozilla keys live outside the repository, in environment variables only.
- **Out of the threat model:** programs on your Mac running as your user. They can read the data folder directly anyway.

### Accepted limitations

| What | Why |
|---|---|
| No full copy of the page (SingleFile) | It needs an interceptor script on every page, resource downloads through the background with your cookies and access to all sites; copies can exceed 30 MB. If the original is deleted, the text, card and thumbnail remain. |
| Reddit: loaded comments only | No requests to Reddit. The card shows "N of M"; for important threads use `old.reddit.com` or expand the branches. |
| Paywalls, text in canvas, infinite feeds | Whatever is on the page is saved. If there's no text — "card only" plus "Remember selection". |
| Designed for a Mac with 8 GB of RAM | EmbeddingGemma q4, loaded on first use, unloaded after idling. |
| Rare races left unfixed | A duplicate note on reload during the first save; a note over 64 KB when the tab is closed; "Show more" during a filter change. |

## Development

Stack: TypeScript everywhere, Node 22 for arm64, pnpm workspaces. Server — Hono on Node, better-sqlite3, FTS5, sqlite-vec, transformers.js (embeddings in `worker_threads`), an OpenAI-compatible SDK for AI. UI — React and Vite, built into static files served by the same server. Extension — a Manifest V3 WebExtension for Firefox, built with esbuild, with Readability inside.

Layout:

```
apps/server      server: Hono + better-sqlite3 + sqlite-vec, AI processing, search, embeddings, backups, autostart
apps/web         UI: React 19 + Vite
apps/extension   Firefox extension (Manifest V3, esbuild)
apps/landing     project website (Astro, Cloudflare Workers)
packages/shared  shared types and functions
eval/            query sets for measuring search (the page corpus is not published, see eval/README.md)
reports/         e2e and measurement reports (in .gitignore)
```

Development mode:

```sh
pnpm dev                              # server with restart on changes
pnpm --filter @workdesk/web dev       # UI on the Vite dev server, /api is proxied to 4791
```

Checks:

```sh
pnpm typecheck
pnpm test
pnpm build:web
pnpm --filter @workdesk/extension build && pnpm --filter @workdesk/extension lint
```

`pnpm test` is vitest for the core: URL normalization and duplicates, card and text extraction on HTML fixtures, domain rules, stemming and search, the processing pipeline with a mocked AI, privacy, API access rules.

The end-to-end run drives a real headless Firefox from `/Applications/Firefox.app` on a temporary profile with a fake AI. Embeddings in it are computed by the real model from `WORKDESK_MODELS_DIR`:

```sh
pnpm --filter @workdesk/extension e2e -- --port 4801 --tmp <temp folder> [--pages fixtures|no-reddit|all] [--only-8 …]
```

It uses ports P through P+3. The report is written to `reports/e2e.json`.

Search quality measurement, strict and soft, full-text and hybrid:

```sh
# on the eval/ corpus (needs your own eval/corpus.json, see eval/README.md)
pnpm --filter @workdesk/server eval:search -- --tmp <temp folder>
# on a copy of a real database (the source is opened read-only, the report has only IDs and ranks)
pnpm --filter @workdesk/server eval:search -- --tmp <folder> --db <workdesk.db> --queries <file.json> --report <file.json>
```

Autostart check under real launchd with a separate label `local.workdesk.e2e-<port>`; it doesn't touch the working autostart:

```sh
pnpm --filter @workdesk/server autostart:smoke -- --port 4801 --tmp <temp folder>
```

## License

[MIT](LICENSE). The EmbeddingGemma model is not part of this repository; Google distributes it under the [Gemma Terms of Use](https://ai.google.dev/gemma/terms), and you download it yourself.
