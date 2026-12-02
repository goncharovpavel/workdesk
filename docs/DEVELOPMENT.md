# Workdesk — Development

**English** · [Русский](DEVELOPMENT.ru.md)

Building and signing the Firefox extension: [apps/extension/README.md](../apps/extension/README.md).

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
