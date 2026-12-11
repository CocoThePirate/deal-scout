import { request } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer, type RunningServer } from '../src/web/server.js';
import { makeScout } from './helpers.js';

let server: RunningServer;
let base: string;

beforeAll(async () => {
  const { scout } = makeScout();
  server = await startServer({ scout, port: 0 });
  base = `http://127.0.0.1:${server.port}`;
});
afterAll(async () => {
  await server.close();
});

/** Raw request so we can send arbitrary Host headers / un-normalised paths. */
function raw(path: string, headers: Record<string, string> = {}, method = 'GET', body?: string) {
  return new Promise<{ status: number; body: string; headers: Record<string, unknown> }>((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: server.port, path, method, headers }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: data, headers: res.headers }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

const json = (body: unknown) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

describe('web dashboard server', () => {
  it('serves the dashboard with security headers', async () => {
    const res = await fetch(`${base}/`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/text\/html/);
    expect(res.headers.get('content-security-policy')).toContain("script-src 'self'");
    expect(await res.text()).toContain('deal-scout');
    const js = await fetch(`${base}/app.js`);
    expect(js.headers.get('content-type')).toMatch(/javascript/);
  });

  it('exposes metadata', async () => {
    const meta = await (await fetch(`${base}/api/meta`)).json();
    expect(meta.stores).toHaveLength(9);
    expect(meta.dealSources.map((d: { id: string }) => d.id)).toEqual(['slickdeals', 'reddit']);
  });

  it('runs a search over JSON', async () => {
    const r = await (await fetch(`${base}/api/search?q=${encodeURIComponent('Sony WH-1000XM5')}&stores=newegg,amazon&deals=0`)).json();
    expect(r.best).toMatchObject({ store: 'newegg', effectivePrice: 284.99 });
    expect(r.deals).toEqual([]);
  });

  it('streams search progress over Server-Sent Events', async () => {
    const res = await fetch(`${base}/api/search/stream?q=${encodeURIComponent('Sony WH-1000XM5')}&stores=newegg`);
    expect(res.headers.get('content-type')).toMatch(/text\/event-stream/);
    const text = await res.text();
    expect(text).toMatch(/^event: start\n/);
    expect(text).toContain('event: progress');
    const result = text.split('\n\n').find((chunk) => chunk.startsWith('event: result'))!;
    expect(JSON.parse(result.split('\ndata: ')[1]).best.store).toBe('newegg');
  });

  it('validates search input', async () => {
    expect((await fetch(`${base}/api/search?q=`)).status).toBe(400);
    expect((await fetch(`${base}/api/search?q=${'x'.repeat(201)}`)).status).toBe(400);
    const bad = await fetch(`${base}/api/search?q=sony&stores=nope`);
    expect(bad.status).toBe(400);
    expect((await bad.json()).error).toMatch(/Unknown store/);
  });

  it('manages the watchlist', async () => {
    const created = await fetch(`${base}/api/watchlist`, json({ query: 'Sony WH-1000XM5', targetPrice: 300, ntfyTopic: 'my-deals' }));
    expect(created.status).toBe(201);
    const item = await created.json();
    expect(item).toMatchObject({ query: 'Sony WH-1000XM5', targetPrice: 300, ntfyTopic: 'my-deals' });

    const list = await (await fetch(`${base}/api/watchlist`)).json();
    expect(list).toHaveLength(1);

    const check = await (await fetch(`${base}/api/watchlist/check`, json({ dryRun: true }))).json();
    expect(check[0]).toMatchObject({ hit: true, notified: false });

    const history = await (await fetch(`${base}/api/history?q=${encodeURIComponent('Sony WH-1000XM5')}`)).json();
    expect(history.target).toBe(300);

    const tracked = await (await fetch(`${base}/api/tracked`)).json();
    expect(tracked.watchlist).toHaveLength(1);

    expect((await fetch(`${base}/api/watchlist/${item.id}`, { method: 'DELETE' })).status).toBe(200);
    expect((await fetch(`${base}/api/watchlist/${item.id}`, { method: 'DELETE' })).status).toBe(404);
  });

  it('rejects invalid watchlist input', async () => {
    expect((await fetch(`${base}/api/watchlist`, json({ query: '', targetPrice: 5 }))).status).toBe(400);
    expect((await fetch(`${base}/api/watchlist`, json({ query: 'x', targetPrice: -1 }))).status).toBe(400);
    expect((await fetch(`${base}/api/watchlist`, json({ query: 'x', targetPrice: 5, ntfyTopic: 'bad topic!' }))).status).toBe(400);
    const notJson = await fetch(`${base}/api/watchlist`, { method: 'POST', body: 'query=x', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
    expect(notJson.status).toBe(415);
    const broken = await fetch(`${base}/api/watchlist`, { method: 'POST', body: '{nope', headers: { 'content-type': 'application/json' } });
    expect(broken.status).toBe(400);
  });

  it('blocks cross-origin writes, DNS rebinding and path traversal', async () => {
    const csrf = await fetch(`${base}/api/watchlist`, {
      ...json({ query: 'x', targetPrice: 5 }),
      headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
    });
    expect(csrf.status).toBe(403);

    const rebinding = await raw('/api/watchlist', { host: 'evil.example:3456' });
    expect(rebinding.status).toBe(421);

    const traversal = await raw('/../package.json', { host: `localhost:${server.port}` });
    expect([403, 404]).toContain(traversal.status);
    const encoded = await raw('/%2e%2e/%2e%2e/package.json', { host: `localhost:${server.port}` });
    expect([403, 404]).toContain(encoded.status);
    expect(encoded.body).not.toContain('"name": "deal-scout"');
  });

  it('returns 404 for unknown API routes and 405 for non-GET static requests', async () => {
    expect((await fetch(`${base}/api/nope`)).status).toBe(404);
    expect((await fetch(`${base}/index.html`, { method: 'POST' })).status).toBe(405);
  });
});
