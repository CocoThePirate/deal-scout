import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { MemoryCache } from '../src/http/cache.js';
import { detectBlock, HttpClient, redactUrl } from '../src/http/client.js';
import { BlockedError, HttpError, RobotsDisallowedError, describeError } from '../src/http/errors.js';
import { HostThrottle } from '../src/http/throttle.js';
import { FIXTURES } from './helpers.js';

type Scripted = { status?: number; body?: string; headers?: Record<string, string> } | Error;

function scriptedFetch(script: Record<string, Scripted[]>) {
  const calls: Array<{ url: string; headers: Record<string, string> }> = [];
  const impl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
    const key = Object.keys(script).find((k) => url.includes(k));
    const queue = key ? script[key] : undefined;
    const next = queue && (queue.length > 1 ? queue.shift()! : queue[0]);
    if (!next) return new Response('', { status: 404 });
    if (next instanceof Error) throw next;
    return new Response(next.body ?? 'ok', { status: next.status ?? 200, headers: next.headers });
  });
  return { impl: impl as unknown as typeof fetch, calls };
}

const block = (name: string) => readFileSync(join(FIXTURES, 'blocks', name), 'utf8');

function client(fetchImpl: typeof fetch, extra: Partial<ConstructorParameters<typeof HttpClient>[0]> = {}) {
  const sleeps: number[] = [];
  const http = new HttpClient({
    fetchImpl,
    minIntervalMs: 0,
    jitterMs: 0,
    respectRobots: false,
    random: () => 0,
    sleep: async (ms) => void sleeps.push(ms),
    ...extra,
  });
  return { http, sleeps };
}

describe('HttpClient caching', () => {
  it('serves repeat requests from cache and honours fresh', async () => {
    const { impl, calls } = scriptedFetch({ 'shop.test': [{ body: '<html>one</html>' }] });
    const { http } = client(impl);
    const a = await http.get('https://shop.test/s?q=x');
    const b = await http.get('https://shop.test/s?q=x');
    expect(a.fromCache).toBe(false);
    expect(b.fromCache).toBe(true);
    expect(b.body).toBe('<html>one</html>');
    expect(calls).toHaveLength(1);
    await http.get('https://shop.test/s?q=x', { fresh: true });
    expect(calls).toHaveLength(2);
  });

  it('expires cache entries after the TTL', async () => {
    let now = 1_000;
    const cache = new MemoryCache(() => now);
    const { impl, calls } = scriptedFetch({ 'shop.test': [{ body: 'x' }] });
    const { http } = client(impl, { cache, cacheTtlMs: 500 });
    await http.get('https://shop.test/a');
    now += 400;
    await http.get('https://shop.test/a');
    now += 200;
    await http.get('https://shop.test/a');
    expect(calls).toHaveLength(2);
  });
});

describe('HttpClient retries & backoff', () => {
  it('retries 503 with exponential backoff, then succeeds', async () => {
    const { impl, calls } = scriptedFetch({ 'shop.test': [{ status: 503, body: 'busy' }, { status: 502 }, { body: 'finally' }] });
    const { http, sleeps } = client(impl, { backoffMs: 100, maxRetries: 2 });
    const res = await http.get('https://shop.test/x');
    expect(res.body).toBe('finally');
    expect(calls).toHaveLength(3);
    expect(sleeps).toEqual([100, 200]);
  });

  it('honours Retry-After on 429', async () => {
    const { impl } = scriptedFetch({ 'shop.test': [{ status: 429, headers: { 'retry-after': '3' } }, { body: 'ok' }] });
    const { http, sleeps } = client(impl, { backoffMs: 100 });
    await http.get('https://shop.test/x');
    expect(sleeps).toEqual([3000]);
  });

  it('refuses to wait for an excessive Retry-After', async () => {
    const { impl, calls } = scriptedFetch({ 'shop.test': [{ status: 429, headers: { 'retry-after': '3600' } }] });
    const { http } = client(impl);
    await expect(http.get('https://shop.test/x')).rejects.toThrow(/Retry-After/);
    expect(calls).toHaveLength(1);
  });

  it('gives up after maxRetries with an HttpError', async () => {
    const { impl, calls } = scriptedFetch({ 'shop.test': [{ status: 500 }] });
    const { http } = client(impl, { maxRetries: 2 });
    await expect(http.get('https://shop.test/x')).rejects.toBeInstanceOf(HttpError);
    expect(calls).toHaveLength(3);
  });

  it('does not retry a 404', async () => {
    const { impl, calls } = scriptedFetch({ 'shop.test': [{ status: 404 }] });
    const { http } = client(impl);
    await expect(http.get('https://shop.test/x')).rejects.toMatchObject({ status: 404 });
    expect(calls).toHaveLength(1);
  });

  it('retries network errors and reports them', async () => {
    const { impl, calls } = scriptedFetch({ 'shop.test': [new TypeError('fetch failed')] });
    const { http } = client(impl, { maxRetries: 1 });
    const err = await http.get('https://shop.test/x').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect(describeError(err).message).toMatch(/fetch failed/);
    expect(calls).toHaveLength(2);
  });
});

describe('bot-wall detection', () => {
  it.each([
    ['cloudflare.html', 403, 'Cloudflare challenge'],
    ['akamai.html', 200, 'Akamai bot manager'],
    ['amazon-captcha.html', 200, 'Amazon captcha'],
  ])('%s → BlockedError (%s)', async (file, status, reason) => {
    const { impl, calls } = scriptedFetch({ 'shop.test': [{ status, body: block(file) }] });
    const { http } = client(impl);
    const err = await http.get('https://shop.test/s').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BlockedError);
    expect((err as BlockedError).reason).toBe(reason);
    expect(calls).toHaveLength(1); // never retried
    // and never cached
    await http.get('https://shop.test/s').catch(() => {});
    expect(calls).toHaveLength(2);
  });

  it('flags plain 403s, ignores normal pages', () => {
    expect(detectBlock(403, '<html>nope</html>')).toMatch(/403/);
    expect(detectBlock(200, '<html><body>Sony WH-1000XM5 $328</body></html>')).toBeNull();
    // A big, real page mentioning recaptcha in a login widget is not a block.
    expect(detectBlock(200, `<html>${'x'.repeat(70_000)}<div class="g-recaptcha"></div></html>`)).toBeNull();
  });

  it('does not apply block heuristics to official API JSON', async () => {
    const { impl } = scriptedFetch({ 'api.test': [{ body: '{"note":"Just a moment... captcha"}' }] });
    const { http } = client(impl);
    await expect(http.getJson('https://api.test/v1')).resolves.toEqual({ note: 'Just a moment... captcha' });
  });
});

describe('robots.txt enforcement', () => {
  it('refuses disallowed pages without requesting them, but allows APIs', async () => {
    const { impl, calls } = scriptedFetch({
      'shop.test/robots.txt': [{ body: 'User-agent: *\nDisallow: /search' }],
      'shop.test/search': [{ body: 'results' }],
      'shop.test/api': [{ body: '{}' }],
      'shop.test/product': [{ body: 'product' }],
    });
    const { http } = client(impl, { respectRobots: true });
    const err = await http.get('https://shop.test/search?q=x').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RobotsDisallowedError);
    expect(describeError(err).status).toBe('robots');
    expect(calls.some((c) => c.url.includes('/search'))).toBe(false);
    await expect(http.get('https://shop.test/product/1')).resolves.toMatchObject({ body: 'product' });
    await expect(http.get('https://shop.test/api/x', { kind: 'api' })).resolves.toMatchObject({ body: '{}' });
    expect(calls.filter((c) => c.url.endsWith('/robots.txt'))).toHaveLength(1);
  });
});

describe('user agents, throttling, redaction', () => {
    it('leaves user-agent to the TLS transport by default and respects a fixed one', async () => {
    const { impl, calls } = scriptedFetch({ 'shop.test': [{ body: 'x' }] });
    const { http } = client(impl, { cacheTtlMs: 0 });
    await http.get('https://shop.test/1');
    await http.get('https://shop.test/2');
    expect(calls[0].headers['user-agent']).toBeUndefined();
    expect(calls[1].headers['user-agent']).toBeUndefined();

    const fixed = scriptedFetch({ 'shop.test': [{ body: 'x' }] });
    const c2 = client(fixed.impl, { userAgent: 'deal-scout-test/1.0', cacheTtlMs: 0 }).http;
    await c2.get('https://shop.test/1');
    await c2.get('https://shop.test/2');
    expect(new Set(fixed.calls.map((c) => c.headers['user-agent']))).toEqual(new Set(['deal-scout-test/1.0']));
  });


  it('spaces requests to the same host but not across hosts', async () => {
    let now = 0;
    const waits: number[] = [];
    const t = new HostThrottle({ minIntervalMs: 1000, now: () => now, sleep: async (ms) => void waits.push(ms) });
    await Promise.all([t.acquire('a.test'), t.acquire('a.test'), t.acquire('a.test'), t.acquire('b.test')]);
    expect(waits).toEqual([1000, 2000]);
    now = 10_000;
    expect(await t.acquire('a.test')).toBe(0);
  });

  it('redacts credentials from URLs', () => {
    expect(redactUrl('https://api.bestbuy.com/v1/products(search=x)?apiKey=SECRET&format=json')).toContain('apiKey=REDACTED');
    expect(redactUrl('https://x.test/?q=a&token=abc')).not.toContain('abc');
  });

  it('keeps API keys out of error messages', async () => {
    const { impl } = scriptedFetch({ 'api.test': [{ status: 400 }] });
    const { http } = client(impl);
    const err = (await http.get('https://api.test/v1?apiKey=SUPERSECRET', { kind: 'api' }).catch((e: unknown) => e)) as Error;
    expect(err.message).not.toContain('SUPERSECRET');
  });
});

