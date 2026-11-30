import { beforeEach, describe, expect, it } from 'vitest';
import type { AskEvent, AskSource } from '@workdesk/shared';
import {
  askAiNotConfigured,
  askConnectionLost,
  askFtsNotice,
  askNotFound,
  askSearching,
  askThinking,
  askTruncated,
  INITIAL_ASK_STATE,
  answerCopyText,
  answerParts,
  inlineCode,
  applyEventFor,
  askPanelView,
  cachedAnswerFor,
  askSourcesView,
  askErrorText,
  askStateLabel,
  beginAnswer,
  citationOrder,
  clearAnswer,
  createNdjsonParser,
  readAskStream,
  rememberAnswer,
  savedAnswer,
  type AskState,
} from '../src/ask';

const sources: AskSource[] = [
  { n: 1, recordId: 'rec-one', title: 'Первая запись', host: 'example.com', kind: 'bookmark', type: 'статья' },
  { n: 2, recordId: 'rec-two', title: 'Вторая запись', host: null, kind: 'note', type: 'заметка' },
];

describe('чтение NDJSON', () => {
  it('строки разрываются между кусками сети', () => {
    const got: AskEvent[] = [];
    const parser = createNdjsonParser((e) => got.push(e));
    parser.push('{"type":"sources","mode":"hybrid","sou');
    parser.push('rces":[{"n":1,"recordId":"rec-one","title":"Т","host":null,"kind":"bookmark","type":"статья"}]}\n{"type":"delta","te');
    parser.push('xt":"Привет [1]"}\n{"type":"done","answer":"Привет [1]","cited":[1],"notFound":false,');
    parser.push('"truncated":false}\n');
    parser.flush();
    expect(got.map((e) => e.type)).toEqual(['sources', 'delta', 'done']);
    expect(got[1]).toEqual({ type: 'delta', text: 'Привет [1]' });
    expect(got[2]).toMatchObject({ type: 'done', answer: 'Привет [1]', cited: [1] });
  });

  it('обрывок без перевода строки разбирается при flush; мусор игнорируется', () => {
    const got: AskEvent[] = [];
    const parser = createNdjsonParser((e) => got.push(e));
    parser.push('не json\n{"type":"delta","text":"хвост"}');
    parser.flush();
    expect(got).toEqual([{ type: 'delta', text: 'хвост' }]);
  });
});

describe('ссылки в ответе', () => {
  it('ответ с [n] → ссылки на записи, несуществующих номеров нет', () => {
    const parts = answerParts('Ответ [1], ещё [2] и выдумка [9].', sources);
    const links = parts.filter((p) => p.type === 'source');
    expect(links).toEqual([
      { type: 'source', n: 1, recordId: 'rec-one', title: 'Первая запись' },
      { type: 'source', n: 2, recordId: 'rec-two', title: 'Вторая запись' },
    ]);
    expect(parts.map((p) => (p.type === 'text' ? p.text : `[${p.n}]`)).join('')).toBe('Ответ [1], ещё [2] и выдумка .');
  });

  it('группа [1, 3] превращается в отдельные ссылки', () => {
    const parts = answerParts('[1, 2]', sources);
    expect(parts.filter((p) => p.type === 'source').map((p) => (p.type === 'source' ? p.n : 0))).toEqual([1, 2]);
  });
});

describe('обрыв потока', () => {
  const streamOf = (lines: string[]): ReadableStream<Uint8Array> => {
    const encoder = new TextEncoder();
    return new ReadableStream({
      start(controller) {
        for (const line of lines) controller.enqueue(encoder.encode(line));
        controller.close();
      },
    });
  };

  it('NDJSON закрылся без done — «Соединение оборвалось»', async () => {
    const got: AskEvent[] = [];
    const end = await readAskStream(streamOf(['{"type":"delta","text":"начало"}\n']), (e) => got.push(e));
    expect(end).toBe('lost');
    expect(askConnectionLost()).toBe('Соединение оборвалось');
    expect(got).toEqual([{ type: 'delta', text: 'начало' }]);
  });

  it('done и error — терминальные события, обрывом не считаются', async () => {
    const done: AskEvent[] = [];
    expect(await readAskStream(streamOf(['{"type":"done","answer":"x","cited":[],"notFound":true,"truncated":false}\n']), (e) => done.push(e))).toBe('done');
    const error: AskEvent[] = [];
    expect(await readAskStream(streamOf(['{"type":"error","message":"нет ключа"}\n']), (e) => error.push(e))).toBe('error');
  });
});

describe('подписи состояний', () => {
  it('«Ищу в базе…», «Думает…», «В базе не найдено.», «Ответ оборван»', () => {
    expect(askStateLabel('searching')).toBe(askSearching());
    expect(askStateLabel('thinking')).toBe(askThinking());
    expect(askStateLabel('answering')).toBeNull();
    expect(askNotFound()).toBe('В базе не найдено.');
    expect(askTruncated()).toBe('Ответ оборван');
    expect(askFtsNotice()).toBe('Смысловой поиск недоступен — искал только по словам');
  });

  it('409 — инструкция про ключ, 429 — занято', () => {
    expect(askErrorText(409, null)).toBe(askAiNotConfigured());
    expect(askErrorText(409, null)).toBe('AI для ответов не настроен: добавьте ключ в Настройках');
    expect(askErrorText(429, null)).toMatch(/Слишком много вопросов/);
    expect(askErrorText(500, { error: 'internal' })).toContain('HTTP 500');
  });
});

describe('видимость источников', () => {
  it('во время ответа источников нет, есть «Смотрю N записей»; после — наоборот', () => {
    expect(askSourcesView('searching', sources)).toEqual({ looking: 'Смотрю 2 записи', showSources: false });
    expect(askSourcesView('thinking', sources)).toEqual({ looking: 'Смотрю 2 записи', showSources: false });
    expect(askSourcesView('answering', sources)).toEqual({ looking: 'Смотрю 2 записи', showSources: false });
    expect(askSourcesView('done', sources)).toEqual({ looking: null, showSources: true });
    expect(askSourcesView('stopped', sources)).toEqual({ looking: null, showSources: true });
    expect(askSourcesView('error', sources)).toEqual({ looking: null, showSources: true });
    expect(askSourcesView('searching', [])).toEqual({ looking: null, showSources: false });
    expect(askSourcesView('idle', [])).toEqual({ looking: null, showSources: false });
  });
});

describe('показываемые номера источников', () => {
  const three: AskSource[] = [
    ...sources,
    { n: 3, recordId: 'rec-three', title: 'Третья запись', host: 'example.org', kind: 'bookmark', type: 'статья' },
  ];

  it('порядок первого появления, повтор и неизвестный номер', () => {
    const order = citationOrder('Сначала [3], потом [1], снова [3] и мимо [9].', three);
    expect([...order.entries()]).toEqual([
      [3, 1],
      [1, 2],
      [2, 3],
    ]);
  });

  it('источники без цитат получают номера после процитированных', () => {
    expect([...citationOrder('Ответ [2].', three).entries()]).toEqual([
      [2, 1],
      [1, 2],
      [3, 3],
    ]);
  });

  it('недописанный ответ: порядок уже появившихся номеров не меняется', () => {
    expect([...citationOrder('Начало [3], продолжение [1', three).entries()]).toEqual([
      [3, 1],
      [1, 2],
      [2, 3],
    ]);
  });

  it('текст для буфера — с показываемыми номерами и источниками по ним', () => {
    const state = {
      ...INITIAL_ASK_STATE,
      answer: 'Ответ [3] и [1].',
      cited: [3, 1],
      sources: three,
    };
    expect(answerCopyText(state, 'http://127.0.0.1:4801')).toBe(
      'Ответ [1] и [2].\n\n[1] Третья запись — http://127.0.0.1:4801/r/rec-three\n[2] Первая запись — http://127.0.0.1:4801/r/rec-one',
    );
  });
});

describe('видимость панели ответа', () => {
  const done: AskState = { ...INITIAL_ASK_STATE, phase: 'done', question: 'что нового', answer: 'Ответ' };

  it('пустое поле — панели нет', () => {
    expect(askPanelView(done, '')).toEqual({ visible: false, stale: false });
    expect(askPanelView(done, '   ')).toEqual({ visible: false, stale: false });
    expect(askPanelView({ ...INITIAL_ASK_STATE }, 'что нового')).toEqual({ visible: false, stale: false });
  });

  it('тот же вопрос — ответ виден и не устарел', () => {
    expect(askPanelView(done, 'что нового')).toEqual({ visible: true, stale: false });
    expect(askPanelView(done, '  что нового  ')).toEqual({ visible: true, stale: false });
  });

  it('другой вопрос и поток — ответ виден, но помечен устаревшим', () => {
    expect(askPanelView(done, 'другой вопрос')).toEqual({ visible: true, stale: true });
    expect(askPanelView({ ...done, phase: 'answering' }, 'другой вопрос')).toEqual({ visible: true, stale: true });
  });

  it('ошибка при другом вопросе тоже остаётся видимой', () => {
    expect(askPanelView({ ...done, phase: 'error', error: 'нет связи' }, 'другой вопрос')).toEqual({ visible: true, stale: true });
  });
});

describe('последний ответ', () => {
  beforeEach(() => clearAnswer());

  const done: AskState = { ...INITIAL_ASK_STATE, phase: 'done', question: 'что нового', filter: 'all', answer: 'Ответ [1].', cited: [1] };

  it('хранится последний ответ: для своего вопроса обычный, для другого — устаревший', () => {
    rememberAnswer(done);
    expect(savedAnswer()).toEqual(done);
    expect(cachedAnswerFor(savedAnswer(), 'что нового')).toEqual({ answer: done, stale: false });
    expect(cachedAnswerFor(savedAnswer(), '  что нового  ')).toEqual({ answer: done, stale: false });
    expect(cachedAnswerFor(savedAnswer(), 'другой вопрос')).toEqual({ answer: done, stale: true });
    // Кэш не стирается от чужого вопроса в поле.
    expect(savedAnswer()).toEqual(done);
  });

  it('новый законченный ответ заменяет прежний; пустое поле ответа не показывает', () => {
    rememberAnswer(done);
    const second: AskState = { ...done, question: 'другой вопрос', answer: 'Второй ответ.' };
    rememberAnswer(second);
    expect(savedAnswer()?.question).toBe('другой вопрос');
    expect(cachedAnswerFor(savedAnswer(), 'что нового')).toEqual({ answer: second, stale: true });
    expect(cachedAnswerFor(savedAnswer(), '')).toBeNull();
    expect(cachedAnswerFor(savedAnswer(), '   ')).toBeNull();
    expect(cachedAnswerFor(null, 'что нового')).toBeNull();
  });

  it('новый вопрос сразу стирает прежний кэш', () => {
    rememberAnswer(done);
    const started = beginAnswer('  новый вопрос  ', 'tool');
    expect(started).toMatchObject({ phase: 'searching', question: 'новый вопрос', filter: 'tool', answer: '' });
    expect(savedAnswer()).toBeNull();
  });

  it('позднее событие старого потока не попадает в состояние', () => {
    const state: AskState = { ...INITIAL_ASK_STATE, phase: 'answering', question: 'старый', filter: 'all', answer: 'старое' };
    const late: AskEvent = { type: 'delta', text: 'позднее' };
    expect(applyEventFor(state, late, 1, 2)).toBe(state);
    expect(applyEventFor(state, late, 2, 2).answer).toBe('староепозднее');
  });

  it('ответ во время потока не сохраняется как законченный', () => {
    rememberAnswer({ ...done, phase: 'answering' });
    expect(savedAnswer()).toBeNull();
    rememberAnswer({ ...done, phase: 'error', error: 'нет связи' });
    expect(savedAnswer()?.phase).toBe('error');
  });

  it('«Закрыть» стирает ответ', () => {
    rememberAnswer(done);
    clearAnswer();
    expect(savedAnswer()).toBeNull();
  });
});

describe('текст для буфера', () => {
  it('ответ и процитированные источники с адресами', () => {
    const state = {
      ...INITIAL_ASK_STATE,
      answer: 'Ответ [1].',
      cited: [1],
      sources: [
        { n: 1, recordId: 'rec-one', title: 'Первая', host: 'example.com', kind: 'bookmark' as const, type: 'статья' },
        { n: 2, recordId: 'rec-two', title: 'Вторая', host: null, kind: 'note' as const, type: 'заметка' },
      ],
    };
    expect(answerCopyText(state, 'http://127.0.0.1:4801')).toBe('Ответ [1].\n\n[1] Первая — http://127.0.0.1:4801/r/rec-one');
  });
});

describe('inlineCode', () => {
  it('снимает обратные кавычки и помечает код', () => {
    expect(inlineCode('Создайте `AbortController` и вызовите `abort()`.')).toEqual([
      { code: false, text: 'Создайте ' },
      { code: true, text: 'AbortController' },
      { code: false, text: ' и вызовите ' },
      { code: true, text: 'abort()' },
      { code: false, text: '.' },
    ]);
  });

  it('непарную кавычку оставляет текстом', () => {
    expect(inlineCode('кавычка ` одна')).toEqual([{ code: false, text: 'кавычка ` одна' }]);
  });
});
