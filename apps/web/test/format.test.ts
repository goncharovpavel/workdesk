import { describe, expect, it } from 'vitest';
import { answerBlocks, autosaveLabel, collapsesText, countWords, discussionLabel, feedGroup, feedGroups, formatDate, formatDayMonth, isTabularText, itemMarks, listDate, lookingText, moreSourcesText, noteHeading, noteTitle, pageTextLabel, paragraphs, pluralComments, pluralWords, privacyNotice, privateHint, recordMeta, recordMetaText, safeHref, savedLabel, showsVisibleHeading, splitByRanges, withoutTitleEcho, wordCountLabel } from '../src/format';

describe('format', () => {
  it('видимый заголовок только у заметки из выделения', () => {
    expect(showsVisibleHeading({ noteSource: 'selection' })).toBe(true);
    expect(showsVisibleHeading({ noteSource: null })).toBe(false);
    expect(showsVisibleHeading(null)).toBe(false);
  });

  it('дата по-русски', () => {
    expect(formatDate('2026-03-01T12:00:00.000Z')).toBe('1 марта 2026');
    expect(formatDate(null)).toBe('');
    expect(formatDate('не дата')).toBe('');
  });

  it('«N из M» и склонение', () => {
    expect(discussionLabel({ savedComments: 24, totalComments: 141 })).toBe('сохранено 24 из 141 комментария');
    expect(discussionLabel({ savedComments: 25, totalComments: 1470 })).toBe('сохранено 25 из 1470 комментариев');
    expect(discussionLabel({ savedComments: 0, totalComments: 11 })).toBe('сохранено 0 из 11 комментариев');
    expect(discussionLabel({ savedComments: 3, totalComments: null })).toBe('сохранено 3 комментария');
    expect(discussionLabel(null)).toBeNull();
    expect([1, 2, 5, 11, 12, 21, 22, 25, 111].map(pluralComments)).toEqual([
      'комментарий', 'комментария', 'комментариев', 'комментариев', 'комментариев', 'комментарий', 'комментария', 'комментариев', 'комментариев',
    ]);
  });

  it('пометки', () => {
    expect(itemMarks({ cardOnly: true, textTruncated: true, discussion: { savedComments: 1, totalComments: 2 } })).toEqual([
      'только карточка',
      'текст обрезан',
      'сохранено 1 из 2 комментариев',
    ]);
    expect(itemMarks({ cardOnly: false, textTruncated: false, discussion: null })).toEqual([]);
  });

  it('«прочитать позже» — первой пометкой', () => {
    expect(itemMarks({ cardOnly: true, textTruncated: false, discussion: null, readLater: true })).toEqual(['прочитать позже', 'только карточка']);
    expect(itemMarks({ cardOnly: false, textTruncated: false, discussion: null, readLater: false })).toEqual([]);
  });

  it('мета закладки: домен первым, затем тип и время; host только у домена', () => {
    const base = { id: 'x', createdAt: '2026-11-22T14:05:00.000Z', kind: 'bookmark' as const, type: 'article' as const, host: 'habr.com', noteSource: null, private: false } as const;
    const parts = recordMeta(base, '22 ноября, 14:05');
    expect(parts.map((p) => p.text)).toEqual(['habr.com', 'статья', '22 ноября, 14:05']);
    expect(parts.filter((p) => p.host === true).map((p) => p.text)).toEqual(['habr.com']);
    expect(parts[1]?.host).toBeUndefined();
    expect(recordMetaText({ ...base, readLater: true, cardOnly: true, textTruncated: true }, '22 ноября, 14:05')).toBe(
      'habr.com · статья · 22 ноября, 14:05 · прочитать позже · только карточка · текст обрезан',
    );
    // Домен ровно как в host: www. не убирается.
    expect(recordMetaText({ ...base, host: 'www.reddit.com' }, '22 ноября, 14:05')).toBe('www.reddit.com · статья · 22 ноября, 14:05');
  });

  it('мета закладки: без домена — тип первым, без типа — домен первым', () => {
    const base = { id: 'x', createdAt: '2026-11-22T14:05:00.000Z', kind: 'bookmark' as const, type: 'article' as const, host: 'habr.com', noteSource: null, private: false } as const;
    expect(recordMetaText({ ...base, host: null }, '22 ноября, 14:05')).toBe('статья · 22 ноября, 14:05');
    expect(recordMeta({ ...base, host: null }, '22 ноября, 14:05').some((p) => p.host === true)).toBe(false);
    expect(recordMetaText({ ...base, type: null }, '22 ноября, 14:05')).toBe('habr.com · 22 ноября, 14:05');
  });

  it('мета заметки: своя — без домена; из выделения — заметка · из выделения · сайт · время', () => {
    const base = { id: 'x', createdAt: '2026-11-22T14:05:00.000Z', kind: 'note' as const, type: 'note' as const, host: null, noteSource: 'app' as const };
    const own = recordMeta(base, '22 ноября 2026');
    expect(own.map((p) => p.text)).toEqual(['заметка', '22 ноября 2026']);
    expect(own.some((p) => p.host === true)).toBe(false);
    const selection = recordMeta({ ...base, noteSource: 'selection', host: 'tidycal.com' }, '22 ноября 2026');
    expect(selection.map((p) => p.text)).toEqual(['заметка', 'из выделения', 'tidycal.com', '22 ноября 2026']);
    expect(selection.filter((p) => p.host === true).map((p) => p.text)).toEqual(['tidycal.com']);
    expect(recordMetaText({ ...base, noteSource: 'selection', host: 'tidycal.com' }, '22 ноября 2026')).toBe(
      'заметка · из выделения · tidycal.com · 22 ноября 2026',
    );
  });

  it('мета: приватная, по смыслу, обработка; ошибка — красным; метка фильтра не повторяется', () => {
    const base = { id: 'x', createdAt: '2026-11-22T14:05:00.000Z', kind: 'note' as const, type: 'note' as const, host: null, noteSource: 'app' as const };
    expect(recordMetaText({ ...base, private: true, readLater: true }, '22 ноября 2026')).toBe('заметка · 22 ноября 2026 · приватная · прочитать позже');
    expect(recordMetaText({ ...base, readLater: true }, '22 ноября 2026', { filter: 'readLater' })).toBe('заметка · 22 ноября 2026');
    expect(recordMetaText(base, '22 ноября 2026', { filter: 'readLater', discussion: false })).toBe('заметка · 22 ноября 2026');
    const search = recordMeta({ ...base, kind: 'bookmark', type: 'article', host: 'habr.com', match: 'meaning', processing: 'pending' }, '22 ноября 2026');
    expect(search.map((p) => p.text)).toEqual(['habr.com', 'статья', '22 ноября 2026', 'по смыслу', 'обрабатывается']);
    const failed = recordMeta({ ...base, processing: 'error' }, '22 ноября 2026').find((p) => p.text === 'ошибка обработки');
    expect(failed?.danger).toBe(true);
    expect(recordMetaText({ ...base, kind: 'bookmark', type: 'discussion', host: 'reddit.com', discussion: { savedComments: 6, totalComments: 8 } }, '22 ноября 2026', { discussion: true })).toBe(
      'reddit.com · обсуждение · 22 ноября 2026 · сохранено 6 из 8 комментариев',
    );
    // В строке ленты комментарии не показываются.
    expect(recordMetaText({ ...base, kind: 'bookmark', type: 'discussion', host: 'reddit.com', discussion: { savedComments: 6, totalComments: 8 } }, '22 ноября 2026')).toBe(
      'reddit.com · обсуждение · 22 ноября 2026',
    );
  });

  it('мета: статусы после времени в прежнем порядке', () => {
    const base = { id: 'x', createdAt: '2026-11-22T14:05:00.000Z', kind: 'bookmark' as const, type: 'article' as const, host: 'habr.com', noteSource: null, private: false } as const;
    expect(
      recordMetaText(
        { ...base, readLater: true, match: 'meaning', processing: 'pending', cardOnly: true, textTruncated: true, discussion: { savedComments: 1, totalComments: 2 } },
        '22 ноября 2026',
        { discussion: true },
      ),
    ).toBe('habr.com · статья · 22 ноября 2026 · прочитать позже · по смыслу · обрабатывается · только карточка · текст обрезан · сохранено 1 из 2 комментариев');
  });

  it('склонения «Смотрю N записей» и «Ещё N просмотренных записей»', () => {
    expect([1, 2, 5, 11, 21].map(lookingText)).toEqual(['Смотрю 1 запись', 'Смотрю 2 записи', 'Смотрю 5 записей', 'Смотрю 11 записей', 'Смотрю 21 запись']);
    expect([1, 2, 5].map(moreSourcesText)).toEqual([
      'Ещё 1 просмотренная запись',
      'Ещё 2 просмотренные записи',
      'Ещё 5 просмотренных записей',
    ]);
  });

  it('«сохранено · обновлено»: только по refreshedAt, без порога', () => {
    expect(savedLabel('2026-03-01T12:00:00.000Z', null)).toBe('Сохранено 1 марта 2026');
    expect(savedLabel('2026-03-01T12:00:00.000Z', undefined)).toBe('Сохранено 1 марта 2026');
    expect(savedLabel('2026-03-01T12:00:00.000Z', '2026-03-01T12:00:20.000Z')).toBe('Сохранено 1 марта 2026 · обновлено 1 марта 2026');
    expect(savedLabel('2026-03-01T12:00:00.000Z', '2026-03-03T09:00:00.000Z')).toBe('Сохранено 1 марта 2026 · обновлено 3 марта 2026');
  });

  it('заголовок заметки: первая строка, длинная — по слову с «…», пустая — «Заметка»', () => {
    expect(noteTitle('\n  Купить билеты  \nв Казань')).toBe('Купить билеты');
    expect(noteTitle('   ')).toBe('Заметка');
    const long = noteTitle('очень '.repeat(40));
    expect(long.endsWith('…')).toBe(true);
    expect(long.length).toBeLessThanOrEqual(121);
  });

  it('страница заметки: из выделения — заголовок записи, из приложения — живой по первой строке', () => {
    expect(noteHeading({ noteSource: 'selection', recordTitle: 'Выделение: таблица', text: '▸ первая строка', isNew: false })).toBe('Выделение: таблица');
    expect(noteHeading({ noteSource: 'selection', recordTitle: null, text: '▸ первая строка', isNew: false })).toBe('Заметка');
    expect(noteHeading({ noteSource: 'app', recordTitle: 'старый', text: 'Первая строка\nдальше', isNew: false })).toBe('Первая строка');
    expect(noteHeading({ noteSource: 'app', recordTitle: null, text: 'Новая\nдальше', isNew: false })).toBe('Новая');
    expect(noteHeading({ noteSource: null, recordTitle: null, text: '', isNew: true })).toBe('Новая заметка');
  });

  it('пометки заметки: приватная, из выделения · хост, прочитать позже; без пометок закладки', () => {
    const base = { cardOnly: false, textTruncated: false, discussion: null };
    expect(itemMarks({ ...base, kind: 'note', private: true, noteSource: 'app', host: null })).toEqual(['приватная']);
    expect(itemMarks({ ...base, kind: 'note', private: false, noteSource: 'selection', host: 'habr.com', readLater: true })).toEqual(['из выделения · habr.com', 'прочитать позже']);
    expect(itemMarks({ ...base, kind: 'note', private: false, noteSource: 'selection', host: 'a.ru', textTruncated: true })).toEqual(['из выделения · a.ru', 'текст обрезан']);
    // У заметки нет «только карточка»: card_only у неё всегда 0, но и при ошибке пометка не появится.
    expect(itemMarks({ ...base, cardOnly: true, kind: 'note', private: false, noteSource: 'app' })).toEqual([]);
  });

  it('статус автосохранения', () => {
    expect(autosaveLabel('saving')).toBe('Сохраняю…');
    expect(autosaveLabel('pending')).toBe('Сохраняю…');
    expect(autosaveLabel('saved')).toBe('Сохранено');
    expect(autosaveLabel('error')).toBe('Не сохранено — повторю');
    expect(autosaveLabel('empty')).toBe('');
  });

  it('ссылка на оригинал — только http/https', () => {
    expect(safeHref('https://example.com/a')).toBe('https://example.com/a');
    expect(safeHref('javascript:alert(1)')).toBeNull();
    expect(safeHref('file:///etc/passwd')).toBeNull();
    expect(safeHref('data:text/html,x')).toBeNull();
    expect(safeHref('не адрес')).toBeNull();
    expect(safeHref('')).toBeNull();
    expect(safeHref(null)).toBeNull();
  });

  it('подсветка по диапазонам: сортировка, перекрытия, мусорные диапазоны', () => {
    expect(splitByRanges({ text: 'abc def ghi', ranges: [[8, 11], [0, 3]] })).toEqual([
      { text: 'abc', hit: true },
      { text: ' def ', hit: false },
      { text: 'ghi', hit: true },
    ]);
    expect(splitByRanges({ text: 'abcdef', ranges: [[0, 4], [2, 6], [5, 99], [-1, 2], [3, 3]] })).toEqual([
      { text: 'abcd', hit: true },
      { text: 'ef', hit: true },
    ]);
    expect(splitByRanges({ text: 'x', ranges: [] })).toEqual([{ text: 'x', hit: false }]);
  });

  it('абзацы', () => {
    expect(paragraphs('a\n\n\nb\nc\n\n  ')).toEqual(['a', 'b\nc']);
  });

  it('группы ленты: сегодня, вчера, 7 дней, затем месяцы и годы', () => {
    const now = new Date(2026, 10, 22, 15, 0);
    const at = (y: number, m: number, d: number, h = 12, min = 0) => new Date(y, m - 1, d, h, min).toISOString();
    expect(feedGroup(at(2026, 11, 22, 0, 5), now)).toBe('Сегодня');
    expect(feedGroup(at(2026, 11, 21, 23, 59), now)).toBe('Вчера');
    expect(feedGroup(at(2026, 11, 16, 0, 0), now)).toBe('На этой неделе');
    expect(feedGroup(at(2026, 11, 15, 23, 59), now)).toBe('Ноябрь');
    expect(feedGroup('не дата', now)).toBe('Без даты');
    // Через полночь: вчерашняя запись остаётся «Вчера» и после 00:00.
    expect(feedGroup(at(2026, 11, 21, 23, 59), new Date(2026, 10, 22, 0, 1))).toBe('Вчера');
    expect(feedGroup(at(2026, 11, 22, 0, 0), new Date(2026, 10, 22, 0, 1))).toBe('Сегодня');
  });

  it('группы ленты: повтор подписи не по порядку даты — ключи всё равно разные', () => {
    const now = new Date(2026, 10, 23, 15, 0);
    const at = (d: number, h: number) => new Date(2026, 10, d, h, 0).toISOString();
    // Выдача поиска в ленте, пока грузится лента: порядок по релевантности, а не по дате.
    const items = [
      { id: 'a', createdAt: at(22, 8) },
      { id: 'b', createdAt: at(22, 9) },
      { id: 't', createdAt: at(23, 11) },
      { id: 'c', createdAt: at(22, 7) },
    ];
    const groups = feedGroups(items, now);
    expect(groups.map((g) => [g.label, g.items.map((i) => i.id).join('')])).toEqual([
      ['Вчера', 'ab'],
      ['Сегодня', 't'],
      ['Вчера', 'c'],
    ]);
    expect(new Set(groups.map((g) => g.key)).size).toBe(groups.length);
    expect(feedGroups([], now)).toEqual([]);
  });

  it('границы месяцев и лет: последний день недели, первый день месяца, январь и декабрь прошлого года', () => {
    const at = (y: number, m: number, d: number, h = 12, min = 0) => new Date(y, m - 1, d, h, min).toISOString();
    const now = new Date(2026, 10, 23, 12, 0);
    // 6 дней назад — ещё «На этой неделе», 7-й день — месяц записи.
    expect(feedGroup(at(2026, 11, 17), now)).toBe('На этой неделе');
    expect(feedGroup(at(2026, 11, 16), now)).toBe('Ноябрь');
    // Первый день месяца: вчерашний день — «Вчера», а записи недели до него — «На этой неделе».
    const first = new Date(2026, 11, 1, 12, 0);
    expect(feedGroup(at(2026, 12, 1), first)).toBe('Сегодня');
    expect(feedGroup(at(2026, 11, 30), first)).toBe('Вчера');
    expect(feedGroup(at(2026, 11, 25), first)).toBe('На этой неделе');
    expect(feedGroup(at(2026, 11, 24), first)).toBe('Ноябрь');
    // Текущий месяц, который не целиком попал в «Эту неделю».
    const fifth = new Date(2026, 10, 5, 12, 0);
    expect(feedGroup(at(2026, 11, 1), fifth)).toBe('На этой неделе');
    expect(feedGroup(at(2026, 10, 30), fifth)).toBe('На этой неделе');
    expect(feedGroup(at(2026, 10, 29), fifth)).toBe('Октябрь');
    // Январь текущего года — без года, декабрь прошлого — с годом.
    expect(feedGroup(at(2026, 1, 10), now)).toBe('Январь');
    expect(feedGroup(at(2025, 12, 20), now)).toBe('Декабрь 2025');
    expect(feedGroup(at(2025, 9, 3), now)).toBe('Сентябрь 2025');
  });

  it('privateHint: подсказка зависит от переключателя', () => {
    expect(privateHint(true)).toBe('Приватная: текст не уходит AI-провайдеру.');
    expect(privateHint(false)).toBe('Текст от 200 знаков уходит AI-провайдеру для пересказа. Если это личное — включите «Приватная».');
  });

  it('privacyNotice: неприватная — null, не отправляли — «Успели», отправляли — дата и время', () => {
    expect(privacyNotice(false, null)).toBeNull();
    expect(privacyNotice(false, '2026-11-22T14:05:00.000Z')).toBeNull();
    expect(privacyNotice(true, null, true)).toEqual({ text: 'Успели: AI этот текст не получал.', sent: false });
    // Без подтверждения сервера в этом редакторе «Успели» не говорим: история до миграции неизвестна.
    expect(privacyNotice(true, null)).toBeNull();
    // Отметка есть, но дата не читается — всё равно «получил».
    expect(privacyNotice(true, 'не дата')).toEqual({ text: 'AI получил этот текст. Отозвать его нельзя.', sent: true });
    expect(privacyNotice(true, 'не дата', true)?.sent).toBe(true);
    const sent = privacyNotice(true, new Date(2026, 10, 22, 14, 5).toISOString());
    expect(sent).toEqual({ text: 'AI получил этот текст 22 ноября в 14:05. Отозвать его нельзя.', sent: true });
  });

  it('дата в строке: время, день недели, день и месяц; год — только не текущий', () => {
    const now = new Date(2026, 10, 22, 15, 0);
    const at = (y: number, m: number, d: number, h = 14, min = 32) => new Date(y, m - 1, d, h, min).toISOString();
    expect(listDate(at(2026, 11, 22), now)).toBe('14:32');
    expect(listDate(at(2026, 11, 21), now)).toBe('14:32');
    expect(listDate(at(2026, 11, 16), now)).toBe('пн, 14:32');
    expect(listDate(at(2026, 11, 3), now)).toBe('3 ноября');
    expect(listDate(at(2025, 11, 3), now)).toBe('3 ноября 2025');
    expect(listDate('не дата', now)).toBe('');
    expect(listDate(at(2026, 11, 3), new Date(2027, 0, 10, 12, 0))).toBe('3 ноября 2026');
  });

  it('дата вне групп: у сегодня и вчера есть слово, в группах — только время', () => {
    const now = new Date(2026, 10, 22, 15, 0);
    const at = (y: number, m: number, d: number, h = 14, min = 32) => new Date(y, m - 1, d, h, min).toISOString();
    const plain = { grouped: false };
    expect(listDate(at(2026, 11, 22), now, plain)).toBe('сегодня, 14:32');
    expect(listDate(at(2026, 11, 21), now, plain)).toBe('вчера, 14:32');
    expect(listDate(at(2026, 11, 16), now, plain)).toBe('пн, 14:32');
    expect(listDate(at(2026, 11, 3), now, plain)).toBe('3 ноября');
    expect(listDate(at(2025, 11, 3), now, plain)).toBe('3 ноября 2025');
    // В ленте с группами — как раньше.
    expect(listDate(at(2026, 11, 22), now, { grouped: true })).toBe('14:32');
    expect(listDate(at(2026, 11, 21), now, { grouped: true })).toBe('14:32');
  });

  it('isTabularText: табуляция минимум в двух строках', () => {
    expect(isTabularText('обычный текст\nбез табуляции')).toBe(false);
    expect(isTabularText('одна\tстрока\nвторая строка')).toBe(false);
    expect(isTabularText('модель\tбаллы\nGPT\t92\nClaude\t88')).toBe(true);
    expect(isTabularText('две\tтабуляции\tв одной строке')).toBe(false);
  });

  it('withoutTitleEcho: повтор заголовка в начале пересказа отрезается', () => {
    expect(withoutTitleEcho('Prism Launcher', 'Prism Launcher — бесплатный лаунчер для сборок Minecraft и других игр.')).toBe(
      'Бесплатный лаунчер для сборок Minecraft и других игр.',
    );
    expect(withoutTitleEcho('Cloudflare Pages', 'Cloudflare Pages: бесплатный хостинг статики с CDN, SSL и своим доменом.')).toBe(
      'Бесплатный хостинг статики с CDN, SSL и своим доменом.',
    );
    expect(withoutTitleEcho('Cloudflare Pages', 'Cloudflare Pages, бесплатный хостинг статики с CDN, SSL и своим доменом.')).toBe(
      'Бесплатный хостинг статики с CDN, SSL и своим доменом.',
    );
    // После заголовка глагол: остаётся второе предложение.
    expect(withoutTitleEcho('Cloudflare Pages', 'Cloudflare Pages позволяет бесплатно размещать сайты. Для этого достаточно репозитория и пары настроек.')).toBe(
      'Для этого достаточно репозитория и пары настроек.',
    );
    // Второго предложения нет — текст не меняется.
    expect(withoutTitleEcho('Cloudflare Pages', 'Cloudflare Pages позволяет бесплатно размещать статические сайты')).toBe(
      'Cloudflare Pages позволяет бесплатно размещать статические сайты',
    );
    expect(withoutTitleEcho('Cloudflare Pages', 'Другой сервис — бесплатный хостинг статики с CDN и SSL.')).toBe(
      'Другой сервис — бесплатный хостинг статики с CDN и SSL.',
    );
    // Регистр, «ё» и кавычки не мешают сравнению.
    expect(withoutTitleEcho('ежик в тумане', '«Ёжик в тумане» — история про ёжика, который идёт сквозь туман и встречает других зверей.')).toBe(
      'История про ёжика, который идёт сквозь туман и встречает других зверей.',
    );
    // Короткий остаток и короткий заголовок — как есть.
    expect(withoutTitleEcho('Заголовок', 'Заголовок — мало.')).toBe('Заголовок — мало.');
    expect(withoutTitleEcho('AI', 'AI — это длинный текст про искусственный интеллект и его применение.')).toBe(
      'AI — это длинный текст про искусственный интеллект и его применение.',
    );
  });

  it('ответ AI: абзацы, маркированный и нумерованный списки, цитаты внутри пунктов', () => {
    expect(answerBlocks('Первый абзац.\n\nВторой абзац.')).toEqual([
      { type: 'p', text: 'Первый абзац.' },
      { type: 'p', text: 'Второй абзац.' },
    ]);
    expect(answerBlocks('- раз [1]\n- два\n* три\n• четыре')).toEqual([{ type: 'ul', items: ['раз [1]', 'два', 'три', 'четыре'] }]);
    expect(answerBlocks('1. раз\n2) два\n3. три')).toEqual([{ type: 'ol', items: ['раз', 'два', 'три'] }]);
    expect(answerBlocks('Итог:\n- раз [2]\n\nПосле списка.')).toEqual([
      { type: 'p', text: 'Итог:' },
      { type: 'ul', items: ['раз [2]'] },
      { type: 'p', text: 'После списка.' },
    ]);
    expect(answerBlocks('')).toEqual([]);
    expect(answerBlocks('\n\n  \n')).toEqual([]);
  });

  it('подпись текста: сохранён или обновлён, у карточки без текста её нет', () => {
    const base = { cardOnly: false, createdAt: '2026-11-22T10:00:00.000Z', refreshedAt: null };
    expect(formatDayMonth('2026-11-22T10:00:00.000Z')).toBe('22 ноября');
    expect(pageTextLabel(base)).toBe('Текст страницы · сохранён 22 ноября');
    expect(pageTextLabel({ ...base, refreshedAt: '2026-11-23T08:00:00.000Z' })).toBe('Текст страницы · обновлён 23 ноября');
    expect(pageTextLabel({ ...base, cardOnly: true })).toBeNull();
    expect(pageTextLabel({ ...base, createdAt: 'не дата' })).toBe('Текст страницы');
  });

  it('свёрнутость текста по типу: сервис, другое и без типа — свёрнут; статья, обсуждение, инструмент — нет', () => {
    expect(collapsesText('service')).toBe(true);
    expect(collapsesText('other')).toBe(true);
    expect(collapsesText(null)).toBe(true);
    expect(collapsesText('article')).toBe(false);
    expect(collapsesText('discussion')).toBe(false);
    expect(collapsesText('tool')).toBe(false);
    expect(collapsesText('note')).toBe(false);
  });

  it('«~N слов»: до 100 точно, от 100 — до десятков, склонения', () => {
    expect(countWords('')).toBe(0);
    expect(countWords('  один   два\tтри\nчетыре ')).toBe(4);
    expect([1, 3, 5, 21, 99].map((n) => `${n} ${pluralWords(n)}`)).toEqual(['1 слово', '3 слова', '5 слов', '21 слово', '99 слов']);
    expect([1, 3, 5, 21, 99].map(wordCountLabel)).toEqual(['~1 слово', '~3 слова', '~5 слов', '~21 слово', '~99 слов']);
    expect(wordCountLabel(104)).toBe('~100 слов');
    expect(wordCountLabel(1251)).toBe('~1250 слов');
  });
});
