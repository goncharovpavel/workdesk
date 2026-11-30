import { useEffect, useState } from 'react';
import { THEME_KEY, THEME_LABELS, readTheme, saveTheme, type Theme } from '../theme';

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

  const choose = (next: Theme) => {
    setTheme(next);
    saveTheme(next);
  };

  return (
    <section className="settings-section theme-section">
      <h2>Внешний вид</h2>
      <div className="theme-row">
        <span className="theme-label" id="theme-label">
          Тема:
        </span>
        <div className="theme-options" role="group" aria-labelledby="theme-label">
          {THEME_LABELS.map(([value, label]) => (
            <button key={value} type="button" className="theme-option" aria-pressed={theme === value} onClick={() => choose(value)}>
              {label}
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}
