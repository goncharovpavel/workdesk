import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * Кириллица в строковых литералах вне словарей: такого текста не должно быть, кроме явного списка исключений.
 * Комментарии не считаются: обходится синтаксическое дерево, а не текст файла.
 */

const REPO = path.resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const ROOTS = ['apps/web/src', 'apps/extension/src', 'apps/server/src', 'packages/shared/src'];
const CYRILLIC = /[А-Яа-яЁё]/;

/** Словари: каталог `i18n/` или файл `i18n.ts` (у сервера словарь один файл). */
const isDictionary = (file: string): boolean => /(^|\/)i18n(\/|\.ts$)/.test(file);

/** Категория Г и В: текст, который не интерфейс. Путь от корня репозитория → почему он остаётся русским. */
export const EXCEPTIONS: Record<string, string> = {
  'apps/server/src/ai/prompt.ts': 'В: русская и английская версии промптов AI выбираются по языку',
  'apps/server/src/ask/prompt.ts': 'В: русская и английская версии промпта «Спросить AI»',
  'apps/server/src/search/stem.ts': 'Г: русский стеммер для полнотекстового поиска',
  'apps/server/src/search/stopwords.ts': 'Г: русские стоп-слова поиска',
  'apps/web/src/keys.ts': 'Г: русская раскладка клавиш «щ» и «т» (горячие клавиши o и n)',
  'packages/shared/src/ask.ts': 'Г: маркер «НЕ НАЙДЕНО» ответа модели и русский текст по умолчанию',
  'packages/shared/src/notes.ts': 'Г: заголовок заметки по умолчанию (русский), интерфейс и сервер подставляют свой',
};

/** Точечные исключения: файл сканируется целиком, разрешены только перечисленные литералы (текст в исходнике). */
export const LITERAL_EXCEPTIONS: Record<string, string[]> = {
  'apps/web/src/format.ts': ['/ё/g', "'е'"],
};

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : walk(full);
    return /\.(ts|tsx)$/.test(entry.name) ? [full] : [];
  });
}

/** Литералы файла с кириллицей: строки, шаблоны, текст JSX, регулярные выражения. */
function cyrillicLiterals(file: string): { line: number; text: string }[] {
  const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: { line: number; text: string }[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node) ||
      ts.isJsxText(node) ||
      ts.isRegularExpressionLiteral(node)
    ) {
      const text = node.getText(source);
      if (CYRILLIC.test(text)) {
        const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
        found.push({ line: line + 1, text });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

const files = ROOTS.flatMap((root) => walk(path.join(REPO, root))).map((f) => path.relative(REPO, f).split(path.sep).join('/'));

describe('перевод: кириллица в строках вне словарей', () => {
  it('просматривает все четыре каталога', () => {
    for (const root of ROOTS) expect(files.some((f) => f.startsWith(`${root}/`)), root).toBe(true);
  });

  it('вне словарей и списка исключений кириллицы в литералах нет', () => {
    const offenders = files
      .filter((f) => !isDictionary(f) && !(f in EXCEPTIONS))
      .flatMap((f) =>
        cyrillicLiterals(path.join(REPO, f))
          .filter((hit) => !(LITERAL_EXCEPTIONS[f] ?? []).includes(hit.text))
          .map((hit) => `${f}:${hit.line}: ${hit.text}`),
      );
    expect(offenders).toEqual([]);
  });

  it('каждое исключение существует и действительно содержит кириллицу в литералах', () => {
    for (const f of Object.keys(EXCEPTIONS)) {
      expect(files, f).toContain(f);
      expect(cyrillicLiterals(path.join(REPO, f)).length, f).toBeGreaterThan(0);
    }
  });

  it('точечные исключения действительно встречаются', () => {
    for (const [f, texts] of Object.entries(LITERAL_EXCEPTIONS)) {
      const found = cyrillicLiterals(path.join(REPO, f)).map((hit) => hit.text);
      for (const text of texts) expect(found, `${f}: ${text}`).toContain(text);
    }
  });

  it('словари содержат английскую версию без кириллицы — проверено в тестах каждого пакета', () => {
    expect(files.filter(isDictionary).length).toBeGreaterThanOrEqual(7);
  });
});
