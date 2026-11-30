import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/golos-text';
import '@fontsource-variable/literata';
import { App } from './App';
import { syncThemeAcrossTabs } from './theme';
import './styles.css';

const root = document.getElementById('root');
if (!root) throw new Error('#root не найден');

syncThemeAcrossTabs();

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
