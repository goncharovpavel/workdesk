import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

/**
 * Локальные фикстуры для сквозного прогона: файлы test-fixtures/*.html на 127.0.0.1:<port>.
 * В Firefox они открываются по имени `fixtures.test` (prefs `network.dns.localDomains`): хосты плагина
 * `http://127.0.0.1/*` и `http://localhost/*` на такой адрес не распространяются, и доступ без жеста проверяем честно.
 */
const FIXTURES_DIR = fileURLToPath(new URL('../../test-fixtures/', import.meta.url));
export const FIXTURE_HOST = 'fixtures.test';

export type Fixtures = { origin: string; url(name: string): string; close(): Promise<void> };

/** Слово, которое есть только в версии `n` страницы `mutable.html`. */
export const MUTABLE_WORDS = ['zebrafoxtrot', 'quokkamarimba', 'narwhalbanjo', 'axolotlcello', 'pangolinflute'];
const MUTABLE_COLORS = ['#1e88e5', '#43a047', '#fb8c00', '#8e24aa', '#e53935'];

/** `mutable.html`: при каждой загрузке — новая версия текста и цвета (для «Обновить закладку»). */
function mutablePage(n: number): string {
  const word = MUTABLE_WORDS[(n - 1) % MUTABLE_WORDS.length]!;
  const color = MUTABLE_COLORS[(n - 1) % MUTABLE_COLORS.length]!;
  const para = (i: number) =>
    `<p>Версия ${n}, абзац ${i}. Эта страница меняется при каждой загрузке: сейчас в ней слово ${word}, которого нет в других версиях. Текст нужен, чтобы проверить обновление закладки целиком.</p>`;
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>Изменчивая страница, версия ${n}</title>
<meta name="description" content="Описание версии ${n}: ${word}"></head>
<body style="margin:0;background:${color}"><main style="background:${color};color:#fff;min-height:100vh;padding:40px;font:20px/1.5 sans-serif">
<article><h1>Изменчивая страница, версия ${n}</h1>${[1, 2, 3, 4].map(para).join('')}</article></main></body></html>`;
}

export async function startFixtures(port: number): Promise<Fixtures> {
  const cover = await sharp({ create: { width: 400, height: 200, channels: 3, background: { r: 20, g: 120, b: 200 } } }).png().toBuffer();
  let mutableVersion = 0;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const send = (status: number, type: string, body: Buffer | string): void => {
      res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
      res.end(body);
    };
    if (url.pathname === '/img/cover.png') return send(200, 'image/png', cover);
    if (url.pathname === '/mutable.html') return send(200, 'text/html; charset=utf-8', mutablePage(++mutableVersion));
    const m = /^\/([a-z-]+\.html)$/.exec(url.pathname);
    if (m?.[1]) {
      const file = path.join(FIXTURES_DIR, m[1]);
      if (fs.existsSync(file)) return send(200, 'text/html; charset=utf-8', fs.readFileSync(file));
    }
    send(404, 'text/plain', 'not found');
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve());
  });
  const origin = `http://${FIXTURE_HOST}:${port}`;
  return {
    origin,
    url: (name) => `${origin}/${name}`,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
