import { defineConfig } from 'astro/config';
import { SITE_URL } from './src/config.ts';

// Полностью статическая сборка в dist/ без адаптеров (BRIEF.md, пункт 11).
export default defineConfig({
  site: SITE_URL,
  output: 'static',
  trailingSlash: 'ignore',
  build: { inlineStylesheets: 'always' },
  devToolbar: { enabled: false },
});
