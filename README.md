# Workdesk

**English** · [Русский](README.ru.md)

[![Latest release](https://img.shields.io/github/v/release/goncharovpavel/workdesk)](https://github.com/goncharovpavel/workdesk/releases/latest) [![License: MIT](https://img.shields.io/github/license/goncharovpavel/workdesk)](LICENSE)

Save a page from Firefox with one click, find it later by meaning or ask an AI about your own collection. No inbox, no folders, no manual tags. Everything runs locally on your Mac. Website: https://workdesk.goncharov.me/

![Workdesk search](apps/landing/src/assets/shots/en/3-search-light.png)

## Requirements

- Mac with Apple Silicon.
- Firefox 142 or newer.
- Your own AI key: DeepSeek or another OpenAI-compatible one. Without it everything works except summaries and "Ask AI".
- A coding agent to install it: Claude Code, Codex, OpenCode or similar. It also installs Node 22 for arm64 and pnpm if needed.

## Installation

Give your coding agent this phrase:

```
Install Workdesk following https://github.com/goncharovpavel/workdesk/blob/main/INSTALL-AGENT.md
```

The agent installs the server with autostart and checks that it works, in about 10 minutes. Then you do three things yourself:

1. **AI key:** Workdesk → "Settings" → "Processing". Never give the key to the agent.
2. **Firefox extension:** install the `.xpi` from [Releases](https://github.com/goncharovpavel/workdesk/releases/latest).
3. **Token:** Workdesk → "Settings" → "Plugin" → "Copy", then paste it into the extension options.

To update, run `git pull && pnpm install && pnpm autostart:restart` in the Workdesk folder (or ask the agent), and install the new `.xpi` if the release notes say so.

Questions and bugs: [GitHub Issues](https://github.com/goncharovpavel/workdesk/issues).

## Features

- **Save** with the toolbar button or `Control+Shift+S`: link, page card, clean text and a thumbnail, plus an optional "why". Right click → "Remember selection" saves selected text as a note.
- **Automatic processing:** the AI picks the record type and writes a summary and tags.
- **Search** by words and by meaning, on your Mac, offline. A Russian query finds an English page.
- **"Ask AI"** answers from your own collection with links to sources.
- **Notes** with autosave; private notes never go to the AI.

Only the text of non-private records and your "Ask AI" questions go to the AI provider. DeepSeek processes data in China; if that matters, use another provider.

## Documentation

- [Reference](docs/REFERENCE.md): embedding model, config, AI key, autostart, data and snapshots.
- [Design and decisions](docs/DESIGN.md): how saving, processing, search and security work, and why.
- [Development](docs/DEVELOPMENT.md): stack, checks, e2e, search measurement. Extension build and signing: [apps/extension/README.md](apps/extension/README.md).

## License

[MIT](LICENSE). The EmbeddingGemma model is not part of this repository; Google distributes it under the [Gemma Terms of Use](https://ai.google.dev/gemma/terms), and you download it yourself.
