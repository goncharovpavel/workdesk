import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import type { ListItem, RecordFilter } from '@workdesk/shared';
import { fetchFeed, fetchReadLater, fetchSearch, warmSearch } from '../api';
import { AskPanel } from '../components/AskPanel';
import { FILTER_PARAM, Filters, filterLabel } from '../components/Filters';
import { HomeLogoTitle } from '../components/HomeLogo';
import { Link } from '../components/Link';
import { ReadLaterSide } from '../components/ReadLaterSide';
import { RecordItem } from '../components/RecordItem';
import { RecordPreview } from '../components/RecordPreview';
import { SEMANTIC_READY_TEXT, feedGroups, listDate, safeHref, semanticNotice } from '../format';
import { shortcutFor } from '../keys';
import { navigate, rememberSearch } from '../router';
import { appendMore, homeReset } from '../search-state';
import { SemanticWaiter, semanticReadyAction } from '../semantic';

const DEBOUNCE_MS = 150;

type State = {
  status: 'loading' | 'ready' | 'error';
  items: ListItem[];
  nextCursor: string | null;
  /** Записи пришли из поиска, а не из ленты: пока идёт новый запрос, форма списка следует им, а не полю ввода. */
  search: boolean;
  semantic?: 'loading' | 'unavailable';
};

/** Адрес главного экрана: запрос и фильтр — «назад» из карточки возвращает к тем же результатам. */
export function searchUrl(q: string, filter: RecordFilter): string {
  const params = new URLSearchParams();
  if (q.trim()) params.set('q', q);
  const f = FILTER_PARAM[filter];
  if (f) params.set('f', f);
  const s = params.toString();
  return s ? `/?${s}` : '/';
}

const EMPTY_HINT: Record<RecordFilter, string> = {
  all: 'Пока ничего не сохранено. Нажмите кнопку Workdesk на панели Firefox или напишите заметку.',
  notes: 'Заметок пока нет.',
  readLater: 'Нет записей с отметкой «прочитать позже».',
  article: 'Статей пока нет.',
  discussion: 'Обсуждений пока нет.',
  service: 'Сервисов пока нет.',
  tool: 'Инструментов пока нет.',
  other: 'Других записей пока нет.',
};

export const SEARCHING_TEXT = 'Ищу…';
export const NOT_FOUND_HINT = 'Ничего не нашлось. Попробуйте короче или другими словами.';

const isEditable = (el: Element | null): boolean => {
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (el as HTMLElement).isContentEditable;
};

/** Живой медиазапрос: превью справа нужно только на широком экране. */
function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => (typeof window === 'undefined' ? false : window.matchMedia(query).matches));
  useEffect(() => {
    const mql = window.matchMedia(query);
    const update = () => setMatches(window.matchMedia(query).matches);
    update();
    mql.addEventListener('change', update);
    // Firefox при программном изменении размера окна иногда присылает только resize.
    window.addEventListener('resize', update);
    return () => {
      mql.removeEventListener('change', update);
      window.removeEventListener('resize', update);
    };
  }, [query]);
  return matches;
}

const WIDE_LAYOUT = '(min-width: 1100px)';

export function Search({ initialQuery, initialFilter }: { initialQuery: string; initialFilter: RecordFilter }) {
  const [query, setQuery] = useState(initialQuery);
  const [filter, setFilter] = useState<RecordFilter>(initialFilter);
  const [state, setState] = useState<State>({
    status: 'loading',
    items: [],
    nextCursor: null,
    search: initialQuery.trim() !== '',
  });
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [askStart, setAskStart] = useState(0);
  const [askVisible, setAskVisible] = useState(false);
  const [askCollapsed, setAskCollapsed] = useState(true);
  const [later, setLater] = useState<ListItem[] | null>(null);
  const [laterTick, setLaterTick] = useState(0);
  const [semanticReady, setSemanticReady] = useState(false);
  const [retryTick, setRetryTick] = useState(0);
  const wide = useMediaQuery(WIDE_LAYOUT);
  const input = useRef<HTMLInputElement>(null);
  const generation = useRef(0);
  const selectedRef = useRef<string | null>(null);
  const waiter = useRef<SemanticWaiter | null>(null);
  const silentRetry = useRef(false);

  useEffect(() => {
    selectedRef.current = selected;
  }, [selected]);

  useEffect(() => input.current?.focus(), []);

  // Один прогрев при открытии главной: ответ не ждём, ошибку молча пропускаем.
  useEffect(() => {
    void warmSearch().catch(() => undefined);
  }, []);

  // «Прочитать позже» — один запрос на открытие главной и на каждую смену отметки; от ввода в поиск не зависит.
  useEffect(() => {
    const controller = new AbortController();
    fetchReadLater(controller.signal)
      .then((r) => setLater(r.items))
      .catch(() => {
        if (!controller.signal.aborted) setLater((current) => current ?? []);
      });
    return () => controller.abort();
  }, [laterTick]);

  useEffect(() => {
    const q = query;
    const silent = silentRetry.current;
    silentRetry.current = false;
    const path = searchUrl(q, filter);
    rememberSearch(path);
    navigate(path, { replace: true });
    const mine = ++generation.current;
    const controller = new AbortController();
    waiter.current?.stop();
    waiter.current = null;
    if (!silent) {
      setLoading(true);
      setLoadingMore(false);
      setSelected(null);
      setSemanticReady(false);
      setState((s) => ({ ...s, semantic: undefined }));
    }
    const timer = setTimeout(
      () => {
        const request = q.trim()
          ? fetchSearch(q, filter, controller.signal).then((r) => ({
              items: r.items,
              nextCursor: null,
              semantic: r.semantic,
            }))
          : fetchFeed(null, filter, controller.signal).then((r) => ({
              ...r,
              semantic: undefined,
            }));
        request
          .then((r) => {
            if (mine !== generation.current) return;
            // Пока шёл тихий повтор, выбрали запись — список не заменяем, предлагаем обновить.
            if (silent && selectedRef.current !== null) {
              setSemanticReady(true);
              return;
            }
            setState({
              status: 'ready',
              items: r.items,
              nextCursor: r.nextCursor,
              search: q.trim() !== '',
              semantic: r.semantic,
            });
            if (!silent) setLoading(false);
            // Тихий повтор — один на запрос: если и он без смыслового поиска, новый опрос не начинаем.
            if (r.semantic === 'loading' && !silent) {
              const waiterFor = new SemanticWaiter({
                warm: () => warmSearch().catch(() => null),
                onStatus: (status) => {
                  if (mine !== generation.current) return;
                  setState((s) => ({
                    ...s,
                    semantic: status === 'loaded' ? undefined : 'unavailable',
                  }));
                },
                onReady: () => {
                  if (mine !== generation.current) return;
                  const action = semanticReadyAction(selectedRef.current !== null);
                  if (!action.replace) {
                    setSemanticReady(true);
                    return;
                  }
                  silentRetry.current = true;
                  setRetryTick((n) => n + 1);
                },
              });
              waiter.current?.stop();
              waiter.current = waiterFor;
              waiterFor.start();
            } else {
              waiter.current?.stop();
              waiter.current = null;
            }
          })
          .catch(() => {
            if (controller.signal.aborted || mine !== generation.current) return;
            if (silent) return;
            setState((s) => ({ ...s, status: 'error' }));
            setLoading(false);
          });
      },
      q.trim() ? DEBOUNCE_MS : 0,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
      waiter.current?.stop();
      waiter.current = null;
    };
  }, [query, filter, retryTick]);

  const showMore = () => {
    if (!state.nextCursor) return;
    const requested = { query, filter, generation: generation.current };
    setLoadingMore(true);
    fetchFeed(state.nextCursor, filter)
      .then((r) => {
        if (requested.generation !== generation.current) return;
        setState((s) => {
          const next = appendMore({ items: s.items, nextCursor: s.nextCursor }, r, requested, { query, filter, generation: generation.current });
          return { ...s, items: next.items, nextCursor: next.nextCursor };
        });
      })
      .catch(() => {
        if (requested.generation === generation.current) setState((s) => ({ ...s, status: 'error' }));
      })
      .finally(() => {
        if (requested.generation === generation.current) setLoadingMore(false);
      });
  };

  const collapseResults = useCallback(() => setAskCollapsed(true), []);

  /** Клик по логотипу: чистая главная — пустой запрос, «Все», без выбора и ответа AI. */
  const resetHome = useCallback(() => {
    const reset = homeReset();
    setQuery(reset.query);
    setFilter(reset.filter);
    setSelected(null);
    setAskCollapsed(true);
    navigate('/', { replace: true });
    window.scrollTo(0, 0);
    input.current?.focus();
  }, []);

  /** «Спросить AI»: новый ответ начинает со свёрнутой выдачи. */
  const startAsk = useCallback(() => {
    setAskCollapsed(true);
    setAskStart((n) => n + 1);
  }, []);

  /** Enter без выбора открывает первую запись выдачи. */
  const openSelected = () => {
    if (loading || state.status !== 'ready') return;
    const id = selected ?? state.items[0]?.id ?? null;
    if (id) navigate(`/r/${id}`);
  };

  /** `o`/`щ` и Shift+Enter: оригинал выбранной записи, без выбора — первой; только http/https. */
  const openOriginal = () => {
    // Без выбора — первая запись только готовой выдачи: пока идёт поиск, в списке ещё прежний запрос.
    const id = selected ?? (loading || state.status !== 'ready' ? null : (state.items[0]?.id ?? null));
    if (!id) return;
    // Выбранная запись может быть из блока «Прочитать позже» справа, а не из выдачи.
    const item = state.items.find((i) => i.id === id) ?? later?.find((i) => i.id === id);
    const url = safeHref(item?.url);
    if (url) window.open(url, '_blank', 'noopener,noreferrer');
  };

  // Первый клик по записи блока «Прочитать позже» сразу меняет блок на превью, поэтому двойной клик
  // ловится на всей правой колонке: второй клик того же жеста приходит уже в превью.
  const sideClick = useRef<{ id: string; at: number } | null>(null);
  const selectFromSide = (id: string) => {
    sideClick.current = { id, at: Date.now() };
    setSelected(id);
  };
  const openFromSide = (event: MouseEvent) => {
    const last = sideClick.current;
    sideClick.current = null;
    if (!last || Date.now() - last.at > 800) return;
    if ((event.target as Element | null)?.closest?.('a, button, input, textarea')) return;
    navigate(`/r/${last.id}`);
  };

  /** «Смысловой поиск готов — обновить выдачу»: список заменяется, выбор снимается. */
  const retryWithSemantic = () => {
    setSemanticReady(false);
    setSelected(null);
    silentRetry.current = true;
    setRetryTick((n) => n + 1);
  };

  /** Отметка сменилась в превью: строка обновляется сразу, блок и счётчик — после запроса. */
  // Ответ PATCH может прийти после смены фильтра: сверяемся с текущим, а не с тем, что был при нажатии.
  const filterRef = useRef(filter);
  filterRef.current = filter;
  const readLaterChanged = useCallback((id: string, readLater: boolean) => {
    const dropRow = filterRef.current === 'readLater' && !readLater;
    setState((s) => {
      const items = s.items.map((item) => (item.id === id ? { ...item, readLater } : item)).filter((item) => !(dropRow && item.id === id));
      return { ...s, items };
    });
    setLater((current) => (current === null ? current : current.map((item) => (item.id === id ? { ...item, readLater } : item))));
    if (dropRow) setSelected((current) => (current === id ? null : current));
    setLaterTick((n) => n + 1);
  }, []);

  // Один обработчик на документ: решение принимает shortcutFor, DOM только исполняет.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const element = document.activeElement;
      const inSearch = element === input.current;
      const inList = Boolean(element && element.closest('.list'));
      const action = shortcutFor(event, {
        inInput: isEditable(element),
        inSearch,
        inList,
        hasSelection: selected !== null,
        hasItems: state.items.length > 0,
        hasQuery: query.trim() !== '',
      });
      if (action === null) return;
      if (action === 'new-note') {
        event.preventDefault();
        navigate('/n/new');
        return;
      }
      if (action === 'focus-search') {
        event.preventDefault();
        input.current?.focus();
        input.current?.select();
        return;
      }
      if (action === 'ask') {
        event.preventDefault();
        startAsk();
        return;
      }
      if (action === 'clear-query') {
        event.preventDefault();
        setQuery('');
        return;
      }
      if (action === 'deselect') {
        event.preventDefault();
        setSelected(null);
        return;
      }
      if (action === 'open') {
        event.preventDefault();
        openSelected();
        return;
      }
      if (action === 'open-original') {
        event.preventDefault();
        openOriginal();
        return;
      }
      if (action === 'next' || action === 'prev') {
        if (loading || state.items.length === 0) return;
        event.preventDefault();
        // Свёрнутая выдача при ответе сначала разворачивается, затем выбирается запись.
        if (askVisible && askCollapsed) setAskCollapsed(false);
        const current = state.items.findIndex((item) => item.id === selected);
        const index =
          current === -1
            ? action === 'next'
              ? 0
              : state.items.length - 1
            : action === 'next'
              ? Math.min(current + 1, state.items.length - 1)
              : Math.max(current - 1, 0);
        const id = state.items[index]!.id;
        setSelected(id);
        requestAnimationFrame(() => document.getElementById(`feed-item-${id}`)?.scrollIntoView({ block: 'nearest' }));
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [query, selected, loading, state.items, state.status, askVisible, askCollapsed, startAsk, later]);

  const searching = query.trim() !== '';
  const now = new Date();
  // Форма списка — по тому, откуда записи: после очистки запроса, пока грузится лента, на экране ещё выдача поиска.
  const groups = state.search ? [] : feedGroups(state.items, now);
  const listItems = state.search ? state.items : [];
  // Мышь: клик по строке выбирает запись для превью, иначе (узкий экран) открывает карточку.
  const previewShown = wide && selected !== null && state.items.length > 0;
  const emptyOutput = state.status === 'ready' && state.items.length === 0 && !loading;
  // Правая колонка в покое: подсказка о клавишах всегда, блок «Прочитать позже» — если есть что показать и это не тот же фильтр.
  const idleSide = wide && selected === null && !emptyOutput && state.items.length > 0;
  const laterShown = idleSide && filter !== 'readLater' ? (later ?? []) : [];
  const selectByClick = (id: string) => (wide && state.items.length > 0 ? setSelected(id) : navigate(`/r/${id}`));
  const openRecord = (id: string) => navigate(`/r/${id}`);
  const listHidden = askVisible && askCollapsed;
  const renderItem = (item: ListItem) => (
    <RecordItem
      key={item.id}
      item={item}
      date={listDate(item.createdAt, now, { grouped: !state.search })}
      selected={item.id === selected}
      option
      search={state.search}
      filter={filter}
      onSelect={selectByClick}
      onOpen={openRecord}
    />
  );
  const emptyText = searching
    ? filter !== 'all'
      ? `Ничего не нашлось в разделе «${filterLabel(filter)}».`
      : NOT_FOUND_HINT
    : EMPTY_HINT[filter];
  const notice = semanticNotice(state);

  return (
    <main className={searching ? 'search-page has-query' : 'search-page'}>
      <div className="top">
        <HomeLogoTitle onHome={resetHome} />
        <Link to="/n/new" className="new-note">
          Новая заметка
        </Link>
        <Link to="/settings" className="settings-link">
          Настройки
        </Link>
      </div>
      <div className="search-row">
        <div className="search-field">
          <input
            ref={input}
            className="search"
            type="search"
            placeholder="Найти в сохранённом"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            autoFocus
            aria-label="Поиск"
            title="/ — поиск, ↑↓ — выбор, Enter — открыть первую или выбранную, Shift+Enter или o — оригинал, ⌘Enter — спросить AI"
          />
          {loading ? (
            <span className="search-state" aria-live="polite">
              {SEARCHING_TEXT}
            </span>
          ) : null}
        </div>
        <button type="button" className="ask-button" onClick={startAsk} disabled={query.trim() === ''}>
          Спросить AI
        </button>
      </div>
      <p className={searching ? 'ask-hint' : 'ask-hint ask-hint-hidden'} aria-hidden={searching ? undefined : 'true'}>
        Вопрос и найденные фрагменты уйдут AI-провайдеру. Приватные записи — нет.
        {filter !== 'all' ? ' Фильтр к ответу не применяется: AI ищет по всей базе.' : ''}
      </p>
      <Filters value={filter} onChange={setFilter} readLaterCount={later?.length ?? 0} />
      {state.status === 'error' ? <p className="hint">Сервер недоступен</p> : null}
      {notice ? <p className="hint mode-notice">{notice}</p> : null}
      {semanticReady ? (
        <button type="button" className="search-ready" onClick={retryWithSemantic}>
          {SEMANTIC_READY_TEXT}
        </button>
      ) : null}
      {state.status === 'ready' && state.items.length === 0 && !loading ? (
        <>
          <p className="hint">{emptyText}</p>
          <div className="empty-actions">
            {searching ? (
              <button type="button" className="ask-button empty-ask" onClick={startAsk}>
                Спросить AI
              </button>
            ) : null}
            {searching && filter !== 'all' ? (
              <button type="button" className="all-search" onClick={() => setFilter('all')}>
                Искать во всех
              </button>
            ) : null}
          </div>
        </>
      ) : null}
      <div className="feed-layout">
        <div className="feed-main">
          <AskPanel question={query} start={askStart} filter={filter} onVisibleChange={setAskVisible} onRun={collapseResults} />
          {askVisible ? (
            <button type="button" className="feed-toggle" onClick={() => setAskCollapsed((v) => !v)}>
              Совпадения ({state.items.length}) — {askCollapsed ? 'показать' : 'скрыть'}
            </button>
          ) : null}
          {listHidden ? null : state.search ? (
            <ul className={loading ? 'list loading' : 'list'} role="listbox" aria-busy={loading ? 'true' : undefined} aria-label="Результаты поиска">
              {listItems.map(renderItem)}
            </ul>
          ) : (
            groups.map((group) => (
              <section key={group.key} className="feed-group-block">
                <h2 className="feed-group">{group.label}</h2>
                <ul className={loading ? 'list loading' : 'list'} role="listbox" aria-busy={loading ? 'true' : undefined} aria-label="Записи">
                  {group.items.map(renderItem)}
                </ul>
              </section>
            ))
          )}
          {!searching && state.nextCursor && !listHidden ? (
            <button type="button" className="more" onClick={showMore} disabled={loadingMore}>
              Показать ещё
            </button>
          ) : null}
        </div>
        <aside className="feed-side" aria-label="Превью записи или «Прочитать позже»" onDoubleClick={openFromSide}>
          {previewShown ? <RecordPreview id={selected} onReadLaterChange={readLaterChanged} /> : null}
          {idleSide ? (
            <ReadLaterSide items={laterShown} count={laterShown.length} onSelect={selectFromSide} onShowAll={() => setFilter('readLater')} />
          ) : null}
        </aside>
      </div>
    </main>
  );
}
