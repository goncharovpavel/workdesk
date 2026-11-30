import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build, type BuildOptions } from 'esbuild';

/**
 * Сборка плагина в apps/extension/dist/. Без секретов и отладочных режимов:
 * адрес сервера и токен вводятся на странице настроек.
 */
const root = fileURLToPath(new URL('..', import.meta.url));
const dist = path.join(root, 'dist');

fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(dist, { recursive: true });

const common: BuildOptions = {
  outdir: dist,
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'firefox142',
  sourcemap: false,
  legalComments: 'inline',
  logLevel: 'warning',
};

await build({
  ...common,
  entryPoints: {
    background: path.join(root, 'src/background/index.ts'),
    options: path.join(root, 'src/options/options.ts'),
    popup: path.join(root, 'src/popup/popup.ts'),
  },
});

// Внедряемый скрипт: значение последнего выражения — результат scripting.executeScript.
await build({
  ...common,
  entryPoints: { page: path.join(root, 'src/page/index.ts') },
  globalName: 'WorkdeskPage',
  footer: { js: 'WorkdeskPage.snapshot();' },
});

fs.copyFileSync(path.join(root, 'manifest.json'), path.join(dist, 'manifest.json'));
fs.copyFileSync(path.join(root, 'src/options/options.html'), path.join(dist, 'options.html'));
fs.copyFileSync(path.join(root, 'src/popup/popup.html'), path.join(dist, 'popup.html'));
fs.cpSync(path.join(root, 'icons'), path.join(dist, 'icons'), { recursive: true });
// Описание и подпись команды для about:addons: на языке Firefox, запасной — en (`default_locale`).
fs.cpSync(path.join(root, '_locales'), path.join(dist, '_locales'), { recursive: true });

// Golos Text — те же файлы, что у веб-интерфейса: только cyrillic и latin, без сети.
const fontPackage = path.dirname(createRequire(import.meta.url).resolve('@fontsource-variable/golos-text/package.json'));
const fontDir = path.join(dist, 'fonts');
fs.mkdirSync(fontDir, { recursive: true });
for (const subset of ['cyrillic', 'latin']) {
  const file = `golos-text-${subset}-wght-normal.woff2`;
  fs.copyFileSync(path.join(fontPackage, 'files', file), path.join(fontDir, file));
}

const sizes = fs
  .readdirSync(dist)
  .map((name) => `${name} ${(fs.statSync(path.join(dist, name)).size / 1024).toFixed(0)} KB`)
  .join(', ');
console.log(`extension build: ${sizes}`);
