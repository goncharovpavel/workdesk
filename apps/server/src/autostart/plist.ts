import path from 'node:path';

/**
 * Чистые функции автозапуска: plist LaunchAgent и проверки установки.
 * launchd запускает процесс с пустым окружением и не знает про PATH, поэтому в
 * ProgramArguments — абсолютный путь к node, зафиксированный при установке.
 */

export type PlistOptions = {
  label: string;
  nodePath: string;
  mainPath: string;
  workingDirectory: string;
  home: string;
  workdeskHome?: string | null;
  modelsDir?: string | null;
  dataDir: string;
  /** Абсолютный путь к точке входа tsx; по умолчанию — `tsx` (резолвится из WorkingDirectory). */
  tsxEntry?: string | null;
};

const XML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&apos;',
};

export function escapeXml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => XML_ESCAPES[char]!);
}

export function decodeXml(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

export function launchdLogPath(dataDir: string): string {
  return path.join(dataDir, 'logs', 'launchd-stderr.log');
}

export function buildPlist(options: PlistOptions): string {
  const args = [options.nodePath, '--import', options.tsxEntry ?? 'tsx', options.mainPath];
  const env: [string, string][] = [['HOME', options.home]];
  if (options.workdeskHome) env.push(['WORKDESK_HOME', options.workdeskHome]);
  if (options.modelsDir) env.push(['WORKDESK_MODELS_DIR', options.modelsDir]);
  // Под launchd stderr не ротируется: логгер пишет только в workdesk.log.
  env.push(['WORKDESK_LOG_CONSOLE', '0']);
  const string = (value: string): string => `    <string>${escapeXml(value)}</string>`;
  const envLines = env.flatMap(([key, value]) => [`    <key>${escapeXml(key)}</key>`, `    <string>${escapeXml(value)}</string>`]);
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>Label</key>',
    `  <string>${escapeXml(options.label)}</string>`,
    '  <key>ProgramArguments</key>',
    '  <array>',
    ...args.map(string),
    '  </array>',
    '  <key>WorkingDirectory</key>',
    `  <string>${escapeXml(options.workingDirectory)}</string>`,
    '  <key>RunAtLoad</key>',
    '  <true/>',
    '  <key>KeepAlive</key>',
    '  <dict>',
    '    <key>SuccessfulExit</key>',
    '    <false/>',
    '  </dict>',
    '  <key>ThrottleInterval</key>',
    '  <integer>10</integer>',
    '  <key>ProcessType</key>',
    '  <string>Interactive</string>',
    '  <key>EnvironmentVariables</key>',
    '  <dict>',
    ...envLines,
    '  </dict>',
    '  <key>StandardOutPath</key>',
    '  <string>/dev/null</string>',
    '  <key>StandardErrorPath</key>',
    `  <string>${escapeXml(launchdLogPath(options.dataDir))}</string>`,
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
}

/** Первый аргумент ProgramArguments (путь к node) из plist; null — если разобрать не удалось. */
export function nodePathFromPlist(xml: string): string | null {
  const args = /<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(xml);
  if (!args) return null;
  const first = /<string>([\s\S]*?)<\/string>/.exec(args[1] ?? '');
  return first ? decodeXml(first[1]!) : null;
}

export type InstallChecks = {
  arch: string;
  nodeVersion: string;
  webIndexExists: boolean;
  port: number;
  healthResponding: boolean;
};

export function nodeMajor(version: string): number {
  const match = /^v?(\d+)/.exec(version.trim());
  return match ? Number(match[1]) : 0;
}

/** Текст отказа установки или null, если ставить можно. Порядок проверок — как в отчёте. */
export function installError(checks: InstallChecks): string | null {
  if (checks.arch !== 'arm64') {
    return 'Autostart not installed: Node is x64. Embeddings need Node for arm64 — install it (README.md, "Requirements") and retry from a terminal without Rosetta.';
  }
  if (nodeMajor(checks.nodeVersion) < 22) {
    return `Node 22 or newer is required, found ${checks.nodeVersion}.`;
  }
  if (!checks.webIndexExists) return 'The interface is not built: run pnpm build:web.';
  if (checks.healthResponding) {
    return `Workdesk is already running on port ${checks.port}. Stop it (Ctrl+C in the window where it runs) and retry.`;
  }
  return null;
}
