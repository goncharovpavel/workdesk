# Workdesk — Firefox extension

For users: install the signed `.xpi` from [Releases](https://github.com/goncharovpavel/workdesk/releases/latest), see the main [README](../../README.md#firefox-extension). This file is for building and signing the extension yourself, only needed if you change it. Run the commands from the repository root.

## Build

```sh
pnpm --filter @workdesk/extension build    # output: apps/extension/dist/
```

## Temporary install

For development, gone after a Firefox restart: `about:debugging#/runtime/this-firefox` → "Load Temporary Add-on" → `apps/extension/dist/manifest.json`.

## Permanent install

The extension is signed by Mozilla as unlisted, i.e. for personal installation without being listed in the catalog. Only the committed sources of the extension and `packages/shared` are sent to Mozilla.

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

## Updating

Updating the signed extension: steps 2–4. The new `.xpi` installs over the old one, no need to remove the previous version, settings are kept. A signed extension has no "Reload" button in `about:debugging`.
