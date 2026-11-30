export const DEFAULT_PORT = 4791;
export const TOKEN_HEADER = 'x-workdesk-token';
/** Версия плагина в запросах к `/api/capture*` — сервер запоминает последнюю для настроек. */
export const EXTENSION_VERSION_HEADER = 'x-workdesk-extension';
export type HealthResponse = { ok: true; version: string; schemaVersion: number };
export * from './capture';
export * from './blocks';
export * from './records';
export * from './notes';
export * from './ai';
export * from './ask';
export * from './domains';
export * from './rules';
export * from './storage';
export * from './lang';
