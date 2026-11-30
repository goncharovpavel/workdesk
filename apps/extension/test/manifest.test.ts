import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { menuItems } from '../src/background/menus';
import { setLang } from '../src/i18n';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

type Manifest = {
  permissions?: string[];
  host_permissions?: string[];
  optional_permissions?: string[];
  optional_host_permissions?: string[];
  content_scripts?: unknown;
  version?: string;
  name?: string;
  description?: string;
  default_locale?: string;
  action?: { default_popup?: string; default_title?: string };
  commands?: Record<string, { suggested_key?: { default?: string }; description?: string }>;
  background?: { scripts?: string[]; service_worker?: string };
  options_ui?: { page: string };
  browser_specific_settings?: { gecko?: { id?: string; strict_min_version?: string } };
};

let manifest: Manifest;
let bundle: string;

beforeAll(() => {
  // Проверяется именно собранный dist/manifest.json обычной сборки.
  execFileSync(process.execPath, ['--import', 'tsx', 'scripts/build.ts'], { cwd: ROOT, stdio: 'pipe' });
  manifest = JSON.parse(fs.readFileSync(`${ROOT}dist/manifest.json`, 'utf8')) as Manifest;
  bundle = ['background.js', 'page.js', 'options.js', 'popup.js'].map((f) => fs.readFileSync(`${ROOT}dist/${f}`, 'utf8')).join('\n');
}, 60_000);

describe('собранный манифест', () => {
  it('права ровно activeTab, scripting, menus, alarms, storage', () => {
    expect([...(manifest.permissions ?? [])].sort()).toEqual(['activeTab', 'alarms', 'menus', 'scripting', 'storage']);
  });

  it('хосты ровно localhost и 127.0.0.1', () => {
    expect([...(manifest.host_permissions ?? [])].sort()).toEqual(['http://127.0.0.1/*', 'http://localhost/*']);
  });

  it('нет <all_urls>, tabs, content_scripts и необязательных прав', () => {
    const text = JSON.stringify(manifest);
    expect(text).not.toContain('<all_urls>');
    expect(manifest.permissions).not.toContain('tabs');
    expect(manifest.content_scripts).toBeUndefined();
    expect(manifest.optional_permissions).toBeUndefined();
    expect(manifest.optional_host_permissions).toBeUndefined();
  });

  it('фон, окошко, команда _execute_action, настройки, gecko', () => {
    expect(manifest.version).toBe('0.7.0');
    expect(manifest.background).toEqual({ scripts: ['background.js'] });
    expect(manifest.action?.default_popup).toBe('popup.html');
    // Кнопка и клавиша открывают окошко; своей команды save-page больше нет.
    expect(Object.keys(manifest.commands ?? {})).toEqual(['_execute_action']);
    expect(manifest.commands?._execute_action?.suggested_key?.default).toBe('MacCtrl+Shift+S');
    expect(manifest.commands?._execute_action?.description).toBe('__MSG_commandSavePage__');
    expect(manifest.options_ui?.page).toBe('options.html');
    expect(manifest.browser_specific_settings?.gecko?.id).toBe('workdesk@local.workdesk');
    expect(manifest.browser_specific_settings?.gecko?.strict_min_version).toBeTruthy();
    for (const f of ['background.js', 'page.js', 'options.js', 'options.html', 'popup.js', 'popup.html']) expect(fs.existsSync(`${ROOT}dist/${f}`)).toBe(true);
  });

  // Mozilla считает передачей всё, что уходит «за пределы плагина или браузера», — в том числе на локальный сервер.
  it('gecko.id прежний, data_collection_permissions — содержимое сайтов и посещённые страницы', () => {
    const gecko = manifest.browser_specific_settings?.gecko as { id?: string; data_collection_permissions?: { required?: string[] } };
    expect(gecko.id).toBe('workdesk@local.workdesk');
    expect(gecko.data_collection_permissions?.required).toEqual(['websiteContent', 'browsingActivity']);
  });

  it('локали: default_locale en, __MSG_ в описаниях, _locales в dist с теми же ключами', () => {
    expect(manifest.default_locale).toBe('en');
    expect(manifest.name).toBe('Workdesk');
    expect(manifest.description).toBe('__MSG_extensionDescription__');
    expect(manifest.action?.default_title).toBe('__MSG_actionTitle__');
    const read = (lang: string) => JSON.parse(fs.readFileSync(`${ROOT}dist/_locales/${lang}/messages.json`, 'utf8')) as Record<string, { message: string }>;
    const en = read('en');
    const ru = read('ru');
    expect(Object.keys(ru).sort()).toEqual(Object.keys(en).sort());
    for (const key of ['extensionDescription', 'actionTitle', 'commandSavePage']) {
      expect(en[key]?.message, key).toBeTruthy();
      expect(ru[key]?.message, key).toMatch(/[А-Яа-я]/);
      expect(en[key]?.message, key).not.toMatch(/[А-Яа-я]/);
    }
  });

  it('пункты меню: «Сохранить страницу» (страница и выделение) и «Запомнить выделенное» (только выделение)', () => {
    const items = () => menuItems().map((m) => [m.id, m.title, [...m.contexts]]);
    expect(items()).toEqual([
      ['save-page', 'Сохранить страницу в Workdesk', ['page', 'selection']],
      ['remember-selection', 'Запомнить выделенное', ['selection']],
    ]);
    setLang('en');
    try {
      expect(items()).toEqual([
        ['save-page', 'Save page to Workdesk', ['page', 'selection']],
        ['remember-selection', 'Remember selection', ['selection']],
      ]);
    } finally {
      setLang('ru');
    }
    // Права для меню — то же `menus`, что и в этапе 2.
    expect(manifest.permissions).toContain('menus');
    expect(bundle).toContain('remember-selection');
  });

  it('в сборке нет вшитых токенов и отладочных режимов', () => {
    expect(bundle).not.toMatch(/__WORKDESK_|WORKDESK_TOKEN|WORKDESK_JOBS|LIMITED_FETCH|single-file/i);
  });
});
