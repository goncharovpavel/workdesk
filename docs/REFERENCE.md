# Workdesk — Reference

**English** · [Русский](REFERENCE.ru.md)

The installation agent does these steps for you ([INSTALL-AGENT.md](../INSTALL-AGENT.md)); this is for reference and troubleshooting.

## Embedding model

The server never downloads models from the network. Put them once into `~/Workdesk/models` using the `<org>/<name>/…` layout that transformers.js expects. You need `onnx-community/embeddinggemma-300m-ONNX` in the q4 variant, i.e. the files `onnx/model_q4.onnx`, `onnx/model_q4.onnx_data`, plus the config and tokenizer. For example:

```sh
hf download onnx-community/embeddinggemma-300m-ONNX \
  --include "onnx/model_q4.onnx*" "*.json" \
  --local-dir ~/Workdesk/models/onnx-community/embeddinggemma-300m-ONNX
```

The models folder can be changed with `embeddings.modelsDir` in `config.json` or the `WORKDESK_MODELS_DIR` variable (the variable wins). If the model is missing, full-text search still works and the reason is shown in the app settings.

## First run and config

```sh
pnpm start
```

This builds the UI and starts the server at http://localhost:4791. On first run it creates:

- `~/Workdesk/config.json` with mode `600`: port, data folder, extension token, AI and embedding settings;
- `~/Workdesk/data`, the data folder.

A different home folder can be set with the `WORKDESK_HOME` variable.

## AI key

Open Workdesk (`http://localhost:4791`) → "Settings" → "Processing". Enter the API address, the model and the key, click "Check" (it should say the key works), then "Save". The key starts working right away, no server restart needed; records waiting for AI get processed on their own. Any OpenAI-compatible API will do, e.g. `https://api.deepseek.com` with the model `deepseek-flash`. The `Use for "Ask AI" too` checkbox writes the same settings for answers.

The key is stored only in `~/Workdesk/config.json` (mode `600`) and goes only to the AI provider: the server never returns it to the page and never writes it to the log. To change the address, enter the key again — a saved key is never sent to a new address.

You can still edit the file by hand: `ai.processing` is used for processing records, `ai.answers` for "Ask AI"; restart the server after that.

```json
"ai": {
  "processing": { "baseUrl": "https://api.deepseek.com", "apiKey": "…", "model": "deepseek-flash" },
  "answers":    { "baseUrl": "https://api.deepseek.com", "apiKey": "…", "model": "deepseek-flash" }
}
```

## Keywords for older records

New records get Russian and English keywords during processing. For records saved before that, request them while the server is running:

```sh
pnpm ai:keywords -- --dry-run   # how many records lack keywords and how many are already queued
pnpm ai:keywords                # queue the jobs; the server runs them one at a time
```

It is done when `--dry-run` shows 0 without keywords and 0 queued. If the queue is empty but records remain, they have an AI error; running the command again re-queues them.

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
