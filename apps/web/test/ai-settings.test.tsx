import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AiForm } from '../src/components/AiForm';
import { PluginToken } from '../src/components/PluginToken';
import { aiCheckText, aiKeyRequiredText, aiPayload, initialAiForm } from '../src/ai-settings';
import { aiStateLabel } from '../src/format';
import { askAiNotConfigured } from '../src/ask';
import { setLang } from '../src/i18n';

afterEach(() => {
  setLang('ru');
  vi.unstubAllGlobals();
});

const settings = { baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', keySet: true, answersSame: true };

describe('форма AI', () => {
  it('apiKey уходит только если поле заполнено', () => {
    const form = { baseUrl: ' https://a.example ', model: ' m ', apiKey: '', answersToo: true };
    expect(aiPayload(form, { answersToo: true })).toEqual({ baseUrl: 'https://a.example', model: 'm', answersToo: true });
    expect('apiKey' in aiPayload(form)).toBe(false);
    expect(aiPayload({ ...form, apiKey: 'sk-x' })).toMatchObject({ apiKey: 'sk-x' });
  });

  it('галочка берёт начальное значение из answersSame; адрес и модель по умолчанию', () => {
    expect(initialAiForm(settings).answersToo).toBe(true);
    expect(initialAiForm({ ...settings, answersSame: false }).answersToo).toBe(false);
    expect(initialAiForm({ ...settings, baseUrl: '', model: '' })).toMatchObject({ baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', apiKey: '' });
    const on = renderToStaticMarkup(createElement(AiForm, { settings, onSaved: () => undefined }));
    expect(on).toMatch(/<input[^>]*class="ai-answers-too"[^>]*checked/);
    const off = renderToStaticMarkup(createElement(AiForm, { settings: { ...settings, answersSame: false }, onSaved: () => undefined }));
    expect(off).not.toMatch(/class="ai-answers-too"[^>]*checked/);
  });

  it('поле ключа: password, autocomplete=off, пустое; плейсхолдер и «Убрать ключ» только при заданном ключе', () => {
    const set = renderToStaticMarkup(createElement(AiForm, { settings, onSaved: () => undefined }));
    expect(set).toMatch(/type="password"/);
    expect(set).toMatch(/autoComplete="off"|autocomplete="off"/i);
    expect(set).toContain('Ключ задан — введите новый, чтобы заменить');
    expect(set).toContain('Убрать ключ');
    const unset = renderToStaticMarkup(createElement(AiForm, { settings: { ...settings, keySet: false }, onSaved: () => undefined }));
    expect(unset).not.toContain('Ключ задан');
    expect(unset).not.toContain('Убрать ключ');
  });

  it('результаты проверки на обоих языках', () => {
    expect(aiCheckText({ ok: true })).toBe('Ключ работает');
    expect(aiCheckText({ ok: false, reason: 'key_rejected' })).toBe('Ключ не принят');
    expect(aiCheckText({ ok: false, reason: 'model_not_found' })).toBe('Модель не найдена');
    expect(aiCheckText({ ok: false, reason: 'unreachable' })).toBe('Сервер AI не отвечает');
    expect(aiCheckText({ ok: false, reason: 'bad_response' })).toBe('Странный ответ сервера AI');
    setLang('en');
    expect(aiCheckText({ ok: true })).toBe('The key works');
    expect(aiCheckText({ ok: false, reason: 'unreachable' })).toBe('The AI server does not respond');
  });
});

describe('новый адрес без ключа', () => {
  it('текст на двух языках', () => {
    expect(aiKeyRequiredText()).toBe('Для нового адреса введите ключ');
    setLang('en');
    expect(aiKeyRequiredText()).toBe('Enter the key for the new address');
  });
});

describe('токен плагина', () => {
  it('при показе страницы токен не запрашивается и не виден', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const load = vi.fn(() => Promise.resolve('secret-token'));
    const html = renderToStaticMarkup(createElement(PluginToken, { load }));
    expect(load).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(html).toContain('••••••••');
    expect(html).not.toContain('secret-token');
    expect(html).toContain('Показать');
    expect(html).toContain('Скопировать');
    expect(html).toContain('Вставьте его в настройках плагина Workdesk в Firefox');
  });
});

describe('тексты без config.json', () => {
  it('aiNotConfigured и ask.notConfigured на обоих языках ведут в «Настройки»', () => {
    expect(aiStateLabel({ configured: false, model: 'm' })).toBe('Не настроен: добавьте ключ ниже');
    expect(askAiNotConfigured()).toBe('AI для ответов не настроен: добавьте ключ в Настройках');
    setLang('en');
    expect(aiStateLabel({ configured: false, model: 'm' })).toBe('Not configured: add a key below');
    expect(askAiNotConfigured()).toBe('AI for answers is not configured: add a key in Settings');
  });
});
