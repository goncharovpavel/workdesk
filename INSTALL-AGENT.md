# Installing Workdesk with a coding agent

**For the human.** Give this file to your coding agent (Claude Code, Codex, Cursor and so on) on your Mac, for example:

> Install Workdesk following https://github.com/goncharovpavel/workdesk/blob/main/INSTALL-AGENT.md

The agent checks the requirements, downloads the code and the search model, installs the server with autostart and verifies that it works. It takes about 10 minutes; about 200 MB are downloaded. Three things you do yourself at the end, because they involve your secrets and your browser: enter the AI key in Workdesk, install the Firefox extension and paste the token into it. **Never give your AI key to the agent** — it would end up in the chat with a cloud model.

*По-русски:* дайте этот файл своему агенту. Он поставит сервер и проверит его, а ключ AI, плагин Firefox и токен вы зададите сами в конце. Ключ агенту не давайте.

---

## For the agent

You are installing Workdesk, a local personal "digital memory": a Node server on this Mac (port 4791, `127.0.0.1` only), a web UI and a Firefox extension. Follow the steps in order. After each step compare the output with **Expected**. If it differs and the step doesn't say what to do, stop and tell the human what you saw. Talk to the human in their language.

### Rules

1. **Never ask for, accept or handle the AI API key.** The human enters it in the Workdesk UI at the end. If they paste a key into the chat anyway, don't use it: tell them to enter it in Settings themselves and to reissue the key at their provider, because it is now in the chat history.
2. **Never print or read secrets.** Don't `cat`, `grep` or open `~/Workdesk/config.json` — it holds the extension token and AI keys. Don't print environment variables.
3. **Don't touch an existing install.** If `~/Workdesk` already exists or something listens on port 4791, stop and ask (see step 1). Never delete or move anything inside `~/Workdesk`.
4. **No `sudo`.** Nothing here needs it.
5. **Ask before installing system software** (Node, pnpm, Homebrew, nvm). Say what you want to install and why.
6. **Stop only processes you started**, by PID. Never `killall node` or similar.
7. **Don't touch Firefox**: no profile edits, no installing the extension from the command line, no reading Firefox files. The human installs the extension.
8. Don't change the Workdesk code. If a step fails, report the error output; don't patch around it.

### Step 1 — check the machine

Run each command and compare:

```sh
uname -sm
```
**Expected:** `Darwin arm64`. Anything else → stop: Workdesk runs only on macOS with Apple Silicon.

```sh
node -v; node -p process.arch
```
**Expected:** `v22.x.x` (22 or newer) and `arm64`. `x64` usually means a Rosetta terminal or an x64 Node build: semantic search would not work and autostart refuses to install. If Node is missing, older than 22 or `x64` → ask the human, then install Node 22 for arm64 with nvm, which needs no `sudo` and no Homebrew. If `command -v nvm` prints nothing and `~/.nvm` doesn't exist, install nvm first:
  ```sh
  touch ~/.zshrc
  curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.41.0/install.sh | bash
  grep -c NVM_DIR ~/.zshrc
  ```
  `touch` matters on a new macOS user: without `~/.zshrc` the installer prints `Profile not found` and doesn't add nvm to the shell, so new terminals won't find `node` or `pnpm`. The `grep` must print `1` or more. Then, in the same shell: `export NVM_DIR="$HOME/.nvm"; . "$NVM_DIR/nvm.sh"; nvm install 22; nvm alias default 22`, and check again. Load nvm the same way (`. "$NVM_DIR/nvm.sh"`) in every later shell if `node` is not found. Don't use `brew install node@22`: that formula is keg-only and doesn't put `node` on the PATH.

```sh
pnpm -v
```
**Expected:** `10.x`. If missing → ask, then `npm install -g pnpm@10` (with nvm's Node this needs no `sudo`; if npm asks for `sudo`, stop and tell the human).

```sh
git --version
/Applications/Firefox.app/Contents/MacOS/firefox --version
```
**Expected:** a git version; `Mozilla Firefox 142` or newer. If `git` opens a dialog offering to install the command line developer tools, ask the human to click "Install", wait for it to finish and run `git --version` again. If Firefox is missing or older → tell the human to install or update it; you can continue with the server meanwhile.

```sh
df -h ~ | tail -1
```
**Expected:** at least 2 GB available. Less → stop and tell the human.

```sh
ls -d ~/Workdesk 2>&1; lsof -nP -iTCP:4791 -sTCP:LISTEN
```
**Expected:** `ls: /Users/<name>/Workdesk: No such file or directory` and nothing from `lsof`.
- `~/Workdesk` exists → Workdesk (or something with that name) is already installed. Stop and ask: upgrade (see "Upgrading" at the end) or leave it alone. Never reinstall over it.
- Port 4791 is busy → stop and ask what runs there (`lsof` shows the process name). Don't stop it.

### Step 2 — get the code

Ask the human where to put the code if they care; default `~/workdesk`. The folder must not exist yet.

```sh
git clone https://github.com/goncharovpavel/workdesk.git ~/workdesk
cd ~/workdesk
pnpm install
```
**Expected:** `pnpm install` ends with `Done in …` and no `ERR_PNPM_…` lines. Warnings about deprecated packages and `Ignored build scripts: onnxruntime-node, protobufjs, workerd` are fine — don't run `pnpm approve-builds`. `better-sqlite3` normally downloads a prebuilt binary; only if it falls back to compiling and fails with a compiler error, tell the human that Xcode Command Line Tools are needed (`xcode-select --install`, the human confirms a system dialog), then rerun `pnpm install`.

All following commands run from the code folder.

### Step 3 — download the search model

The server never downloads anything itself. Put the EmbeddingGemma model (q4, public on Hugging Face, no account needed) into `~/Workdesk/models`:

```sh
M=~/Workdesk/models/onnx-community/embeddinggemma-300m-ONNX
mkdir -p "$M/onnx"
for f in config.json tokenizer.json tokenizer_config.json special_tokens_map.json added_tokens.json onnx/model_q4.onnx onnx/model_q4.onnx_data; do
  curl -fL --retry 3 -o "$M/$f" "https://huggingface.co/onnx-community/embeddinggemma-300m-ONNX/resolve/main/$f" || echo "FAILED: $f"
done
ls -l "$M/onnx"
```
**Expected:** no `FAILED:` lines; `model_q4.onnx` is about 0.5 MB and `model_q4.onnx_data` is 196725760 bytes (`ls -l` shows bytes). If a download fails, retry that file; if Hugging Face is unreachable, tell the human — Workdesk still works without the model, with full-text search only.

### Step 4 — install the server with autostart

```sh
pnpm autostart:install
```
This builds the web UI, creates `~/Workdesk/config.json` (mode `600`) and `~/Workdesk/data`, installs the LaunchAgent `local.workdesk.server` (starts at login, restarts after a crash) and waits for the server.

**Expected,** last line: `Autostart installed: local.workdesk.server, Node … (v22…, arm64). Workdesk: http://localhost:4791. Logs: …/Workdesk/data/logs`.

If it fails, it prints the reason or the last lines of `launchd-stderr.log`; report them to the human. Don't edit the plist by hand.

```sh
pnpm autostart:status
```
**Expected:** lines `Autostart: installed — local.workdesk.server`, `launchd: loaded, PID …`, `Node: … — present`, `Workdesk: responding, schema v…`, `Logs: …`.

### Step 5 — verify that it works

The API accepts requests only from the Workdesk page itself, so `curl` must send `Sec-Fetch-Site: same-origin`. These checks never touch secrets.

```sh
H='Sec-Fetch-Site: same-origin'; B=http://127.0.0.1:4791
curl -s -H "$H" $B/api/health
```
**Expected:** `{"ok":true,"version":"…","schemaVersion":…}`. `version` is the code version, not the extension release; `0.0.0` is fine.

Semantic search model (loading takes up to a minute):
```sh
curl -s -X POST -H "$H" $B/api/search/warm
for i in $(seq 1 30); do curl -s -H "$H" $B/api/processing | grep -o '"embeddings":{[^}]*}' | grep -q '"loaded"' && break; sleep 2; done
curl -s -H "$H" $B/api/processing | grep -o '"embeddings":{[^}]*}'
```
**Expected:** `"embeddings":{"model":"gemma-q4","state":"loaded","reason":null}`. `"state":"unavailable"` → report the `reason` to the human (usually a missing model file from step 3); full-text search still works. `"loading"` after a minute → run the loop once more.

Search end to end — create a test note, find it, delete it:
```sh
ID=$(curl -s -X POST -H "$H" -H 'Content-Type: application/json' \
  -d '{"text":"Workdesk install check: purple giraffe on a bicycle"}' $B/api/notes | sed -E 's/.*"id":"([^"]+)".*/\1/')
echo "$ID"
curl -s -H "$H" "$B/api/search?q=giraffe" | grep -c "$ID"
curl -s -X DELETE -H "$H" "$B/api/records/$ID"
```
**Expected:** a record id (random letters and digits), then `1`, then `{"deleted":true}`.

AI is not configured yet, which is correct at this point:
```sh
curl -s -H "$H" $B/api/settings/ai
```
**Expected:** `{"baseUrl":"https://api.deepseek.com","model":"deepseek-flash","keySet":false,"answersSame":true}`. This endpoint never returns the key, only whether one is set.

### Step 6 — hand over to the human

Tell the human, in their language, to do these three things and to tell you when done:

1. **AI key.** Open http://localhost:4791/settings → "Processing". Enter the API address, the model and the key (any OpenAI-compatible API; for DeepSeek the defaults `https://api.deepseek.com` and `deepseek-flash` are already filled in), click "Check" — it should say the key works — then "Save". Without a key everything works except AI summaries and "Ask AI"; this step can be skipped.
2. **Firefox extension.** Download the newest `workdesk-<version>.xpi` from https://github.com/goncharovpavel/workdesk/releases/latest, then in Firefox: `about:addons` → gear icon → "Install Add-on From File…" → choose the file → "Add".
3. **Connect the extension.** `about:addons` → Workdesk → "Options": address `http://localhost:4791`; token — in Workdesk "Settings" → "Plugin" → "Copy", then paste it; click "Check".

After they confirm, check without seeing any secrets:
```sh
curl -s -H "$H" $B/api/settings/ai | grep -o '"keySet":[a-z]*'
curl -s -H "$H" $B/api/processing | grep -o '"ai":{[^}]*}\|"extension":{[^}]*}'
```
**Expected:** `"keySet":true` and `"ai":{"configured":true,…}` if they entered a key (a second `"ai":{"pending":…}` line is the processing queue, ignore it); `"extension":{"version":"0.7.1",…}` (or newer) once the extension has connected. If `version` is still `null`, ask them to click "Check" in the extension options or save any page with the toolbar button.

### Step 7 — final report

Give the human a short summary:
- the code folder and the data folder (`~/Workdesk`);
- `Workdesk: http://localhost:4791`;
- the results of step 5: health, semantic search state, test note found and deleted;
- what is left for them, if anything (key skipped, extension not connected yet);
- useful commands: `pnpm autostart:status`, `pnpm autostart:restart`, `pnpm autostart:uninstall` (removes autostart, keeps data).

Never include the token, keys or the contents of `config.json` in the report.

---

## Upgrading

From the code folder:

```sh
git pull
pnpm install
pnpm autostart:restart
```
**Expected:** `Autostart restarted: local.workdesk.server. Workdesk: http://localhost:4791.` The server applies database migrations itself and takes a snapshot first. If the release notes mention a new extension version, the human installs the new `.xpi` from Releases over the old one; extension settings are kept.

## Removing

```sh
pnpm autostart:uninstall
```
This removes autostart only; the data, config and logs stay in `~/Workdesk`. Deleting `~/Workdesk` deletes all saved records — only the human decides that, and only after a backup.
