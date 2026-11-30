import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { contrastRatio } from '../src/contrast';

/** Разбор styles.css: значения переменных светлой и тёмной темы. */

const CSS = fs.readFileSync(path.join(__dirname, '..', 'src', 'styles.css'), 'utf8');

function declarations(block: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of block.split(';')) {
    const i = part.indexOf(':');
    if (i < 0) continue;
    const name = part.slice(0, i).trim();
    const value = part.slice(i + 1).trim();
    if (name.startsWith('--')) out[name] = value;
  }
  return out;
}

// Цвета заданы в :root через light-dark(светлый, тёмный); одиночный цвет действует в обеих темах.
const rootBlock = /:root\s*\{([^}]*)\}/.exec(CSS)?.[1];
if (!rootBlock) throw new Error('нет :root в styles.css');
const rootDecl = declarations(rootBlock);

const themeVars = (index: 0 | 1): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(rootDecl)) {
    const pair = /^light-dark\(\s*([^,]+?)\s*,\s*([^)]+?)\s*\)$/.exec(value);
    out[name] = pair ? pair[index + 1]! : value;
  }
  return out;
};

const light = themeVars(0);
const dark = themeVars(1);

const PAIRS: [string, string][] = [
  ['--ink', '--paper'],
  ['--pencil', '--paper'],
  ['--action', '--paper'],
  ['--danger', '--paper'],
  ['--on-marker', '--marker'],
  ['--ink', '--code-bg'],
];

describe('contrastRatio', () => {
  it('чёрный и белый — 21', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
  });

  it('одинаковые цвета — 1', () => {
    expect(contrastRatio('#1D2733', '#1D2733')).toBeCloseTo(1, 5);
  });

  it('#777 на белом ≈ 4,48', () => {
    expect(contrastRatio('#777', '#fff')).toBeCloseTo(4.48, 2);
  });

  it('неверный цвет — NaN', () => {
    expect(Number.isNaN(contrastRatio('не цвет', '#fff'))).toBe(true);
  });
});

describe.each([
  ['светлая', light],
  ['тёмная', dark],
])('%s тема', (_name, vars) => {
  it('все переменные раздела 1 заданы', () => {
    for (const name of ['--paper', '--ink', '--pencil', '--rule', '--marker', '--on-marker', '--action', '--danger', '--code-bg']) {
      expect(vars[name], name).toMatch(/^#[0-9a-fA-F]{6}$/);
    }
  });

  for (const [fg, bg] of PAIRS) {
    it(`${fg} к ${bg} ≥ 4,5:1`, () => {
      const ratio = contrastRatio(vars[fg]!, vars[bg]!);
      expect(Number.isNaN(ratio)).toBe(false);
      expect(ratio).toBeGreaterThanOrEqual(4.5);
    });
  }
});

/** Тело правила верхнего уровня по точному селектору. */
function ruleBody(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(css);
  if (!match) throw new Error(`нет правила ${selector}`);
  return match[1] ?? '';
}

describe('ссылки и тихие заголовки в styles.css', () => {
  it('текстовая ссылка по умолчанию — цвет действия и подчёркивание', () => {
    const rule = ruleBody(CSS, 'a');
    expect(rule).toContain('var(--action)');
    expect(rule).toMatch(/text-decoration:[^;]*underline/);
  });

  it('заголовок списка — чернила без подчёркивания в покое', () => {
    const rule = ruleBody(CSS, '.title');
    expect(rule).toContain('var(--ink)');
    expect(rule).toMatch(/text-decoration:\s*none/);
  });

  it('логотип не выглядит ссылкой', () => {
    const rule = ruleBody(CSS, '.logo-link');
    expect(rule).toContain('var(--ink)');
    expect(rule).not.toContain('var(--action)');
    expect(rule).toMatch(/text-decoration:\s*none/);
  });
});

describe('переключатель темы в styles.css', () => {
  it('data-theme переопределяет системную схему', () => {
    expect(ruleBody(CSS, ':root[data-theme="light"]')).toMatch(/color-scheme:\s*light;/);
    expect(ruleBody(CSS, ':root[data-theme="dark"]')).toMatch(/color-scheme:\s*dark;/);
    expect(CSS).not.toContain('prefers-color-scheme');
  });
});
