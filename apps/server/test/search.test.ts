import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RecordsRepo, ftsColumns } from '../src/records/repo';
import { SOFT_MIN_HITS, ftsHits } from '../src/search/fts';
import { parseQuery } from '../src/search/query';
import { search } from '../src/search/routes';
import { buildSnippet, matcher, snippetAround } from '../src/search/snippet';
import { stemText, stemWord } from '../src/search/stem';
import { makeApp, payload, postCapture, ui, type TestApp } from './helpers';

let t: TestApp;
let repo: RecordsRepo;
beforeEach(() => {
  t = makeApp();
  repo = new RecordsRepo(t.db);
});
afterEach(() => t.close());

async function save(url: string, card: Partial<ReturnType<typeof payload>['card']>, text: string): Promise<string> {
  const res = await postCapture(t.app, payload({ url, card: { ...payload().card, title: null, description: null, ...card }, text, thumb: null }));
  return ((await res.json()) as { recordId: string }).recordId;
}

const ids = (q: string): string[] => search(repo, q, 20).map((i) => i.id);

describe('стемминг', () => {
  it('ё → е, нижний регистр, основы', () => {
    expect(stemWord('Ёлка')).toBe(stemWord('елка'));
    expect(stemWord('кешированию')).toBe(stemWord('кеширование'));
    expect(stemWord('Caching')).toBe(stemWord('cached'));
    expect(stemText('C++ и Node.js 22')).toBe('c и node js 22');
  });
});

describe('запрос → MATCH', () => {
  it('каждый токен в кавычках через AND, последний префиксом', () => {
    expect(parseQuery('кеширование ответов')).toMatchObject({ match: '"кеширован" AND "ответ"*', prefixLast: true, prefixStem: stemWord('ответов') });
    expect(parseQuery('кеширование ответов ')).toMatchObject({ match: '"кеширован" AND "ответ"', prefixLast: false, prefixStem: null });
  });

  it('не больше 12 токенов', () => {
    expect(parseQuery(Array.from({ length: 20 }, (_, i) => `w${i}`).join(' ')).stems).toHaveLength(12);
  });

  it('пустой и только знаки → нечего искать', () => {
    for (const q of ['', '   ', '"', '***', '-:()']) expect(parseQuery(q).match).toBeNull();
  });

  it('content без служебных слов, match — по-прежнему AND всех основ', () => {
    const q = parseQuery('как набрать вишлисты');
    expect(q.content).toEqual([stemWord('набрать'), stemWord('вишлисты')]);
    expect(q.match).toBe(`"${stemWord('как')}" AND "${stemWord('набрать')}" AND "${stemWord('вишлисты')}"*`);
    expect(q.softMatch).toBe(`"${stemWord('набрать')}" OR "${stemWord('вишлисты')}"*`);
  });

  it('повторы основ схлопнуты; служебные основы в content не попадают', () => {
    expect(parseQuery('вишлист вишлист вишлистов').content).toEqual([stemWord('вишлист')]);
    expect(parseQuery('как что где').content).toEqual([]);
  });

  it('softMatch = null, если содержательных нет или одна основа без служебных', () => {
    expect(parseQuery('как что').softMatch).toBeNull();
    expect(parseQuery('вишлист').softMatch).toBeNull();
    expect(parseQuery('вишлист ').softMatch).toBeNull();
  });

  it('префикс — только если последнее слово содержательное', () => {
    expect(parseQuery('как вишлист').softMatch).toBe(`"${stemWord('вишлист')}"*`);
    expect(parseQuery('вишлист как').softMatch).toBe(`"${stemWord('вишлист')}"`);
    expect(parseQuery('вишлист как ').softMatch).toBe(`"${stemWord('вишлист')}"`);
  });

  it('префикс — ровно у последней основы, повторы её не меняют', () => {
    const q = parseQuery('alpha beta alpha');
    expect(q.content).toEqual([stemWord('alpha'), stemWord('beta')]);
    expect(q.prefixStem).toBe(stemWord('alpha'));
    expect(q.softMatch).toBe(`"${stemWord('alpha')}"* OR "${stemWord('beta')}"`);
    expect(matcher(q.content, q.prefixStem)('alpha')).toBe(true);
    expect(matcher(q.content, q.prefixStem)('betamax')).toBe(false);
  });

  it('синтаксис FTS5 из ввода не проходит ни в match, ни в softMatch', () => {
    for (const input of ['"', '"незакрытая', ':', 'title:abc', '*', 'a*', '-', '-a', 'NEAR(', 'NEAR(a b', 'OR', 'AND', 'a AND', 'OR NOT', '^a', '(', ')', '{}']) {
      const q = parseQuery(input);
      for (const expression of [q.match, q.softMatch]) {
        if (expression === null) continue;
        expect(expression, input).toMatch(/^(?:"[^"]+"\*?(?: AND | OR |$))+$/);
        expect(expression, input).not.toMatch(/NEAR|\^|[{}:()\\]/);
      }
    }
  });
});

describe('поиск', () => {
  it('«кеширование» находится по «кешированию», «кеш» и «кеширов» (префикс)', async () => {
    const id = await save('https://a.example/1', {}, 'Статья о том, как кеширование ответов сервера ускоряет сайт. '.repeat(5));
    await save('https://a.example/2', {}, 'Совсем другая страница про садоводство и рассаду томатов. '.repeat(5));
    expect(ids('кешированию')).toEqual([id]);
    expect(ids('кеш')).toEqual([id]);
    expect(ids('кеширов')).toEqual([id]);
    // Без префикса «кеш » — только точная основа: «кеширование» не находится.
    expect(ids('кеш ')).toEqual([]);
  });

  it('при наборе частичное слово засчитывается как совпавшая основа', async () => {
    const terminal = await save('https://pref.example/terminal', {}, 'alpha terminal in the middle. '.repeat(5));
    const onlyAlpha = await save('https://pref.example/alpha', {}, 'alpha and nothing else. '.repeat(5));
    expect(ftsHits(repo, 'alpha missing term', 20).map((hit) => hit.seq)).toEqual([repo.get(terminal)!.seq, repo.get(onlyAlpha)!.seq]);
  });

  it('префикс не подсвечивает чужое слово: «port for» не находит «portal»', async () => {
    const port = await save('https://pref.example/port', {}, 'port and for here. '.repeat(5));
    await save('https://pref.example/portal', {}, 'portal and for there. '.repeat(5));
    const hits = ftsHits(repo, 'port for', 20);
    expect(hits.map((hit) => hit.seq)).toEqual([repo.get(port)!.seq]);
    expect(hits[0]!.item.snippet?.text).toContain('port');
    expect(hits[0]!.item.snippet?.text).not.toContain('portal');
    const parsed = parseQuery('port for');
    expect(matcher(parsed.content, parsed.prefixStem)('portal')).toBe(false);
  });

  it('английское слово в другой форме', async () => {
    const id = await save('https://b.example/1', {}, 'This guide explains how habits form and why people keep them. '.repeat(5));
    expect(ids('habit')).toEqual([id]);
    expect(ids('forming habit ')).toEqual([id]);
  });

  it('ё / е', async () => {
    const id = await save('https://c.example/1', {}, 'Зелёная ёлка стоит во дворе всю зиму, и её видно из окна. '.repeat(5));
    expect(ids('зеленая елка')).toEqual([id]);
    expect(ids('ЗЕЛЁНАЯ')).toEqual([id]);
  });

  it.each(['C++', '"', '"незакрытая', ':', 'title:abc', 'AND', 'a AND', 'OR NOT', 'NEAR(', 'NEAR(a b', '*', 'a*', '-', '-a', '^a', '(', ')', '{}', '', '   '])(
    'ввод %j не бросает исключение',
    async (q) => {
      await save('https://d.example/1', {}, 'C++ and Rust and near operators: title and more words for the index. '.repeat(5));
      expect(() => search(repo, q, 20)).not.toThrow();
      const res = await ui(t.app, `/api/search?q=${encodeURIComponent(q)}`);
      expect(res.status).toBe(200);
    },
  );

  it('совпадение в заголовке выше, чем в тексте', async () => {
    const inText = await save('https://e.example/text', { title: 'Обычная заметка' }, `${'Длинный текст про разное. '.repeat(10)} Здесь упоминается тайлсет один раз.`);
    const inTitle = await save('https://e.example/title', { title: 'Бесплатный тайлсет подземелья' }, 'Описание набора картинок для игры, много слов про пиксели и уровни. '.repeat(5));
    expect(ids('тайлсет')).toEqual([inTitle, inText]);
  });

  it('заголовок вкладки тоже ищется (колонка заголовка)', async () => {
    const res = await postCapture(t.app, payload({ url: 'https://f.example/1', tabTitle: 'Pixploder — layers', card: { ...payload().card, title: null }, thumb: null }));
    const { recordId } = (await res.json()) as { recordId: string };
    expect(ids('pixploder')).toEqual([recordId]);
  });

  it('API: элемент с фрагментом и диапазонами', async () => {
    await save('https://g.example/1', { description: 'Описание' }, 'Начало текста. Потом идёт кеширование ответов сервера и ещё немного слов.');
    const res = await ui(t.app, '/api/search?q=' + encodeURIComponent('кешированию'));
    const body = (await res.json()) as { items: { snippet: { text: string; ranges: [number, number][] }; title: string }[] };
    const s = body.items[0]!.snippet;
    expect(s.ranges).toHaveLength(1);
    const [a, b] = s.ranges[0]!;
    expect(s.text.slice(a, b)).toBe('кеширование');
  });
});

describe('фрагмент', () => {
  it('из исходного текста с верными диапазонами', () => {
    const text = `${'Вступление без нужных слов. '.repeat(20)}Здесь КЕШИРОВАНИЕ ответов и кешированию посвящён абзац.${' Хвост текста.'.repeat(20)}`;
    const s = snippetAround(text, matcher(['кеширован'], null))!;
    expect(s.text.length).toBeLessThanOrEqual(200);
    expect(s.text.startsWith('…')).toBe(true);
    expect(s.text.endsWith('…')).toBe(true);
    expect(s.ranges.map(([a, b]) => s.text.slice(a, b))).toEqual(['КЕШИРОВАНИЕ', 'кешированию']);
  });

  it('совпадение только в заголовке или описании → описание', () => {
    const s = buildSnippet({ text: 'Текст без совпадений вовсе.', description: 'Короткое описание страницы' }, matcher(['заголовк'], null));
    expect(s).toEqual({ text: 'Короткое описание страницы', ranges: [] });
    const d = buildSnippet({ text: '', description: 'Описание про тайлсет' }, matcher([stemWord('тайлсет')], null));
    expect(d?.ranges).toEqual([[13, 20]]);
  });
});

describe('фрагмент при совпадении только в заголовке', () => {
  it('текст не читается: фрагмент из описания или null', async () => {
    const withDesc = await save('https://t.example/1', { title: 'Бесплатный тайлсет подземелья', description: 'Набор картинок для игры' }, 'Длинный текст без нужного слова. '.repeat(50));
    const noDesc = await save('https://t.example/2', { title: 'Ещё один тайлсет' }, 'Другой текст без нужного слова. '.repeat(50));
    const inText = await save('https://t.example/3', { title: 'Заметка' }, `${'Вступление. '.repeat(20)}Здесь есть тайлсет в тексте.`);
    const original = RecordsRepo.prototype.text;
    const read: string[] = [];
    RecordsRepo.prototype.text = function (id: string) {
      read.push(id);
      return original.call(this, id);
    };
    try {
      const items = search(repo, 'тайлсет', 20);
      const byId = new Map(items.map((i) => [i.id, i]));
      expect(byId.get(withDesc)?.snippet).toEqual({ text: 'Набор картинок для игры', ranges: [] });
      expect(byId.get(noDesc)?.snippet).toBeNull();
      expect(byId.get(inText)?.snippet?.text).toContain('тайлсет в тексте');
      // Текст прочитан только у записи с совпадением в тексте.
      expect(read).toEqual([inText]);
    } finally {
      RecordsRepo.prototype.text = original;
    }
  });

  it('textMatches: только совпадения в колонке текста, префикс и спецсимволы в запросе не ломают', async () => {
    const a = await save('https://u.example/1', { title: 'кеширование' }, 'Ничего общего здесь нет. '.repeat(10));
    const b = await save('https://u.example/2', {}, 'Про кеширование ответов сервера. '.repeat(10));
    const seqs = [repo.get(a)!.seq, repo.get(b)!.seq];
    expect([...repo.textMatches(parseQuery('кеширов').match!, seqs)]).toEqual([repo.get(b)!.seq]);
    expect(repo.textMatches(parseQuery('C++ "x').match!, seqs).size).toBe(0);
    expect(repo.textMatches('"x"', []).size).toBe(0);
  });
});

describe('строка индекса: замена и удаление', () => {
  it('замена меняет то, что находится; удаление убирает', async () => {
    const id = await save('https://h.example/1', {}, 'Первая версия текста про апельсины и мандарины. '.repeat(5));
    const row = repo.get(id)!;
    expect(ids('апельсины')).toEqual([id]);
    repo.replaceFts(row.seq, ftsColumns({ title: null, description: null }, null, 'Вторая версия про бананы. '.repeat(5)));
    expect(ids('апельсины')).toEqual([]);
    expect(ids('бананы')).toEqual([id]);
    expect(t.db.prepare('SELECT count(*) FROM records_fts').pluck().get()).toBe(1);
    repo.delete(id);
    expect(ids('бананы')).toEqual([]);
    expect(t.db.prepare('SELECT count(*) FROM records_fts').pluck().get()).toBe(0);
  });
});

describe('мягкий добор ftsHits', () => {
  const searchSoft = (q: string, opts: { limit?: number; filter?: 'all' | 'notes' | 'readLater' } = {}) =>
    ftsHits(repo, q, opts.limit ?? 20, opts.filter ?? 'all').map((hit) => ({ id: t.db.prepare('SELECT id FROM records WHERE seq = ?').pluck().get(hit.seq) as string, soft: hit.soft }));

  it('строгих не меньше SOFT_MIN_HITS — добора нет', async () => {
    const strictIds: string[] = [];
    for (let i = 0; i < SOFT_MIN_HITS; i++) strictIds.push(await save(`https://soft.example/all/${i}`, {}, `маяк смотритель номер ${i}. `.repeat(5)));
    const onlyOne = await save('https://soft.example/one', {}, 'Здесь только маяк без второго слова. '.repeat(5));
    const result = searchSoft('маяк смотритель');
    expect(result.map((hit) => hit.id).sort()).toEqual([...strictIds].sort());
    expect(result.some((hit) => hit.id === onlyOne)).toBe(false);
    expect(result.every((hit) => !hit.soft)).toBe(true);
  });

  it('строгих меньше — добор после строгих, без повторов; сначала больше совпавших основ', async () => {
    const all = await save('https://soft.example/both', {}, 'Альфа бета гамма вместе в одной записи. '.repeat(5));
    const two = await save('https://soft.example/two', {}, 'Альфа и бета без третьего слова. '.repeat(5));
    const one = await save('https://soft.example/one', {}, 'Только альфа и больше ничего. '.repeat(5));
    const result = searchSoft('альфа бета гамма');
    expect(result.map((hit) => hit.id)).toEqual([all, two, one]);
    expect(result.map((hit) => hit.soft)).toEqual([false, true, true]);
    expect(new Set(result.map((hit) => hit.id)).size).toBe(result.length);
  });

  it('фильтр применяется и к добору', async () => {
    const noteId = await (async () => {
      const res = await postNote('Заметка про омегу и альфу');
      return res;
    })();
    await save('https://soft.example/bookmark', {}, 'Закладка про омегу и альфу. '.repeat(5));
    const result = searchSoft('омега альфа', { filter: 'notes' });
    expect(result.map((hit) => hit.id)).toEqual([noteId]);
  });

  it('soft: false — только строгие записи, как раньше', async () => {
    const all = await save('https://soft.example/strict', {}, 'Дельта эпсилон вместе. '.repeat(5));
    await save('https://soft.example/extra', {}, 'Только дельта. '.repeat(5));
    const idOf = (hit: { seq: number }) => t.db.prepare('SELECT id FROM records WHERE seq = ?').pluck().get(hit.seq) as string;
    expect(ftsHits(repo, 'дельта эпсилон', 20, 'all', true, { soft: false }).map(idOf)).toEqual([all]);
    expect(ftsHits(repo, 'дельта эпсилон', 20, 'all', true).map(idOf).length).toBe(2);
  });

  it('служебные слова запроса не становятся содержательными основами', () => {
    expect(parseQuery('перед после только просто всё все весь вся сам сама само сами свои своё').content).toEqual([]);
    expect(parseQuery('перед вишлист').content).toEqual([stemWord('вишлист')]);
  });

  it('фрагмент добора с одной основой — без диапазонов, начало описания', async () => {
    const inText = await save(
      'https://soft.example/text',
      { title: 'Совсем другой заголовок', description: 'Описание без нужных слов' },
      `Начало без нужного. ${'Ещё текст. '.repeat(10)} Здесь альфа в середине.`,
    );
    const result = ftsHits(repo, 'альфа бета отсутствующее', 20);
    const hit = result.find((h) => t.db.prepare('SELECT id FROM records WHERE seq = ?').pluck().get(h.seq) === inText)!;
    expect(hit.soft).toBe(true);
    expect(hit.item.snippet).toEqual({ text: 'Описание без нужных слов', ranges: [] });
  });

  it('фрагмент добора с порогом совпадений — диапазоны только на содержательных словах', async () => {
    const inText = await save(
      'https://soft.example/threshold',
      { title: 'Заголовок', description: null },
      `Перед началом здесь альфа и бета в середине. ${'Ещё текст. '.repeat(5)}`,
    );
    const result = ftsHits(repo, 'альфа бета перед отсутствующее', 20);
    const hit = result.find((h) => t.db.prepare('SELECT id FROM records WHERE seq = ?').pluck().get(h.seq) === inText)!;
    expect(hit.soft).toBe(true);
    const words = hit.item.snippet!.ranges.map(([a, b]) => hit.item.snippet!.text.slice(a, b));
    expect(words).toEqual(['альфа', 'бета']);
    // Совпадение в заголовке и описании: фрагмент из описания, диапазоны — по содержательным словам.
    const inTitle = await save(
      'https://soft.example/title',
      { title: 'Альфа и бета в заголовке', description: 'Описание про альфу и бету' },
      'Другой текст без совпадений. '.repeat(5),
    );
    const titleHit = ftsHits(repo, 'альфа бета перед отсутствующее', 20).find((h) => t.db.prepare('SELECT id FROM records WHERE seq = ?').pluck().get(h.seq) === inTitle)!;
    expect(titleHit.item.snippet?.text).toBe('Описание про альфу и бету');
    expect(titleHit.item.snippet?.ranges.map(([a, b]) => titleHit.item.snippet!.text.slice(a, b))).toEqual(['альфу', 'бету']);
  });

  it('префикс последнего слова работает и в подсветке строгой выдачи', async () => {
    const id = await save('https://soft.example/prefix', { title: 'Заголовок', description: null }, 'Перед началом здесь альфа и бета в середине.');
    const result = ftsHits(repo, 'альфа бет', 20);
    const hit = result.find((h) => t.db.prepare('SELECT id FROM records WHERE seq = ?').pluck().get(h.seq) === id)!;
    const words = hit.item.snippet!.ranges.map(([a, b]) => hit.item.snippet!.text.slice(a, b));
    expect(words).toEqual(['альфа', 'бета']);
  });

  async function postNote(text: string): Promise<string> {
    const res = await t.app.request('http://127.0.0.1:4791/api/notes', {
      method: 'POST',
      headers: { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' },
      body: JSON.stringify({ text }),
    });
    return ((await res.json()) as { id: string }).id;
  }
});
