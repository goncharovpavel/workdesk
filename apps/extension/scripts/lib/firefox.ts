import fs from 'node:fs';
import path from 'node:path';
import { FIREFOX_BIN, spawnManaged, type Managed } from './procs';

/**
 * Свой Firefox: только временный профиль, headless, Marionette на своём порту.
 * Профиль пользователя не читается и не трогается; MOZ_NO_REMOTE=1 исключает передачу команд
 * в уже запущенный Firefox пользователя. Останавливается только по своим PID.
 */
export const BASE_PREFS: Record<string, string | number | boolean> = {
  'browser.shell.checkDefaultBrowser': false,
  'browser.startup.page': 0,
  'browser.startup.homepage_override.mstone': 'ignore',
  'browser.aboutwelcome.enabled': false,
  'browser.tabs.warnOnClose': false,
  'browser.newtabpage.enabled': false,
  'browser.newtab.preload': false,
  'app.update.enabled': false,
  'app.update.auto': false,
  'app.normandy.enabled': false,
  'datareporting.policy.dataSubmissionEnabled': false,
  'datareporting.healthreport.uploadEnabled': false,
  'toolkit.telemetry.enabled': false,
  'toolkit.telemetry.unified': false,
  'network.captive-portal-service.enabled': false,
  'network.connectivity-service.enabled': false,
  'browser.safebrowsing.malware.enabled': false,
  'browser.safebrowsing.phishing.enabled': false,
  'browser.safebrowsing.downloads.enabled': false,
  'extensions.update.enabled': false,
  'extensions.getAddons.cache.enabled': false,
  'media.autoplay.default': 5,
  // Фикстуры по http: без попыток https.
  'dom.security.https_first': false,
  'dom.security.https_first_schemeless': false,
  'browser.fixup.alternate.enabled': false,
};

export type FirefoxOptions = {
  profileDir: string;
  logFile: string;
  marionettePort: number;
  prefs?: Record<string, string | number | boolean>;
  width?: number;
  height?: number;
};

function prefLine(key: string, value: string | number | boolean): string {
  return `user_pref(${JSON.stringify(key)}, ${JSON.stringify(value)});`;
}

export function startFirefox(options: FirefoxOptions): Managed {
  fs.mkdirSync(options.profileDir, { recursive: true });
  const prefs = { ...BASE_PREFS, 'marionette.port': options.marionettePort, ...options.prefs };
  fs.writeFileSync(path.join(options.profileDir, 'user.js'), Object.entries(prefs).map(([k, v]) => prefLine(k, v)).join('\n') + '\n');
  return spawnManaged('firefox', FIREFOX_BIN, ['-headless', '-no-remote', '-profile', options.profileDir, '--marionette', 'about:blank'], {
    logFile: options.logFile,
    markers: [options.profileDir],
    env: {
      MOZ_HEADLESS: '1',
      MOZ_NO_REMOTE: '1',
      // Контекст chrome в Marionette (жесты, WebExtensionPolicy).
      MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1',
      MOZ_HEADLESS_WIDTH: String(options.width ?? 1280),
      MOZ_HEADLESS_HEIGHT: String(options.height ?? 900),
    },
  });
}
