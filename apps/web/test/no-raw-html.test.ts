import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)]));
}

describe('интерфейс без сырого HTML', () => {
  it('в apps/web/src нет innerHTML и dangerouslySetInnerHTML', () => {
    const all = files(SRC);
    expect(all.length).toBeGreaterThan(5);
    for (const file of all) {
      const text = fs.readFileSync(file, 'utf8');
      expect(text, file).not.toMatch(/innerHTML|dangerouslySetInnerHTML|outerHTML|insertAdjacentHTML|document\.write/);
    }
  });
});
