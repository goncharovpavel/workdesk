import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * Подпись плагина в Mozilla как «unlisted» (для личной установки, без публикации в каталоге).
 *   pnpm --filter @workdesk/extension sign           — сборка, lint, архив исходников, загрузка в Mozilla;
 *   pnpm --filter @workdesk/extension sign --check   — всё, кроме загрузки: печатает файлы архива и команду.
 * Ключи — только из переменных WEB_EXT_API_KEY и WEB_EXT_API_SECRET (их читает сам web-ext).
 * Скрипт их не печатает, не пишет в файлы и не принимает аргументами.
 */

const EXTENSION_DIR = fileURLToPath(new URL('..', import.meta.url));
const REPO_ROOT = path.resolve(EXTENSION_DIR, '../..');
const ARTIFACTS_DIR = path.join(EXTENSION_DIR, 'web-ext-artifacts');
const WEB_EXT = path.join(EXTENSION_DIR, 'node_modules/.bin/web-ext');
export const KEY_VARS = ['WEB_EXT_API_KEY', 'WEB_EXT_API_SECRET'] as const;
export const INSTRUCTIONS = 'README.md, раздел «Плагин Firefox», «Постоянная установка»';

/** Корневые файлы, без которых исходники не собрать. */
const ROOT_FILES = new Set(['package.json', 'pnpm-workspace.yaml', 'pnpm-lock.yaml', 'tsconfig.base.json', '.nvmrc']);
const SOURCE_DIRS = ['apps/extension/', 'packages/shared/'];
/** Сегменты пути, которых в архиве быть не должно. */
const EXCLUDED_SEGMENTS = new Set(['node_modules', 'dist', 'test-fixtures', 'web-ext-artifacts', 'coverage', '.claude']);
const SECRET_NAME = /^\.env(\.|$)|\.env$|\.(pem|key|p12)$|^credentials|^\.npmrc$|^\.netrc$/i;

/** Файлы архива исходников из списка `git ls-files` (пути от корня репозитория). */
export function sourceFiles(files: readonly string[]): string[] {
  return files
    .filter((f) => ROOT_FILES.has(f) || SOURCE_DIRS.some((d) => f.startsWith(d)))
    .filter((f) => {
      const parts = f.split('/');
      if (parts.some((p) => EXCLUDED_SEGMENTS.has(p))) return false;
      return !SECRET_NAME.test(parts[parts.length - 1]!);
    })
    .sort();
}

/** Нет ключей → текст ошибки (только имена переменных, без значений); есть → null. */
export function keysError(env: NodeJS.ProcessEnv): string | null {
  const missing = KEY_VARS.filter((name) => !env[name]?.trim());
  if (missing.length === 0) return null;
  return `Нет ${missing.join(' и ')} в окружении. Ключи берутся на https://addons.mozilla.org/developers/addon/api/key/, порядок — ${INSTRUCTIONS}.`;
}

/** Аргументы `web-ext sign` (ключей среди них нет: web-ext берёт их из окружения). */
export function signArgs(archive: string): string[] {
  return ['sign', '--channel=unlisted', '--source-dir', 'dist', '--artifacts-dir', path.relative(EXTENSION_DIR, ARTIFACTS_DIR), '--upload-source-code', archive];
}

export function sourceReadme(version: string, nodeVersion: string, pnpmVersion: string): string {
  return `# Workdesk — source code of the Firefox extension ${version}

The extension is bundled with esbuild from TypeScript, without minification.
The build reproduces \`apps/extension/dist/\` exactly.

Requirements: Node.js ${nodeVersion} (see \`.nvmrc\`), pnpm ${pnpmVersion}. macOS or Linux.

Build, from the root of this archive:

    pnpm install --frozen-lockfile
    pnpm --filter @workdesk/extension build

Output: \`apps/extension/dist/\` (manifest.json, background.js, page.js, popup.js, options.js, *.html).
Third-party code: @mozilla/readability (bundled into page.js, unmodified).

---

Исходники плагина Workdesk ${version}. Сборка — две команды выше, результат — \`apps/extension/dist/\`.
`;
}

function run(cmd: string, args: string[], cwd: string): string {
  return execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
}

type LintReport = { summary: { errors: number; warnings: number; notices: number }; warnings: { code: string; file?: string; message: string }[] };

function lint(): LintReport {
  const res = spawnSync(WEB_EXT, ['lint', '--source-dir', 'dist', '--output', 'json'], { cwd: EXTENSION_DIR, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const start = res.stdout.indexOf('{');
  if (start < 0) throw new Error(`web-ext lint: нет отчёта (${res.stderr.slice(0, 300)})`);
  return JSON.parse(res.stdout.slice(start)) as LintReport;
}

function makeArchive(files: string[], version: string): string {
  fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });
  const archive = path.join(ARTIFACTS_DIR, `workdesk-${version}-source.zip`);
  fs.rmSync(archive, { force: true });
  const zip = spawnSync('zip', ['-X', '-q', archive, '-@'], { cwd: REPO_ROOT, input: files.join('\n') + '\n', encoding: 'utf8' });
  if (zip.status !== 0) throw new Error(`zip: ${zip.stderr}`);
  const extra = fs.mkdtempSync(path.join(os.tmpdir(), 'workdesk-sign-'));
  try {
    const nodeVersion = fs.readFileSync(path.join(REPO_ROOT, '.nvmrc'), 'utf8').trim();
    const pnpmVersion = run('pnpm', ['--version'], REPO_ROOT).trim();
    fs.writeFileSync(path.join(extra, 'SOURCE-README.md'), sourceReadme(version, nodeVersion, pnpmVersion));
    const add = spawnSync('zip', ['-X', '-q', '-j', archive, path.join(extra, 'SOURCE-README.md')], { encoding: 'utf8' });
    if (add.status !== 0) throw new Error(`zip: ${add.stderr}`);
  } finally {
    fs.rmSync(extra, { recursive: true, force: true });
  }
  return archive;
}

async function main(): Promise<void> {
  const check = process.argv.includes('--check');
  const keys = keysError(process.env);
  if (!check && keys) {
    console.error(keys);
    process.exit(1);
  }
  // Настоящая подпись — только из закоммиченного: в Mozilla уходят ровно проверенные файлы, а случайный
  // незакоммиченный файл (например, .npmrc с токеном) не попадёт в архив. --check показывает и новые файлы.
  if (!check) {
    const dirty = run('git', ['status', '--porcelain', '--', ...SOURCE_DIRS, ...ROOT_FILES], REPO_ROOT).trim();
    if (dirty) {
      console.error(`[sign] стоп: в исходниках плагина есть незакоммиченные изменения или новые файлы:\n${dirty}\nЗакоммитьте их или уберите и запустите снова.`);
      process.exit(1);
    }
  }
  const version = (JSON.parse(fs.readFileSync(path.join(EXTENSION_DIR, 'manifest.json'), 'utf8')) as { version: string }).version;
  console.log(`[sign] версия ${version}. Mozilla не подпишет ту же версию дважды: перед каждой подписью поднимите version в manifest.json.`);

  // 1. Обычная сборка и lint: 0 ошибок, иначе стоп.
  run(process.execPath, ['--import', 'tsx', 'scripts/build.ts'], EXTENSION_DIR);
  const report = lint();
  console.log(`[sign] web-ext lint: ошибок ${report.summary.errors}, предупреждений ${report.summary.warnings}, заметок ${report.summary.notices}`);
  for (const w of report.warnings) console.log(`  предупреждение ${w.code} ${w.file ?? ''}`);
  if (report.summary.errors > 0) {
    console.error('[sign] стоп: web-ext lint нашёл ошибки');
    process.exit(1);
  }

  // 2. Архив исходников для проверки Mozilla.
  const listed = run('git', check ? ['ls-files', '-z', '--cached', '--others', '--exclude-standard'] : ['ls-files', '-z', '--cached'], REPO_ROOT)
    .split('\0')
    .filter((f) => f !== '' && fs.existsSync(path.join(REPO_ROOT, f)));
  const files = sourceFiles(listed);
  const archive = makeArchive(files, version);
  const inArchive = run('zipinfo', ['-1', archive], REPO_ROOT).trim().split('\n');
  console.log(`[sign] архив исходников: ${path.relative(REPO_ROOT, archive)} (${(fs.statSync(archive).size / 1024).toFixed(0)} КБ, файлов ${inArchive.length})`);
  for (const f of inArchive) console.log(`  ${f}`);

  // 3. Подпись.
  const args = signArgs(path.relative(EXTENSION_DIR, archive));
  console.log(`[sign] команда (из apps/extension, ключи — из окружения): web-ext ${args.join(' ')}`);
  if (check) {
    console.log(`[sign] --check: загрузки в Mozilla не было.${keys ? ` Для подписи: ${keys}` : ''}`);
    return;
  }
  const res = spawnSync(WEB_EXT, args, { cwd: EXTENSION_DIR, stdio: 'inherit' });
  if (res.status !== 0) {
    console.error('[sign] web-ext sign завершился с ошибкой');
    process.exit(res.status ?? 1);
  }
  console.log(`[sign] готово: подписанный .xpi — в ${path.relative(REPO_ROOT, ARTIFACTS_DIR)}/`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
