import { request } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { renderCheckResult, renderSearch } from '../src/cli/render.js';
import { isSameSite } from '../src/core/scout.js';
import { reddit } from '../src/deals/reddit.js';
import { parseRedditListing } from '../src/deals/index.js';
import { MemoryCache } from '../src/http/cache.js';
import { HttpClient } from '../src/http/client.js';
import { HttpError } from '../src/http/errors.js';
import { collapseWhitespace, stripControlChars } from '../src/util/text.js';
import { startServer, type RunningServer } from '../src/web/server.js';
import { fixtureHttp, makeScout } from './helpers.js';

describe('scraped text cannot inject terminal escapes', () => {
  it('strips control and bidi characters', () => {
    expect(stripControlChars('ok\u001b[2J\u001b]8;;http://evil\u0007x‮')).toBe('ok[2J]8;;http://evilx');
    expect(collapseWhitespace(' a\u0000 \t b ')).toBe('a b');
  });

  it('keeps ESC sequences out of rendered CLI output', async () => {
    const { scout } = makeScout();
    const result = await scout.search('Sony WH-1000XM5', { stores: ['newegg'], deals: false, persist: false });
    result.listings[0].title = 'Sony WH-1000XM5 \u001b[2J\u001b]0;pwned\u0007';
    result.listings[0].promos = ['\u001b[31mred\u001b[0m'];
    const out = renderSearch(result);
    // Only picocolors' own SGR codes may appear; no clear-screen / OSC sequences from data.
    expect(out).not.toContain('\u001b[2J');
    expect(out).not.toContain('\u001b]0;');
  });
});

describe('secrets stay out of caches and logs', () => {
  it('never caches the Reddit OAuth token or authenticated responses', async () => {
    const cache = new MemoryCache();
    const { http, requests } = fixtureHttp({
      cache,
      routes: [{ match: 'reddit\\.com/api/v1/access_token', file: 'deals/reddit/token.json' }],
    });
    const env = { REDDIT_CLIENT_ID: 'unique-id-for-memo-test', REDDIT_CLIENT_SECRET: 's' };
    await reddit.search('Sony WH-1000XM5', { http, env });
    await reddit.search('Sony WH-1000XM5', { http, env });
    expect(cache.size).toBe(0);
    expect(requests.filter((u) => u.includes('access_token'))).toHaveLength(1); // memoised in memory
    expect(requests.filter((u) => u.startsWith('https://oauth.reddit.com/'))).toHaveLength(2);
  });

  it('does not print the ntfy topic in check output (CI logs may be public)', async () => {
    const { scout, db } = makeScout();
    const item = db.upsertWatch({ query: 'Sony WH-1000XM5', targetPrice: 300, ntfyTopic: 'secret-topic-123' });
    const line = renderCheckResult({ item, best: null, hit: true, newCodes: [], notified: true, topic: 'secret-topic-123' });
    expect(line).not.toContain('secret-topic-123');
    void scout;
  });
});

describe('outbound request safety', () => {
  it('only lets --deep follow links on the store\'s own site', async () => {
    expect(isSameSite('https://www.newegg.com/p/1', 'https://www.newegg.com')).toBe(true);
    expect(isSameSite('https://promotions.newegg.com/x', 'https://www.newegg.com')).toBe(true);
    expect(isSameSite('https://newegg.com.evil.example/x', 'https://www.newegg.com')).toBe(false);
    expect(isSameSite('http://192.168.1.1/admin', 'https://www.newegg.com')).toBe(false);
    expect(isSameSite('file:///etc/passwd', 'https://www.newegg.com')).toBe(false);

    const { http, requests } = fixtureHttp({ routes: [{ match: 'newegg\\.com/p/pl', file: 'stores/newegg/search-offsite-link.html' }] });
    const { scout } = makeScout({ http });
    await scout.search('Sony WH-1000XM5', { stores: ['newegg'], deals: false, deep: true, persist: false });
    expect(requests.some((u) => u.includes('192.168.1.1'))).toBe(false);
  });

  it('caps response bodies', async () => {
    const big = 'x'.repeat(2048);
    const declared = new HttpClient({ fetchImpl: (async () => new Response(big, { headers: { 'content-length': '2048' } })) as unknown as typeof fetch, maxBodyBytes: 1024, minIntervalMs: 0, respectRobots: false });
    await expect(declared.get('https://shop.test/a')).rejects.toThrow(/too large/);
    const streamed = new HttpClient({
      fetchImpl: (async () => new Response(new Blob([big]).stream())) as unknown as typeof fetch,
      maxBodyBytes: 1024,
      minIntervalMs: 0,
      respectRobots: false,
    });
    await expect(streamed.get('https://shop.test/b')).rejects.toBeInstanceOf(HttpError);
    const ok = new HttpClient({ fetchImpl: (async () => new Response('small')) as unknown as typeof fetch, maxBodyBytes: 1024, minIntervalMs: 0, respectRobots: false });
    await expect(ok.get('https://shop.test/c')).resolves.toMatchObject({ body: 'small' });
  });

  it('keeps Reddit post links on reddit.com', () => {
    const posts = parseRedditListing({
      data: { children: [{ data: { title: 'Sony WH-1000XM5 $1', permalink: '//evil.example/r/x', created_utc: 1 } }] },
    });
    expect(new URL(posts[0].url).hostname).toBe('www.reddit.com');
  });
});

describe('dashboard server hardening', () => {
  let server: RunningServer;
  beforeAll(async () => {
    server = await startServer({ scout: makeScout().scout, port: 0 });
  });
  afterAll(() => server.close());

  const raw = (path: string, headers: Record<string, string> = {}) =>
    new Promise<number>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port: server.port, path, headers: { host: `localhost:${server.port}`, ...headers } }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode ?? 0));
      });
      req.on('error', reject);
      req.end();
    });

  it('rejects API calls initiated by other sites or other localhost ports', async () => {
    expect(await raw('/api/meta', { 'sec-fetch-site': 'cross-site' })).toBe(403);
    expect(await raw('/api/search/stream?q=sony', { 'sec-fetch-site': 'same-site' })).toBe(403);
    expect(await raw('/api/meta', { 'sec-fetch-site': 'same-origin' })).toBe(200);
    expect(await raw('/api/meta')).toBe(200); // non-browser clients (curl) send no Sec-Fetch-Site
    expect(await raw('/', { 'sec-fetch-site': 'cross-site' })).toBe(200); // static page itself is fine
  });

  it('answers malformed paths with 400 instead of crashing', async () => {
    expect(await raw('/%E0%A4%A')).toBe(400);
    expect(await raw('/index.html%00.js')).toBe(400);
  });
});
