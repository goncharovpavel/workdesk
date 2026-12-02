import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { KEY_VARS, keysError, signArgs, sourceFiles } from '../scripts/sign';

const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url));

describe('sign: архив исходников', () => {
  it('только плагин, shared и корневые файлы; без node_modules, dist, test-fixtures и .env', () => {
    const files = sourceFiles([
      'package.json',
      'pnpm-workspace.yaml',
      'pnpm-lock.yaml',
      'tsconfig.base.json',
      '.nvmrc',
      '.gitignore',
      'PLAN.md',
      '.env',
      'apps/server/src/app.ts',
      'apps/web/src/App.tsx',
      'apps/extension/manifest.json',
      'apps/extension/src/background/index.ts',
      'apps/extension/test-fixtures/article.html',
      'apps/extension/node_modules/x/index.js',
      'apps/extension/dist/background.js',
      'apps/extension/web-ext-artifacts/workdesk-0.4.0.xpi',
      'apps/extension/.env',
      'apps/extension/.env.local',
      'apps/extension/keys.env',
      'apps/extension/.npmrc',
      'packages/shared/.netrc',
      'packages/shared/src/index.ts',
      'packages/shared/node_modules/y.js',
    ]);
    expect(files).toEqual([
      '.nvmrc',
      'apps/extension/manifest.json',
      'apps/extension/src/background/index.ts',
      'package.json',
      'packages/shared/src/index.ts',
      'pnpm-lock.yaml',
      'pnpm-workspace.yaml',
      'tsconfig.base.json',
    ]);
  });

  it('на настоящем git ls-files: исходники плагина есть, лишнего нет', () => {
    const listed = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: REPO_ROOT, encoding: 'utf8' }).split('\n').filter(Boolean);
    const files = sourceFiles(listed);
    expect(files).toContain('apps/extension/manifest.json');
    expect(files).toContain('apps/extension/scripts/build.ts');
    expect(files).toContain('packages/shared/src/capture.ts');
    expect(files).toContain('pnpm-lock.yaml');
    for (const f of files) {
      expect(f).not.toMatch(/(^|\/)(node_modules|dist|test-fixtures|web-ext-artifacts)\//);
      expect(f).not.toMatch(/(^|\/)\.env/);
      expect(f).toMatch(/^(apps\/extension\/|packages\/shared\/|package\.json$|pnpm-workspace\.yaml$|pnpm-lock\.yaml$|tsconfig\.base\.json$|\.nvmrc$)/);
    }
  });
});

describe('sign: ключи', () => {
  it('без ключей — ошибка с именами переменных и ссылкой на инструкцию', () => {
    const msg = keysError({});
    expect(msg).toContain('WEB_EXT_API_KEY');
    expect(msg).toContain('WEB_EXT_API_SECRET');
    expect(msg).toContain('apps/extension/README.md');
  });

  it('одна переменная есть — в ошибке нет её значения', () => {
    const msg = keysError({ WEB_EXT_API_KEY: 'user:12345:678', WEB_EXT_API_SECRET: '' });
    expect(msg).toContain('WEB_EXT_API_SECRET');
    expect(msg).not.toContain('user:12345:678');
    expect(msg).not.toContain('WEB_EXT_API_KEY and');
  });

  it('обе есть — ошибки нет; в команде подписи ключей нет', () => {
    const env = { WEB_EXT_API_KEY: 'user:1:2', WEB_EXT_API_SECRET: 's3cr3t-value' };
    expect(keysError(env)).toBeNull();
    const args = signArgs('web-ext-artifacts/src.zip').join(' ');
    expect(args).toContain('--channel=unlisted');
    expect(args).toContain('--upload-source-code web-ext-artifacts/src.zip');
    expect(args).not.toMatch(/api-key|api-secret|s3cr3t|user:1:2/);
    expect(KEY_VARS).toEqual(['WEB_EXT_API_KEY', 'WEB_EXT_API_SECRET']);
  });
});
