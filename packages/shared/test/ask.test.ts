import { describe, expect, it } from 'vitest';
import {
  ASK_MAX_QUESTION,
  createCitationFilter,
  createNotFoundGate,
  isNotFoundAnswer,
  validateAskRequest,
} from '../src/ask';

describe('вопрос «Спросить AI»', () => {
  it('пустой, из пробелов, 500 и 501 символ', () => {
    expect(validateAskRequest({ question: '' }).ok).toBe(false);
    expect(validateAskRequest({ question: '   \n\t ' }).ok).toBe(false);
    expect(validateAskRequest({ question: 42 }).ok).toBe(false);
    expect(validateAskRequest(null).ok).toBe(false);
    expect(validateAskRequest({ question: 'я'.repeat(ASK_MAX_QUESTION) })).toEqual({ ok: true, value: { question: 'я'.repeat(500) } });
    expect(validateAskRequest({ question: 'я'.repeat(ASK_MAX_QUESTION + 1) }).ok).toBe(false);
  });

  it('обрезает пробелы по краям', () => {
    expect(validateAskRequest({ question: '  что нового?  ' })).toEqual({ ok: true, value: { question: 'что нового?' } });
  });
});

describe('сверка ссылок', () => {
  const run = (chunks: string[], valid: number[]) => {
    const f = createCitationFilter(valid);
    return { text: chunks.map((c) => f.push(c)).join('') + f.flush(), cited: f.cited() };
  };

  it('верные ссылки остаются, несуществующие удаляются', () => {
    expect(run(['Ответ [1] и [9].'], [1, 2])).toEqual({ text: 'Ответ [1] и.', cited: [1] });
  });

  it('[1, 3] → [1][3]; пробелы и повторные номера', () => {
    expect(run(['См. [1, 3] и [ 2 ,4 ].'], [1, 2, 3]).text).toBe('См. [1][3] и [2].');
  });

  it('пустые скобки после удаления номера исчезают, пробел перед ссылкой тоже', () => {
    expect(run(['текст [9] хвост'], [1]).text).toBe('текст хвост');
    expect(run(['[7, 8]'], [1]).text).toBe('');
    expect(run(['деталь [9].'], [1]).text).toBe('деталь.');
  });

  it('вложенные скобки: несуществующий номер не выживает', () => {
    expect(run(['[см. [9]]'], [1]).text).toBe('[см.]');
    expect(run(['[[9]]'], [1]).text).toBe('');
    expect(run(['см. [[1]]'], [1, 2]).text).toBe('см. [[1]]');
    expect(run(['[см. [2]]'], [1]).text).toBe('[см.]');
  });

  it('ссылка разрезана между кусками — не уходит наполовину', () => {
    const f = createCitationFilter([1, 3]);
    expect(f.push('Начало [1')).toBe('Начало');
    expect(f.push(', 3')).toBe('');
    expect(f.push('] конец')).toBe(' [1][3] конец');
    expect(f.flush()).toBe('');
    expect(f.cited()).toEqual([1, 3]);
  });

  it('незакрытая ссылка в конце потока отдаётся как есть', () => {
    const f = createCitationFilter([1]);
    expect(f.push('хвост [1')).toBe('хвост');
    expect(f.flush()).toBe(' [1');
  });

  it('пробел и удалённая ссылка в разных кусках — пробел тоже убирается', () => {
    const f = createCitationFilter([1]);
    expect(f.push('деталь ')).toBe('деталь');
    expect(f.push('[9]')).toBe('');
    expect(f.push('.')).toBe('.');
    expect(f.flush()).toBe('');
    expect(f.cited()).toEqual([]);
  });

  it('пробел перед верной ссылкой сохраняется', () => {
    const f = createCitationFilter([1]);
    expect(f.push('деталь ')).toBe('деталь');
    expect(f.push('[1].')).toBe(' [1].');
    expect(f.flush()).toBe('');
  });

  it('обычные скобки не трогаются', () => {
    expect(run(['[примечание] и [x]'], [1]).text).toBe('[примечание] и [x]');
  });

  it('cited — только оставшиеся номера, по возрастанию', () => {
    expect(run(['[3][1][9][2]'], [1, 2, 3]).cited).toEqual([1, 2, 3]);
  });
});

describe('НЕ НАЙДЕНО', () => {
  it('регистр, знаки и пробелы не важны', () => {
    expect(isNotFoundAnswer('НЕ НАЙДЕНО')).toBe(true);
    expect(isNotFoundAnswer('не найдено.')).toBe(true);
    expect(isNotFoundAnswer('  Не\nНайдено . ')).toBe(true);
    expect(isNotFoundAnswer('**НЕ НАЙДЕНО**')).toBe(true);
    expect(isNotFoundAnswer('« Не найдено! »')).toBe(true);
  });

  it('обычный ответ, который начинается похоже, не считается «не найдено»', () => {
    expect(isNotFoundAnswer('НЕ НАЙДЕНО в записях')).toBe(false);
    expect(isNotFoundAnswer('Не найдено подходящего, но вот [1].')).toBe(false);
    expect(isNotFoundAnswer('')).toBe(false);
  });

  it('начало придерживается, пока не ясно', () => {
    const g = createNotFoundGate();
    expect(g.push('НЕ ')).toEqual({ text: '', notFound: false });
    expect(g.push('НАЙДЕНО')).toEqual({ text: '', notFound: true });
    expect(g.flush()).toEqual({ text: '', notFound: true });
  });

  it('**НЕ НАЙДЕНО** → notFound, слово не попало в delta', () => {
    const g = createNotFoundGate();
    expect(g.push('**НЕ ')).toEqual({ text: '', notFound: false });
    expect(g.push('НАЙДЕНО**')).toEqual({ text: '', notFound: true });
    expect(g.flush()).toEqual({ text: '', notFound: true });
  });

  it('начало перестало быть этим словом — уходит целиком', () => {
    const g = createNotFoundGate();
    expect(g.push('НЕ НАЙ')).toEqual({ text: '', notFound: false });
    expect(g.push('ДЕНО, но ')).toEqual({ text: 'НЕ НАЙДЕНО, но ', notFound: false });
    expect(g.push('вот [1].')).toEqual({ text: 'вот [1].', notFound: false });
  });

  it('после расхождения гейт открыт до конца: позднее «не найдено» уже часть ответа', () => {
    const g = createNotFoundGate();
    const chunks = ['В r/godot подземелье сделано на Godot [1]. Стоимость Unity Pro не указана —', ' Не', ' найден', 'о', '.'];
    const out: string[] = [];
    for (const chunk of chunks) {
      const held = g.push(chunk);
      expect(held.notFound).toBe(false);
      out.push(held.text);
    }
    expect(g.flush()).toEqual({ text: '', notFound: false });
    expect(out.join('')).toBe('В r/godot подземелье сделано на Godot [1]. Стоимость Unity Pro не указана — Не найдено.');
  });

  it('обычный ответ показывается сразу', () => {
    const g = createNotFoundGate();
    expect(g.push('Ответ [1].')).toEqual({ text: 'Ответ [1].', notFound: false });
  });
});
