import { afterEach, describe, expect, it, vi } from 'vitest';
import { backAction, goBack } from '../src/router';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('«← Назад» по истории', () => {
  it('метка Workdesk в history.state → шаг назад по истории', () => {
    expect(backAction({ workdesk: { depth: 1 } })).toEqual({ type: 'back' });
    expect(backAction({ workdesk: { depth: 3 } })).toEqual({ type: 'back' });
  });

  it('нет метки → к поиску с заменой текущей записи истории, без новой записи', () => {
    expect(backAction(null)).toEqual({ type: 'search', replace: true });
    expect(backAction(undefined)).toEqual({ type: 'search', replace: true });
    expect(backAction({})).toEqual({ type: 'search', replace: true });
    expect(backAction({ workdesk: { depth: 0 } })).toEqual({ type: 'search', replace: true });
    expect(backAction({ workdesk: { depth: -1 } })).toEqual({ type: 'search', replace: true });
    expect(backAction({ workdesk: { depth: 2.5 } })).toEqual({ type: 'search', replace: true });
    expect(backAction({ workdesk: 'да' })).toEqual({ type: 'search', replace: true });
    expect(backAction('строка')).toEqual({ type: 'search', replace: true });

    // Сам возврат при прямом входе тоже заменяет запись, а не добавляет новую.
    const history = { state: null, replaceState: vi.fn(), pushState: vi.fn(), back: vi.fn() };
    vi.stubGlobal('history', history);
    vi.stubGlobal('window', { dispatchEvent: vi.fn() });
    goBack();
    expect(history.back).not.toHaveBeenCalled();
    expect(history.pushState).not.toHaveBeenCalled();
    expect(history.replaceState).toHaveBeenCalledWith({}, '', '/');
  });
});
