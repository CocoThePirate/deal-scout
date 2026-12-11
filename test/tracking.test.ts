import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ALL_ADAPTERS } from '../src/adapters/index.js';
import { parseProductPage, storeForUrl } from '../src/core/tracking.js';
import { syncWatchFile } from '../src/core/watchlist.js';
import { startServer } from '../src/web/server.js';
import { isPrivateHost, normalizeTrackedUrl, urlIdentity } from '../src/util/url.js';
import { FIXTURES, fixtureHttp, makeScout } from './helpers.js';

const Q = 'Sony WH-1000XM5';
const TARGET = 'https://www.target.com/p/sony-wh-1000xm5-bluetooth-wireless-noise-canceling-headphones/-/A-86213535';
const WALMART = 'https://www.walmart.com/ip/Sony-WH-1000XM5-Wireless-Noise-Canceling-Headphones-Black/1755861939';
const BH = 'https://www.bhphotovideo.com/c/product/1702393-REG/sony_wh1000xm5_b_wh_1000xm5_wireless_noise_canceling_over_ear.html';
const read = (p: string) => readFileSync(join(FIXTURES, p), 'utf8');

describe('tracked URL validation', () => {
  it('accepts public product pages and strips fragments', () => {
    expect(normalizeTrackedUrl(` ${TARGET}#reviews `)).toBe(TARGET);
  });

  it.each([
    'ftp://example.com/x',
    'javascript:alert(1)',
    'not a url',
    'http://localhost:3456/api/meta',
    'http://127.0.0.1/admin',
    'http://192.168.1.1/',
    'http://10.0.0.5/',
    'http://172.20.1.1/',
    'http://169.254.169.254/latest/meta-data/',
    'http://[::1]/',
    'http://router/',
    'http://nas.local/',
    'https://user:pass@shop.example.com/p/1',
  ])('rejects %s', (url) => expect(() => normalizeTrackedUrl(url)).toThrow());

  it('classifies hosts', () => {
    expect(isPrivateHost('www.walmart.com')).toBe(false);
    expect(isPrivateHost('8.8.8.8')).toBe(false);
    expect(isPrivateHost('100.64.0.1')).toBe(true); // CGNAT
    expect(isPrivateHost('fd00::1')).toBe(true);
  });

  it('compares product URLs by identity', () => {
    expect(urlIdentity('https://www.amazon.com/Sony-WH/dp/B09XS7JWHH/ref=sr_1_1?k=x')).toBe(urlIdentity('https://amazon.com/dp/B09XS7JWHH'));
    expect(urlIdentity(`${TARGET}?preselect=1`)).toBe(urlIdentity(`${TARGET}/`));
  });
});

describe('product page parsing', () => {
  it('maps URLs to known stores or their hostname', () => {
    expect(storeForUrl(TARGET, ALL_ADAPTERS)).toMatchObject({ id: 'target', name: 'Target' });
    expect(storeForUrl('https://shop.example.com/products/x', ALL_ADAPTERS)).toMatchObject({ id: 'shop.example.com', name: 'shop.example.com' });
  });

  it('reads JSON-LD (Target)', () => {
    const l = parseProductPage(read('stores/target/product-sony-wh-1000xm5.html'), TARGET, storeForUrl(TARGET, ALL_ADAPTERS))!;
    expect(l).toMatchObject({ store: 'target', price: 324.99, originalPrice: 399.99, inStock: true, condition: 'new', tracked: true, url: TARGET, source: 'json-ld' });
  });

  it('reads embedded Next.js data when there is no JSON-LD (Walmart)', () => {
    const l = parseProductPage(read('stores/walmart/product-sony-wh-1000xm5.html'), WALMART, storeForUrl(WALMART, ALL_ADAPTERS))!;
    expect(l).toMatchObject({ store: 'walmart', price: 309, originalPrice: 399.99, inStock: true, source: 'embedded-json' });
  });

  it('picks the JSON-LD product matching the page, not related items (B&H)', () => {
    const l = parseProductPage(read('stores/bhphoto/product-sony-wh-1000xm5.html'), BH, storeForUrl(BH, ALL_ADAPTERS))!;
    expect(l).toMatchObject({ price: 328, sku: 'SOWH1000XM5B' });
    expect(l.title).toContain('WH-1000XM5');
  });

  it('falls back to Open Graph product meta tags, and returns null without a price', () => {
    const url = 'https://shop.example.com/products/xm5';
    const store = storeForUrl(url, ALL_ADAPTERS);
    expect(parseProductPage(read('stores/misc/meta-only-product.html'), url, store)).toMatchObject({
      title: 'Sony WH-1000XM5 Wireless Headphones (Black)',
      price: 299,
      inStock: true,
      condition: 'new',
      source: 'html',
    });
    expect(parseProductPage(read('stores/misc/no-price.html'), url, store)).toBeNull();
  });
});

describe('tracked pages in the search pipeline', () => {
  it('adds pinned pages, replaces the same product from search, and reports each page', async () => {
    const { scout, db } = makeScout();
    db.addTrackedUrl(Q, TARGET); // also appears on Target's search page at $329.99
    db.addTrackedUrl(Q, WALMART);
    db.addTrackedUrl(Q, 'https://shop.example.com/blog/best-headphones'); // no price

    const r = await scout.search(Q, { deals: false });
    const target = r.listings.filter((l) => l.store === 'target' && urlIdentity(l.url) === urlIdentity(TARGET));
    expect(target).toHaveLength(1);
    expect(target[0]).toMatchObject({ tracked: true, price: 324.99 });
    expect(r.listings.find((l) => l.url === WALMART)).toMatchObject({ tracked: true, effectivePrice: 309 });
    expect(r.tracked.map((t) => [t.name, t.status])).toEqual([
      ['Target page', 'ok'],
      ['Walmart page', 'ok'],
      ['shop.example.com page', 'empty'],
    ]);
    expect(r.tracked[2].message).toMatch(/no price/);
    // Status is remembered for `track list` / the dashboard.
    expect(db.listTrackedUrls(Q).map((t) => [t.lastStatus, t.lastPrice])).toEqual([
      ['ok', 324.99],
      ['ok', 309],
      ['empty', null],
    ]);
  });

  it('trusts pinned pages even when the title would not pass the matcher', async () => {
    const { scout, db } = makeScout();
    db.addTrackedUrl('XM5 for my partner', 'https://shop.example.com/products/xm5');
    const r = await scout.search('XM5 for my partner', { deals: false });
    expect(r.best).toMatchObject({ store: 'shop.example.com', tracked: true, price: 299 });
  });

  it('respects --stores and tracked: false', async () => {
    const { scout, db } = makeScout();
    db.addTrackedUrl(Q, TARGET);
    db.addTrackedUrl(Q, WALMART);
    expect((await scout.search(Q, { stores: ['walmart'], deals: false })).tracked.map((t) => t.name)).toEqual(['Walmart page']);
    expect((await scout.search(Q, { deals: false, tracked: false })).tracked).toEqual([]);
  });

  it('still enforces robots.txt on tracked pages (product pages allowed, search disallowed)', async () => {
    const { http, requests } = fixtureHttp({
      respectRobots: true,
      routes: [
        { match: 'www\\.target\\.com/robots\\.txt', file: 'robots/target.txt' },
        { match: 'www\\.walmart\\.com/robots\\.txt', file: 'robots/walmart.txt' },
      ],
    });
    const { scout, db } = makeScout({ http });
    db.addTrackedUrl(Q, TARGET);
    db.addTrackedUrl(Q, 'https://www.walmart.com/search?q=sony+wh-1000xm5'); // a search URL pasted as a "product page"
    const r = await scout.search(Q, { stores: ['target', 'walmart'], deals: false });
    const status = Object.fromEntries([...r.stores, ...r.tracked].map((s) => [s.name, s.status]));
    expect(status).toMatchObject({ Target: 'robots', Walmart: 'robots', 'Target page': 'ok', 'Walmart page': 'robots' });
    expect(r.best).toMatchObject({ store: 'target', tracked: true });
    expect(requests.some((u) => u.includes('walmart.com/search'))).toBe(false);
  });

  it('is included in watchlist checks via watchlist.json "urls"', () => {
    const dir = mkdtempSync(join(tmpdir(), 'deal-scout-urls-'));
    try {
      const file = join(dir, 'watchlist.json');
      writeFileSync(file, JSON.stringify({ items: [{ query: Q, target: 300, urls: [TARGET, `${WALMART}#reviews`] }] }));
      const { db } = makeScout();
      expect(syncWatchFile(db, file)).toMatchObject({ synced: 1, urls: 2 });
      syncWatchFile(db, file); // idempotent
      expect(db.listTrackedUrls(Q).map((t) => t.url)).toEqual([TARGET, WALMART]);
      writeFileSync(file, JSON.stringify({ items: [{ query: Q, target: 300, urls: ['http://192.168.0.1/'] }] }));
      expect(() => syncWatchFile(db, file)).toThrow(/local\/private/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('tracked pages API', () => {
  it('adds, lists and removes pages with validation', async () => {
    const { scout } = makeScout();
    const server = await startServer({ scout, port: 0 });
    const base = `http://127.0.0.1:${server.port}`;
    const post = (path: string, body: unknown) =>
      fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    try {
      const created = await post('/api/watchlist', { query: Q, targetPrice: 300, urls: [TARGET] });
      expect((await created.json()).trackedUrls.map((t: { url: string }) => t.url)).toEqual([TARGET]);
      expect((await post('/api/watchlist', { query: Q, targetPrice: 300, urls: ['http://localhost/x'] })).status).toBe(400);
      expect((await post('/api/watchlist', { query: Q, targetPrice: 300, urls: 'nope' })).status).toBe(400);

      const added = await post('/api/tracked-urls', { query: Q, url: WALMART });
      expect(added.status).toBe(201);
      const { id } = await added.json();
      expect((await post('/api/tracked-urls', { query: Q, url: 'http://169.254.169.254/' })).status).toBe(400);

      const list = await (await fetch(`${base}/api/watchlist`)).json();
      expect(list[0].trackedUrls).toHaveLength(2);
      expect(await (await fetch(`${base}/api/tracked-urls?q=${encodeURIComponent(Q)}`)).json()).toHaveLength(2);

      expect((await fetch(`${base}/api/tracked-urls/${id}`, { method: 'DELETE' })).status).toBe(200);
      expect((await fetch(`${base}/api/tracked-urls/${id}`, { method: 'DELETE' })).status).toBe(404);

      // The SSE start event announces tracked pages so the UI can show their chips immediately.
      const stream = await (await fetch(`${base}/api/search/stream?q=${encodeURIComponent(Q)}&deals=0`)).text();
      expect(stream).toContain('"tracked":[{"id":"tracked-');
      expect(stream).toContain('"type":"tracked"');
    } finally {
      await server.close();
    }
  });
});
