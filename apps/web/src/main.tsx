import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/golos-text';
import '@fontsource-variable/literata';
import { App } from './App';
import { fetchLanguage } from './api';
import { loadLanguage, setLang } from './i18n';
import { syncThemeAcrossTabs } from './theme';
import './styles.css';

const root = document.getElementById('root');
if (!root) throw new Error('#root not found');

syncThemeAcrossTabs();

// Язык нужен до первой отрисовки: словарь читается в момент показа.
void loadLanguage(fetchLanguage).then((lang) => {
  setLang(lang);
  document.documentElement.lang = lang;
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
});
