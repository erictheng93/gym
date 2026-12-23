import { describe, it, expect, vi } from 'vitest';
import { createServer, get } from 'node:http';
import type { AddressInfo } from 'node:net';

const closed: string[] = [];
vi.mock('../src/db/index.js', async importOriginal => ({
  ...await importOriginal<typeof import('../src/db/index.js')>(),
  closeDb: async () => { closed.push('db'); },
}));
vi.mock('../src/services/pdf.js', async importOriginal => ({
  ...await importOriginal<typeof import('../src/services/pdf.js')>(),
  closeBrowser: async () => { closed.push('browser'); },
}));

const { shutdown } = await import('../src/app.js');

describe('graceful shutdown', () => {
  it('cuts long-lived connections after the grace period, then closes the browser and the pool', async () => {
    const server = createServer((_, res) => { res.writeHead(200); res.write('data: open'); });
    await new Promise<void>(resolve => server.listen(0, resolve));
    const cut = new Promise<void>(resolve => {
      get(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, res => res.on('error', () => {}).on('close', () => resolve()).resume());
    });
    await new Promise<void>(resolve => server.once('request', () => resolve()));

    const started = Date.now();
    await shutdown(server, 200);
    await cut;

    expect(Date.now() - started).toBeGreaterThanOrEqual(180);
    expect(server.listening).toBe(false);
    expect(closed).toEqual(['browser', 'db']);
  });
});
