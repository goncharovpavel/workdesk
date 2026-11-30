import type { Lang, RecordType } from '@workdesk/shared';
import { getLanguage } from './settings/language';

/** Тексты сервера, которые показывает интерфейс. Лог, CLI и ошибки проверки — по-английски, без словаря. */

const typeLabelsRu: Record<RecordType, string> = {
  article: 'статья',
  discussion: 'обсуждение',
  service: 'сервис',
  tool: 'инструмент',
  note: 'заметка',
  other: 'другое',
};

export const ru = {
  webNotBuilt: 'Интерфейс не собран: выполните pnpm build:web',
  untitled: 'Без названия',
  noteFallback: 'Заметка',
  typeLabels: typeLabelsRu,
  askNotFound: 'В базе не найдено.',
  askPrivate: 'Приватные записи не отправляются AI',
  askFailed: 'Не удалось получить ответ',
  askNoAnswer: 'Ответ не получен',
  askNoAnswerLimit: 'Ответ не получен: модель не уложилась в лимит',
  aiNotConfigured: 'AI не настроен',
  aiPrivateCancelled: (n: number) => `запрос к AI отменён: приватные или удалённые записи (${n})`,
  aiKeyRejected: (tail: string) => `AI: ключ не принят (401)${tail}`,
  aiForbidden: (tail: string) => `AI: доступ запрещён (403)${tail}`,
  aiBadRequest: (tail: string) => `AI: запрос отклонён (400)${tail}`,
  aiNoFunds: (tail: string) => `AI: недостаточно средств на счёте (402)${tail}`,
  aiRateLimited: (tail: string) => `AI: слишком много запросов (429)${tail}`,
  aiServerError: (status: number, tail: string) => `AI: ошибка сервера (${status})${tail}`,
  aiNoReply: (sec: number) => `AI: нет ответа за ${sec} с`,
  aiNetwork: (msg: string) => `AI: сеть недоступна (${msg})`,
  aiReplyBroken: (msg: string) => `AI: ответ оборвался (${msg})`,
  aiNotJson: 'AI: ответ API не JSON',
  aiAborted: 'AI: запрос отменён',
  aiSilent: 'AI: не отвечает',
  aiTooLong: (sec: number) => `AI: ответ дольше ${sec} с`,
  aiNotStream: 'AI: ответ не потоковый',
  aiNoBody: 'AI: ответ без тела',
  aiStreamError: (detail: string) => `AI: ошибка потока${detail}`,
  aiStreamCut: 'AI: ответ оборван',
  aiCutOff: 'ответ обрезан (finish_reason: length)',
  aiSchema: (attempts: number, problem: string) => `ответ AI не по схеме (${attempts} запроса): ${problem}`,
  jobFailed: (msg: string) => `сбой обработки: ${msg}`,
  embedFailed: (msg: string) => `эмбеддинги: ${msg}`,
  backupSkipped: (free: number, needed: number) => `Снимок пропущен: мало места на диске (свободно ${free}, нужно ${needed})`,
  backupFailed: (msg: string) => `Снимок не сделан: ${msg}`,
  embedNotConfigured: 'эмбеддинги не настроены',
  embedStopped: 'сервис эмбеддингов остановлен',
  embedArch: (arch: string) => `Node под ${arch}: эмбеддингам нужен Node для arm64`,
  embedMissing: (dir: string, files: string) => `нет файлов модели в ${dir}: ${files}`,
  embedLoadFailed: (msg: string) => `модель не загрузилась: ${msg}`,
  askLabels: { title: 'Заголовок', site: 'Сайт', type: 'Тип', summary: 'Пересказ', fragment: 'Фрагмент', fragment2: 'Фрагмент 2' },
};

export type Messages = typeof ru;

export const en: Messages = {
  webNotBuilt: 'The interface is not built: run pnpm build:web',
  untitled: 'Untitled',
  noteFallback: 'Note',
  typeLabels: { article: 'article', discussion: 'discussion', service: 'service', tool: 'tool', note: 'note', other: 'other' },
  askNotFound: 'Not found in your library.',
  askPrivate: 'Private items are not sent to AI',
  askFailed: 'Could not get an answer',
  askNoAnswer: 'No answer received',
  askNoAnswerLimit: 'No answer received: the model hit its length limit',
  aiNotConfigured: 'AI is not configured',
  aiPrivateCancelled: (n: number) => `AI request cancelled: private or deleted items (${n})`,
  aiKeyRejected: (tail: string) => `AI: key rejected (401)${tail}`,
  aiForbidden: (tail: string) => `AI: access denied (403)${tail}`,
  aiBadRequest: (tail: string) => `AI: request rejected (400)${tail}`,
  aiNoFunds: (tail: string) => `AI: insufficient funds (402)${tail}`,
  aiRateLimited: (tail: string) => `AI: too many requests (429)${tail}`,
  aiServerError: (status: number, tail: string) => `AI: server error (${status})${tail}`,
  aiNoReply: (sec: number) => `AI: no response in ${sec} s`,
  aiNetwork: (msg: string) => `AI: network unavailable (${msg})`,
  aiReplyBroken: (msg: string) => `AI: response was cut off (${msg})`,
  aiNotJson: 'AI: API response is not JSON',
  aiAborted: 'AI: request cancelled',
  aiSilent: 'AI: not responding',
  aiTooLong: (sec: number) => `AI: response took longer than ${sec} s`,
  aiNotStream: 'AI: response is not a stream',
  aiNoBody: 'AI: response has no body',
  aiStreamError: (detail: string) => `AI: stream error${detail}`,
  aiStreamCut: 'AI: response was cut off',
  aiCutOff: 'response truncated (finish_reason: length)',
  aiSchema: (attempts: number, problem: string) => `AI response does not match the schema (${attempts} attempts): ${problem}`,
  jobFailed: (msg: string) => `processing failed: ${msg}`,
  embedFailed: (msg: string) => `embeddings: ${msg}`,
  backupSkipped: (free: number, needed: number) => `Snapshot skipped: not enough disk space (${free} free, ${needed} needed)`,
  backupFailed: (msg: string) => `Snapshot failed: ${msg}`,
  embedNotConfigured: 'embeddings are not configured',
  embedStopped: 'embeddings service stopped',
  embedArch: (arch: string) => `Node is ${arch}: embeddings need Node for arm64`,
  embedMissing: (dir: string, files: string) => `model files missing in ${dir}: ${files}`,
  embedLoadFailed: (msg: string) => `model failed to load: ${msg}`,
  askLabels: { title: 'Title', site: 'Site', type: 'Type', summary: 'Summary', fragment: 'Fragment', fragment2: 'Fragment 2' },
};

const dictionaries: Record<Lang, Messages> = { ru, en };

/** Словарь по языку; без аргумента — по сохранённому в базе (в момент вызова). */
export function t(lang: Lang = getLanguage()): Messages {
  return dictionaries[lang];
}

/** Причина недоступности эмбеддингов: в службе и логе она английская, интерфейсу — на его языке. */
export function embedReasonText(reason: string | null, lang: Lang = getLanguage()): string | null {
  if (reason === null || lang === 'en') return reason;
  const arch = /^Node is (\S+): embeddings need Node for arm64$/.exec(reason);
  if (arch) return ru.embedArch(arch[1]!);
  const missing = /^model files missing in (.*): ([^:]*)$/.exec(reason);
  if (missing) return ru.embedMissing(missing[1]!, missing[2]!);
  const load = /^model failed to load: ([\s\S]*)$/.exec(reason);
  if (load) return ru.embedLoadFailed(load[1]!);
  if (reason === en.embedStopped) return ru.embedStopped;
  if (reason === en.embedNotConfigured) return ru.embedNotConfigured;
  return reason;
}
