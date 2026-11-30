import { useEffect, useState } from 'react';
import { THEME_KEY, themeLabels, readTheme, saveTheme, type Theme } from '../theme';
import { saveLanguage } from '../api';
import { LANGUAGE_NAMES, getLang, m } from '../i18n';
import { LANGS, type Lang } from '@workdesk/shared';

/** «Внешний вид»: тема — системная, светлая или тёмная; применяется сразу, без сохранения. */
export function ThemeSection() {
  const [theme, setTheme] = useState<Theme>(() => readTheme());

  // Выбор, сделанный в другой вкладке, отражается и здесь.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === THEME_KEY || event.key === null) setTheme(readTheme());
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const [langFailed, setLangFailed] = useState(false);

  const chooseLang = (next: Lang) => {
    if (next === getLang()) return;
    setLangFailed(false);
    saveLanguage(next)
      .then(() => location.reload())
      .catch(() => setLangFailed(true));
  };

  const choose = (next: Theme) => {
    setTheme(next);
    saveTheme(next);
  };

  return (
    <section className="settings-section theme-section">
      <h2>{m().settings.appearance}</h2>
      <div className="theme-row">
        <span className="theme-label" id="theme-label">
          {m().settings.theme}
        </span>
        <div className="theme-options" role="group" aria-labelledby="theme-label">
          {themeLabels().map(([value, label]) => (
            <button key={value} type="button" className="theme-option" aria-pressed={theme === value} onClick={() => choose(value)}>
              {label}
            </button>
          ))}
        </div>
      </div>
      <div className="theme-row language-row">
        <span className="theme-label" id="language-label">
          {m().settings.language}
        </span>
        <div className="theme-options" role="group" aria-labelledby="language-label">
          {LANGS.map((lang) => (
            <button key={lang} type="button" className="theme-option language-option" data-lang={lang} aria-pressed={getLang() === lang} onClick={() => chooseLang(lang)}>
              {LANGUAGE_NAMES[lang]}
            </button>
          ))}
        </div>
      </div>
      <p className="hint language-hint">{m().settings.languageHint}</p>
      {langFailed ? <p className="hint problem">{m().settings.languageFailed}</p> : null}
    </section>
  );
}
