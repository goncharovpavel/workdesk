import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TOKEN_HEADER } from '@workdesk/shared';
import type { Config } from '../src/config';
import { openDb } from '../src/db';
import { startServer } from '../src/server';

const TOKEN = 'server-test-token-0123456789-server-test-0';

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as net.AddressInfo;
      probe.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

let tmp: string;
let db: Database.Database;
let server: Awaited<ReturnType<typeof startServer>>;
let port: number;

beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'workdesk-'));
  const webDistDir = path.join(tmp, 'dist');
  fs.mkdirSync(webDistDir);
  fs.writeFileSync(path.join(webDistDir, 'index.html'), '<p>stub</p>');
  db = openDb(path.join(tmp, 'workdesk.db'));
  port = await freePort();
  const config: Config = {
    port,
    dataDir: tmp,
    token: TOKEN,
    ai: {
      processing: { baseUrl: '', apiKey: '', model: '' },
      answers: { baseUrl: '', apiKey: '', model: '' },
    },
  };
  server = await startServer({ config, db, webDistDir });
});

afterAll(async () => {
  await server?.close();
  db?.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('startServer', () => {
  it('слушает только 127.0.0.1 на заданном порту', () => {
    expect(server.address).toBe('127.0.0.1');
    expect(server.port).toBe(port);
  });

  it('/api/capture/ping с токеном -> 200; /api/health same-origin -> schemaVersion 6', async () => {
    const ping = await fetch(`http://127.0.0.1:${port}/api/capture/ping`, {
      headers: { [TOKEN_HEADER]: TOKEN },
    });
    expect(ping.status).toBe(200);
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, {
      headers: { 'sec-fetch-site': 'same-origin' },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, schemaVersion: 10 });
  });

  it('/api/health без токена -> 403', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`);
    expect(res.status).toBe(403);
  });

  it('чужой Host -> 403 (fetch не даёт подменить Host, поэтому node:http)', async () => {
    const status = await new Promise<number>((resolve, reject) => {
      const req = http.request(
        { host: '127.0.0.1', port, path: '/', headers: { host: `evil.example:${port}` } },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.once('error', reject);
      req.end();
    });
    expect(status).toBe(403);
  });

  it('страница интерфейса отдаётся', async () => {
    const res = await fetch(`http://localhost:${port}/`);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('<p>stub</p>');
  });
});
