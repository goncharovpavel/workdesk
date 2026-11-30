import type { Server } from 'node:http';
import { serve } from '@hono/node-server';
import { createApp, type AppDeps } from './app';

export type RunningServer = { port: number; address: string; close(): Promise<void> };

export function startServer(deps: AppDeps): Promise<RunningServer> {
  const app = createApp(deps);
  return new Promise((resolve, reject) => {
    const server = serve(
      { fetch: app.fetch, hostname: '127.0.0.1', port: deps.config.port },
      (info) => {
        server.off('error', reject);
        resolve({
          port: info.port,
          address: info.address,
          close: () =>
            new Promise<void>((done, fail) => {
              (server as Server).close((err) => (err ? fail(err) : done()));
              (server as Server).closeAllConnections();
            }),
        });
      },
    );
    server.once('error', reject);
  });
}
