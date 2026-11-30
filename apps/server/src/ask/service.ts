import { createCitationFilter, createNotFoundGate, type AskEvent } from '@workdesk/shared';
import { PrivateRecordError, type AiGateway } from '../ai/gateway';
import { STREAM_TOTAL_MS } from '../ai/types';
import type { EmbedService } from '../embed/service';
import type { RecordsRepo } from '../records/repo';
import { buildAskContext, publicSources, type AskContext, type AskContextSource } from './context';
import { ASK_MAX_TOKENS, buildAskMessages } from './prompt';
import { t } from '../i18n';
import { getLanguage } from '../settings/language';

/**
 * «Спросить AI»: поиск источников, поток событий, сверка ссылок, «В базе не найдено», отмена
 * и не больше двух вопросов одновременно. Вопрос и ответ никуда не журналируются.
 */

export const ASK_MAX_CONCURRENT = 2;

export type AskServiceDeps = {
  repo: RecordsRepo;
  embed: EmbedService | null;
  aiConfigured?: boolean;
  /** Шлюз с адресом, ключом и моделью из `ai.answers`. */
  gateway: AiGateway;
  maxConcurrent?: number;
};

function errorMessage(err: unknown): string {
  if (err instanceof PrivateRecordError) return t().askPrivate;
  return err instanceof Error && err.message.trim() !== '' ? err.message : t().askFailed;
}

export class AskService {
  private active = 0;
  private readonly maxConcurrent: number;

  constructor(private readonly deps: AskServiceDeps) {
    this.maxConcurrent = deps.maxConcurrent ?? ASK_MAX_CONCURRENT;
  }

  /** Ключ `ai.answers` задан. */
  configured(): boolean {
    return this.deps.gateway.configured();
  }

  /** Занять место; false — уже идут `maxConcurrent` вопросов. */
  tryAcquire(): boolean {
    if (this.active >= this.maxConcurrent) return false;
    this.active += 1;
    return true;
  }

  release(): void {
    this.active = Math.max(0, this.active - 1);
  }

  /** Поток событий одного вопроса. Ошибки после начала потока — событием `error`. */
  async *run(question: string, signal?: AbortSignal): AsyncGenerator<AskEvent> {
    let context: AskContext;
    const lang = getLanguage();
    try {
      context = await buildAskContext({ repo: this.deps.repo, embed: this.deps.embed, aiConfigured: this.deps.aiConfigured, lang }, question);
    } catch (err) {
      yield { type: 'error', message: errorMessage(err) };
      return;
    }
    if (signal?.aborted) return;
    yield { type: 'sources', mode: context.mode, sources: publicSources(context) };
    if (context.sources.length === 0) {
      yield { type: 'done', answer: t(lang).askNotFound, cited: [], notFound: true, truncated: false };
      return;
    }

    const citations = createCitationFilter(context.sources.map((s) => s.n));
    const gate = createNotFoundGate();
    let answer = '';
    let thinking = false;
    let answering = false;
    let sawText = false;
    let modelNotFound = false;
    let finishReason: string | null = null;

    try {
      const stream = this.deps.gateway.chatStream({
        recordIds: context.sources.map((s: AskContextSource) => s.recordId),
        messages: buildAskMessages(question, context.sources, lang),
        maxTokens: ASK_MAX_TOKENS,
        json: false,
        timeoutMs: STREAM_TOTAL_MS,
        signal,
        // Каждая запись, чьи фрагменты вошли в вопрос, отмечается перед отправкой провайдеру.
        beforeSend: () => this.deps.repo.markAiSent(context.sources.map((s: AskContextSource) => s.recordId), new Date().toISOString()),
      });
      for await (const event of stream) {
        if (signal?.aborted) return;
        if (event.type === 'thinking') {
          if (!thinking) {
            thinking = true;
            yield { type: 'status', stage: 'thinking' };
          }
          continue;
        }
        if (event.type === 'text') {
          if (event.text.trim() !== '') sawText = true;
          if (!answering) {
            answering = true;
            yield { type: 'status', stage: 'answering' };
          }
          const held = gate.push(event.text);
          if (held.notFound) modelNotFound = true;
          if (held.text !== '') {
            modelNotFound = false;
            const cleaned = citations.push(held.text);
            if (cleaned !== '') {
              answer += cleaned;
              yield { type: 'delta', text: cleaned };
            }
          }
          continue;
        }
        finishReason = event.finishReason;
      }
    } catch (err) {
      if (signal?.aborted) return;
      yield { type: 'error', message: errorMessage(err) };
      return;
    }

    // Хвост: придержанное начало «НЕ НАЙДЕНО» и незакрытая ссылка.
    const tail = gate.flush();
    if (tail.notFound) modelNotFound = true;
    const tailText = citations.push(tail.text) + citations.flush();
    if (tailText !== '') {
      if (!answering) yield { type: 'status', stage: 'answering' };
      answer += tailText;
      yield { type: 'delta', text: tailText };
    }

    // Пустой поток — не «не найдено»: модель могла истратить лимит на рассуждение.
    if (!sawText && !modelNotFound) {
      yield { type: 'error', message: finishReason === 'length' ? t().askNoAnswerLimit : t().askNoAnswer };
      return;
    }

    const cited = citations.cited();
    const notFound = modelNotFound || cited.length === 0;
    yield {
      type: 'done',
      answer: notFound ? t(lang).askNotFound : answer,
      cited,
      notFound,
      truncated: finishReason === 'length',
    };
  }
}
