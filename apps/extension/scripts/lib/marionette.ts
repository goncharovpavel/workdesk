import net from 'node:net';

/**
 * Минимальный клиент Marionette (протокол 3): `<длина>:<JSON>`.
 * Команда — `[0, id, имя, параметры]`, ответ — `[1, id, ошибка | null, результат]`.
 */
export class Marionette {
  private socket: net.Socket | null = null;
  private buffer = Buffer.alloc(0);
  private nextId = 1;
  private pending = new Map<number, { resolve(value: unknown): void; reject(err: Error): void; name: string }>();
  private helloWaiter: ((value: unknown) => void) | null = null;

  async connect(port: number, timeoutMs = 60_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      try {
        await this.tryConnect(port);
        return;
      } catch (err) {
        if (Date.now() > deadline) throw new Error(`Marionette на порту ${port} не ответил: ${(err as Error).message}`);
        await new Promise((r) => setTimeout(r, 500));
      }
    }
  }

  private tryConnect(port: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const socket = net.connect({ host: '127.0.0.1', port });
      const fail = (err: Error): void => {
        socket.destroy();
        reject(err);
      };
      socket.once('error', fail);
      socket.on('data', (chunk) => this.onData(chunk));
      const timer = setTimeout(() => fail(new Error('нет приветствия')), 5000);
      this.helloWaiter = () => {
        clearTimeout(timer);
        socket.off('error', fail);
        socket.on('error', (err) => this.failAll(err));
        socket.on('close', () => this.failAll(new Error('соединение Marionette закрыто')));
        this.socket = socket;
        resolve();
      };
    });
  }

  private failAll(err: Error): void {
    for (const [, p] of this.pending) p.reject(err);
    this.pending.clear();
  }

  private onData(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      const colon = this.buffer.indexOf(0x3a);
      if (colon < 0) return;
      const length = Number(this.buffer.subarray(0, colon).toString('ascii'));
      if (this.buffer.length < colon + 1 + length) return;
      const body = this.buffer.subarray(colon + 1, colon + 1 + length).toString('utf8');
      this.buffer = this.buffer.subarray(colon + 1 + length);
      const message = JSON.parse(body) as unknown;
      if (!Array.isArray(message)) {
        this.helloWaiter?.(message);
        this.helloWaiter = null;
        continue;
      }
      const [, id, error, result] = message as [number, number, { error: string; message: string } | null, unknown];
      const waiter = this.pending.get(id);
      if (!waiter) continue;
      this.pending.delete(id);
      if (error) waiter.reject(new Error(`${waiter.name}: ${error.error}: ${error.message}`));
      else waiter.resolve(result);
    }
  }

  send<T = unknown>(name: string, params: Record<string, unknown> = {}, timeoutMs = 90_000): Promise<T> {
    const socket = this.socket;
    if (!socket) return Promise.reject(new Error('Marionette не подключён'));
    const id = this.nextId++;
    const payload = Buffer.from(JSON.stringify([0, id, name, params]), 'utf8');
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${name}: таймаут ${timeoutMs} мс`));
      }, timeoutMs);
      this.pending.set(id, {
        name,
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v as T);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      socket.write(`${payload.length}:`);
      socket.write(payload);
    });
  }

  newSession(): Promise<{ sessionId: string; capabilities: { browserVersion?: string } }> {
    return this.send('WebDriver:NewSession', { capabilities: { alwaysMatch: { acceptInsecureCerts: true } } });
  }

  setContext(value: 'chrome' | 'content'): Promise<unknown> {
    return this.send('Marionette:SetContext', { value });
  }

  /** Тело функции; `arguments` — `args`. Возвращённый Promise дожидается. */
  async execute<T = unknown>(script: string, args: unknown[] = [], timeoutMs?: number): Promise<T> {
    const res = await this.send<{ value: T }>('WebDriver:ExecuteScript', { script, args }, timeoutMs);
    return res.value;
  }

  async installTemporaryAddon(path: string): Promise<string> {
    const res = await this.send<{ value: string }>('Addon:Install', { path, temporary: true });
    return res.value;
  }

  navigate(url: string): Promise<unknown> {
    return this.send('WebDriver:Navigate', { url });
  }

  /** PNG видимой части текущей вкладки (контекст content), base64. */
  async screenshot(): Promise<string> {
    const res = await this.send<{ value: string }>('WebDriver:TakeScreenshot', { full: false, hash: false });
    return res.value;
  }

  close(): void {
    this.socket?.destroy();
    this.socket = null;
  }
}
