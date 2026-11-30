import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const FIXTURES = fileURLToPath(new URL('../test-fixtures/', import.meta.url));

export function fixtureHtml(name: string): string {
  return fs.readFileSync(`${FIXTURES}${name}`, 'utf8');
}

/** Документ из фикстуры (без выполнения скриптов страницы). */
export function loadDoc(name: string, url = `https://fixtures.test/${name}`): Document {
  return new JSDOM(fixtureHtml(name), { url }).window.document;
}

export function htmlDoc(html: string, url = 'https://example.com/page'): Document {
  return new JSDOM(html, { url }).window.document;
}
