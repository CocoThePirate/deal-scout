import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { ebay, ebayCondition, ebayListings, ebaySearchUrl, type EbayItemSummary } from '../src/adapters/ebay.js';
import { MemoryCache } from '../src/http/cache.js';
import { HttpClient } from '../src/http/client.js';
import { createFixtureFetch } from '../src/http/fixtureFetch.js';
import { clearTokenMemo } from '../src/http/oauth.js';
import { FIXTURES, makeScout } from './helpers.js';

const items = (JSON.parse(readFileSync(join(FIXTURES, 'stores/ebay/search-sony-wh-1000xm5.json'), 'utf8')) as { itemSummaries: EbayItemSummary[] })
  .itemSummaries;
const creds = { EBAY_CLIENT_ID: 'id', EBAY_CLIENT_SECRET: 'secret' };

beforeEach(() => clearTokenMemo());

describe('eBay Browse API adapter', () => {
  it('maps fixed-price items from reputable sellers, adding shipping to the price', () => {
    const listings = ebayListings(items, ebay);
    const titles = listings.map((l) => l.title);
    expect(titles.some((t) => t.includes('Auction'))).toBe(false); // AUCTION only
    expect(titles.some((t) => t.includes('Black NEW'))).toBe(false); // 88% feedback seller
    const best = listings.find((l) => l.sku === 'v1|256001112233|0')!;
    expect(best).toMatchObject({ store: 'ebay', price: 294.99, originalPrice: 399.99, condition: 'new', inStock: true, source: 'api' });
    expect(best.promos).toEqual(['Seller audio_outlet_usa (99.6% positive)', 'incl. $5.99 shipping']);
    expect(listings.find((l) => l.title.includes('Open Box'))!.condition).toBe('open-box');
    expect(listings.find((l) => l.title.includes('Used'))!.condition).toBe('used');
  });

  it.each([
    ['1000', 'new'],
    ['1500', 'open-box'],
    ['2500', 'refurbished'],
    ['3000', 'used'],
    [undefined, 'unknown'],
  ])('condition id %s → %s', (id, expected) => expect(ebayCondition(id)).toBe(expected));

  it('builds a Buy-It-Now-only search URL', () => {
    const u = new URL(ebaySearchUrl('Sony WH-1000XM5'));
    expect(u.searchParams.get('q')).toBe('Sony WH-1000XM5');
    expect(u.searchParams.get('filter')).toContain('buyingOptions:{FIXED_PRICE}');
  });

  it('authenticates once, sends the marketplace header, and never caches the token', async () => {
    const stored: string[] = [];
    const cache = new MemoryCache();
    const recordingCache = {
      get: (k: string) => cache.get(k),
      set: (k: string, v: Parameters<MemoryCache['set']>[1], ttl: number) => {
        stored.push(v.body);
        cache.set(k, v, ttl);
      },
    };
    const calls: Array<{ url: string; headers: Record<string, string> }> = [];
    const http = new HttpClient({
      fetchImpl: createFixtureFetch(FIXTURES, { onRequest: (url, init) => calls.push({ url, headers: (init?.headers ?? {}) as Record<string, string> }) }),
      cache: recordingCache,
      minIntervalMs: 0,
      respectRobots: false,
    });

    await ebay.search('Sony WH-1000XM5', { http, limit: 10, env: creds });
    await ebay.search('Keychron Q1 Pro', { http, limit: 10, env: creds });
    expect(calls.filter((c) => c.url.includes('/oauth2/token'))).toHaveLength(1); // memoised in memory
    const search = calls.find((c) => c.url.includes('/item_summary/search'))!;
    expect(search.headers['x-ebay-c-marketplace-id']).toBe('EBAY_US');
    expect(search.headers.authorization).toBe('Bearer fixture-ebay-token-not-a-secret');
    expect(stored.length).toBeGreaterThan(0); // public search results are cached…
    expect(stored.some((body) => body.includes('fixture-ebay-token'))).toBe(false); // …the token never is
  });

  it('is skipped (not an error) without credentials, and ranks in the full search with them', async () => {
    const without = await makeScout({ env: {} }).scout.search('Sony WH-1000XM5', { stores: ['ebay'], deals: false });
    expect(without.stores[0]).toMatchObject({ id: 'ebay', status: 'skipped', message: expect.stringContaining('EBAY_CLIENT_ID') });

    const withCreds = await makeScout({ env: creds }).scout.search('Sony WH-1000XM5', { stores: ['ebay'], deals: false });
    expect(withCreds.stores[0]).toMatchObject({ status: 'ok' });
    expect(withCreds.best).toMatchObject({ store: 'ebay', effectivePrice: 294.99 });
    const reasons = withCreds.rejected.map((r) => `${r.listing.title} → ${r.reason}`).join('\n');
    expect(reasons).toMatch(/Ear Pads.*accessory/);
    expect(reasons).toMatch(/Open Box.*condition: open-box/);
  });
});
