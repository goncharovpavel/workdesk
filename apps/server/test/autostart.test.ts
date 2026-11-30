import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildPlist, decodeXml, escapeXml, installError, nodePathFromPlist } from '../src/autostart/plist';
import { install, restart, status, uninstall, type LaunchctlResult } from '../scripts/autostart';

let tmp: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'workdesk-autostart-test-'));
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

function configXml(): string {
  return '<?xml version="1.0"?><plist><dict></dict></plist>';
}

function values(xml: string, key: string): string[] {
  const block = new RegExp(`<key>${key}</key>\\s*(?:<array>([\\s\\S]*?)</array>|<string>([\\s\\S]*?)</string>)`).exec(xml);
  if (!block) return [];
  if (block[2] !== undefined) return [decodeXml(block[2])];
  return [...(block[1] ?? '').matchAll(/<string>([\s\S]*?)<\/string>/g)].map((m) => decodeXml(m[1]!));
}

describe('buildPlist', () => {
  const base = {
    label: 'local.workdesk.test',
    nodePath: '/opt/node & <arm>/bin/node',
    mainPath: "/tmp/a b/main's.ts",
    workingDirectory: '/tmp/work desk',
    home: '/Users/a&b',
    dataDir: '/tmp/data <1>',
    workdeskHome: '/tmp/home & co',
    modelsDir: '/tmp/models "<x>"',
  };

  it('аргументы: абсолютный node, --import, tsx, main.ts; RunAtLoad и KeepAlive.SuccessfulExit=false', () => {
    const xml = buildPlist(base);
    expect(values(xml, 'ProgramArguments')).toEqual([
      '/opt/node & <arm>/bin/node',
      '--import',
      'tsx',
      "/tmp/a b/main's.ts",
    ]);
    expect(values(xml, 'WorkingDirectory')).toEqual(['/tmp/work desk']);
    expect(xml).toContain('<key>RunAtLoad</key>\n  <true/>');
    expect(xml).toMatch(/<key>KeepAlive<\/key>\s*<dict>\s*<key>SuccessfulExit<\/key>\s*<false\/>\s*<\/dict>/);
    expect(xml).toMatch(/<key>ThrottleInterval<\/key>\s*<integer>10<\/integer>/);
    expect(values(xml, 'StandardOutPath')).toEqual(['/dev/null']);
    expect(values(xml, 'StandardErrorPath')).toEqual(['/tmp/data <1>/logs/launchd-stderr.log']);
    expect(values(xml, 'HOME')).toEqual(['/Users/a&b']);
    expect(values(xml, 'WORKDESK_HOME')).toEqual(['/tmp/home & co']);
    expect(values(xml, 'WORKDESK_MODELS_DIR')).toEqual(['/tmp/models "<x>"']);
    expect(values(xml, 'WORKDESK_LOG_CONSOLE')).toEqual(['0']);
  });

  it('путь с пробелом, & и < экранирован, значения разбираются обратно', () => {
    const xml = buildPlist(base);
    expect(xml).toContain('&amp;');
    expect(xml).toContain('&lt;');
    expect(xml).toContain('&apos;');
    expect(xml).not.toContain('/opt/node & <arm>');
    const valuesBack = values(xml, 'ProgramArguments');
    expect(valuesBack[0]).toBe(base.nodePath);
    expect(nodePathFromPlist(xml)).toBe(base.nodePath);
    expect(escapeXml(`&<>"'`)).toBe('&amp;&lt;&gt;&quot;&apos;');
    expect(decodeXml('&amp;&lt;&gt;&quot;&apos;')).toBe(`&<>"'`);
  });

  it('WORKDESK_HOME пишется только если задан', () => {
    const xml = buildPlist({ ...base, workdeskHome: null, modelsDir: null });
    expect(values(xml, 'HOME')).toEqual(['/Users/a&b']);
    expect(xml).not.toContain('<key>WORKDESK_HOME</key>');
    expect(xml).not.toContain('<key>WORKDESK_MODELS_DIR</key>');
  });
});

describe('проверки установки', () => {
  const ok = { arch: 'arm64', nodeVersion: 'v22.23.5', webIndexExists: true, port: 4801, healthResponding: false };

  it('x64, Node 20, нет сборки, занятый порт — тексты из брифа', () => {
    expect(installError({ ...ok, arch: 'x64' })).toBe(
      'Autostart not installed: Node is x64. Embeddings need Node for arm64 — install it (README.md, "Requirements") and retry from a terminal without Rosetta.',
    );
    expect(installError({ ...ok, nodeVersion: 'v20.11.0' })).toBe('Node 22 or newer is required, found v20.11.0.');
    expect(installError({ ...ok, webIndexExists: false })).toBe('The interface is not built: run pnpm build:web.');
    expect(installError({ ...ok, healthResponding: true })).toBe(
      'Workdesk is already running on port 4801. Stop it (Ctrl+C in the window where it runs) and retry.',
    );
    expect(installError(ok)).toBeNull();
  });
});

function deps(over: Partial<Parameters<typeof install>[0]> = {}) {
  const lines: string[] = [];
  const errors: string[] = [];
  const calls: string[][] = [];
  let healthCalls = 0;
  return {
    lines,
    errors,
    calls,
    options: {
      home: path.join(tmp, 'home'),
      plistDir: path.join(tmp, 'launchagents'),
      label: 'local.workdesk.e2e-4801',
      uid: 501,
      arch: 'arm64',
      nodeVersion: 'v22.23.5',
      nodePath: '/opt/homebrew/bin/node',
      webIndex: path.join(tmp, 'web/index.html'),
      waitMs: 200,
      pollMs: 1,
      sleep: async () => undefined,
      stdout: (line: string) => lines.push(line),
      stderr: (line: string) => errors.push(line),
      launchctl: async (args: string[]): Promise<LaunchctlResult> => {
        calls.push(args);
        return { code: 0, stdout: '', stderr: '' };
      },
      health: async () => {
        healthCalls++;
        return healthCalls === 1 ? null : { ok: true, schemaVersion: 6 };
      },
      ...over,
    } satisfies Parameters<typeof install>[0],
  };
}

function webIndex(): string {
  const file = path.join(tmp, 'web/index.html');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '<p>ok</p>');
  return file;
}

describe('install', () => {
  it('x64 и Node 20: отказ, plist не создан', async () => {
    webIndex();
    const x64 = deps({ arch: 'x64' });
    expect(await install(x64.options)).toBe(1);
    expect(x64.errors.join('\n')).toContain('Node is x64');
    expect(fs.existsSync(path.join(x64.options.plistDir!, 'local.workdesk.e2e-4801.plist'))).toBe(false);

    const old = deps({ nodeVersion: 'v20.11.0' });
    expect(await install(old.options)).toBe(1);
    expect(old.errors.join('\n')).toContain('Node 22 or newer is required, found v20.11.0.');
  });

  it('нет web/dist — отказ', async () => {
    const d = deps();
    expect(await install(d.options)).toBe(1);
    expect(d.errors.join('\n')).toBe('The interface is not built: run pnpm build:web.');
  });

  it('health уже отвечает — отказ', async () => {
    const d = deps({ health: async () => ({ ok: true }) });
    d.options.webIndex = webIndex();
    expect(await install(d.options)).toBe(1);
    expect(d.errors.join('\n')).toContain('Workdesk is already running on port');
    expect(d.calls).toEqual([]);
  });

  it('bootout и bootstrap по порядку, plist с нужной меткой, health после загрузки', async () => {
    const d = deps();
    d.options.webIndex = webIndex();
    expect(await install(d.options)).toBe(0);
    expect(d.calls).toEqual([
      ['bootout', 'gui/501/local.workdesk.e2e-4801'],
      ['bootstrap', 'gui/501', path.join(d.options.plistDir!, 'local.workdesk.e2e-4801.plist')],
    ]);
    const xml = fs.readFileSync(path.join(d.options.plistDir!, 'local.workdesk.e2e-4801.plist'), 'utf8');
    expect(xml).toContain('<string>local.workdesk.e2e-4801</string>');
    expect(d.lines.join('\n')).toContain('Autostart installed: local.workdesk.e2e-4801, Node /opt/homebrew/bin/node (v22.23.5, arm64)');
    expect(fs.statSync(path.join(d.options.plistDir!, 'local.workdesk.e2e-4801.plist')).mode & 0o777).toBe(0o644);
  });

  it('bootout перед bootstrap: «не загружен» пропускается, другая ошибка — отказ', async () => {
    const notLoaded = deps();
    notLoaded.options.launchctl = async (args) => {
      notLoaded.calls.push(args);
      return args[0] === 'bootout' ? { code: 3, stdout: '', stderr: 'Boot-out failed: 3: No such process' } : { code: 0, stdout: '', stderr: '' };
    };
    notLoaded.options.webIndex = webIndex();
    expect(await install(notLoaded.options)).toBe(0);
    expect(notLoaded.errors).toEqual([]);
    expect(notLoaded.calls.map((c) => c[0])).toEqual(['bootout', 'bootstrap']);

    const denied = deps();
    denied.options.launchctl = async (args) => {
      denied.calls.push(args);
      return args[0] === 'bootout' ? { code: 1, stdout: '', stderr: 'Boot-out failed: 1: Operation not permitted' } : { code: 0, stdout: '', stderr: '' };
    };
    denied.options.webIndex = webIndex();
    expect(await install(denied.options)).toBe(1);
    expect(denied.calls.map((c) => c[0])).toEqual(['bootout']);
    expect(denied.errors.join('\n')).toBe('Could not install autostart: Boot-out failed: 1: Operation not permitted');
  });

  it('health не ответил — код 1 и хвост launchd-stderr.log', async () => {
    const d = deps({ health: async () => null });
    d.options.webIndex = webIndex();
    expect(await install(d.options)).toBe(1);
    expect(d.errors.join('\n')).toContain('The server did not respond in 0 s');
  });

  it('--dry-run печатает plist и не вызывает launchctl и не пишет файл', async () => {
    const d = deps({
      label: undefined,
      dryRun: true,
      launchctl: async () => {
        throw new Error('launchctl не должен вызываться');
      },
      health: async () => {
        throw new Error('health не должен вызываться');
      },
    });
    expect(await install(d.options)).toBe(0);
    expect(d.calls).toEqual([]);
    expect(d.lines.join('\n')).toContain('local.workdesk.server');
    expect(d.lines.join('\n')).toContain('<key>ProgramArguments</key>');
    expect(fs.existsSync(d.options.plistDir!)).toBe(false);
  });
});

describe('uninstall, restart, status', () => {
  it('uninstall: не загружен (код 3, No such process) — не ошибка, plist удалён, данные целы', async () => {
    const d = deps({ launchctl: async () => ({ code: 3, stdout: '', stderr: 'Boot-out failed: 3: No such process' }) });
    const plistDir = d.options.plistDir!;
    const plist = path.join(plistDir, 'local.workdesk.e2e-4801.plist');
    fs.mkdirSync(plistDir, { recursive: true });
    fs.writeFileSync(plist, configXml());
    const dataFile = path.join(d.options.home!, 'data/workdesk.db');
    fs.mkdirSync(path.dirname(dataFile), { recursive: true });
    fs.writeFileSync(dataFile, 'db');

    expect(await uninstall(d.options)).toBe(0);
    expect(fs.existsSync(plist)).toBe(false);
    expect(fs.readFileSync(dataFile, 'utf8')).toBe('db');
    expect(d.lines.join('\n')).toMatch(/^Autostart removed\. Data in .+ is untouched\.$/);
  });

  it('uninstall: другая ошибка bootout — код 1, plist не удалён', async () => {
    const d = deps({ launchctl: async () => ({ code: 1, stdout: '', stderr: 'Boot-out failed: 1: Operation not permitted' }) });
    const plistDir = d.options.plistDir!;
    const plist = path.join(plistDir, 'local.workdesk.e2e-4801.plist');
    fs.mkdirSync(plistDir, { recursive: true });
    fs.writeFileSync(plist, configXml());

    expect(await uninstall(d.options)).toBe(1);
    expect(fs.existsSync(plist)).toBe(true);
    expect(d.errors.join('\n')).toBe('Autostart not removed: Boot-out failed: 1: Operation not permitted');
  });

  it('--dry-run у uninstall/restart/status: отказ, launchctl и файлы не трогаются', async () => {
    for (const command of [uninstall, restart, status]) {
      const d = deps({
        dryRun: true,
        launchctl: async () => {
          throw new Error('launchctl не должен вызываться');
        },
      });
      expect(await command(d.options)).toBe(1);
      expect(d.errors.join('\n')).toBe('--dry-run is supported only for install');
      expect(d.calls).toEqual([]);
      expect(fs.existsSync(d.options.plistDir!)).toBe(false);
    }
  });

  it('restart: не загружен — подсказка install', async () => {
    const d = deps({ launchctl: async () => ({ code: 1, stdout: '', stderr: 'not found' }) });
    expect(await restart(d.options)).toBe(1);
    expect(d.errors.join('\n')).toBe('Autostart is not installed: pnpm autostart:install');
  });

  it('status: node из plist не найден — «переустанови автозапуск»', async () => {
    const d = deps({ launchctl: async () => ({ code: 1, stdout: '', stderr: 'not found' }), health: async () => null });
    const plistDir = d.options.plistDir!;
    fs.mkdirSync(plistDir, { recursive: true });
    const xml = buildPlist({
      label: 'local.workdesk.e2e-4801',
      nodePath: path.join(tmp, 'нет-такого-node'),
      mainPath: '/tmp/main.ts',
      workingDirectory: '/tmp',
      home: '/Users/test',
      dataDir: '/tmp/data',
    });
    fs.writeFileSync(path.join(plistDir, 'local.workdesk.e2e-4801.plist'), xml);

    expect(await status(d.options)).toBe(0);
    const text = d.lines.join('\n');
    expect(text).toContain('loaded');
    expect(text).toContain(`Node ${path.join(tmp, 'нет-такого-node')} not found — reinstall autostart: pnpm autostart:install`);
  });
});
