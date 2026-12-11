import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { amazon } from '../src/adapters/amazon.js';
import { bestbuy, bestBuyApiUrl, parseBestBuyHtml } from '../src/adapters/bestbuy.js';
import { bhphoto } from '../src/adapters/bhphoto.js';
import { defineHtmlAdapter } from '../src/adapters/define.js';
import { detectCondition, detectStock } from '../src/adapters/extract.js';
import { ALL_ADAPTERS, getAdapters } from '../src/adapters/index.js';
import { microcenter } from '../src/adapters/microcenter.js';
import { newegg } from '../src/adapters/newegg.js';
import { rei } from '../src/adapters/rei.js';
import { target } from '../src/adapters/target.js';
import type { StoreAdapter } from '../src/adapters/types.js';
import { HttpClient } from '../src/http/client.js';
import { walmart } from '../src/adapters/walmart.js';
import type { Listing } from '../src/types.js';
import { FIXTURES, fixtureHttp } from './helpers.js';

const Q = 'Sony WH-1000XM5';

async function run(adapter: StoreAdapter, query = Q, env: Record<string, string | undefined> = {}) {
  const { http, requests } = fixtureHttp();
  const listings = await adapter.search(query, { http, limit: 20, env });
  return { listings, requests };
}

const byTitle = (listings: Listing[], needle: string) => {
  const l = listings.find((x) => x.title.includes(needle));
  if (!l) throw new Error(`no listing containing "${needle}" in: ${listings.map((x) => x.title).join(' | ')}`);
  return l;
};

describe('adapter registry', () => {
  it('ships 8 adapters with unique ids', () => {
    expect(ALL_ADAPTERS).toHaveLength(8);
    expect(new Set(ALL_ADAPTERS.map((a) => a.id)).size).toBe(8);
  });
  it('selects adapters by id and rejects unknown ids', () => {
    expect(getAdapters(['amazon', 'NEWEGG']).map((a) => a.id)).toEqual(['amazon', 'newegg']);
    expect(() => getAdapters(['nope'])).toThrow(/Unknown store/);
  });
  it('builds encoded search URLs', () => {
    expect(amazon.searchUrl('Sony WH-1000XM5', {})).toBe('https://www.amazon.com/s?k=Sony+WH-1000XM5');
    expect(bestBuyApiUrl('Sony WH-1000XM5', 'k')).toMatch(/products\(search=Sony&search=WH-1000XM5\)\?apiKey=k&format=json/);
  });
});

describe('Best Buy', () => {
  it('uses the official API when BESTBUY_API_KEY is set', async () => {
    const { listings, requests } = await run(bestbuy, Q, { BESTBUY_API_KEY: 'k' });
    expect(requests[0]).toContain('api.bestbuy.com');
    expect(listings).toHaveLength(5);
    const black = byTitle(listings, 'Black');
    expect(black).toMatchObject({ price: 329.99, originalPrice: 399.99, inStock: true, condition: 'new', source: 'api', sku: '6505727' });
    expect(byTitle(listings, 'Silver').inStock).toBe(false);
    expect(byTitle(listings, 'Refurbished').condition).toBe('refurbished');
  });

  it('falls back to the search page without a key', async () => {
    const { requests } = await run(bestbuy, Q, {});
    expect(requests[0]).toContain('bestbuy.com/site/searchpage.jsp');
  });

  it('explains an empty, client-rendered search page instead of failing silently', async () => {
    const { http } = fixtureHttp({ routes: [{ match: 'bestbuy\\.com/site/searchpage', file: 'stores/bestbuy/search-client-rendered.html' }] });
    await expect(bestbuy.search(Q, { http, limit: 10, env: {} })).rejects.toThrow(/BESTBUY_API_KEY/);
  });

  it('parses the HTML search page', () => {
    const html = readFileSync(join(FIXTURES, 'stores/bestbuy/search-sony-wh-1000xm5.html'), 'utf8');
    const listings = parseBestBuyHtml(html);
    expect(listings).toHaveLength(3);
    const black = byTitle(listings, 'Black');
    expect(black).toMatchObject({ price: 329.99, originalPrice: 399.99, inStock: true, source: 'html' });
    expect(black.url).toBe('https://www.bestbuy.com/site/sony-wh-1000xm5-wireless-noise-canceling-over-the-ear-headphones-black/6505727.p?skuId=6505727');
    expect(byTitle(listings, 'Silver').inStock).toBe(false);
  });
});

describe('Amazon', () => {
  it('extracts prices, strike-through, coupons and skips sponsored results', async () => {
    const { listings } = await run(amazon);
    expect(listings.some((l) => l.title.includes('Soundcore'))).toBe(false);
    // Brand rendered in its own <h2> is prepended to the product name.
    expect(listings.map((l) => l.title)).toContain(
      'Sony WH-1000XM5 The Best Wireless Noise Canceling Headphones with Auto Noise Canceling Optimizer, Crystal Clear Hands-Free Calling, and Alexa Voice Control, Black',
    );
    expect(byTitle(listings, 'Renewed').title).toMatch(/^Amazon Renewed WH-1000XM5\/B/);
    const xm5 = byTitle(listings, 'The Best Wireless');
    expect(xm5).toMatchObject({ price: 328, originalPrice: 399.99, couponSavings: 20, url: 'https://www.amazon.com/dp/B09XS7JWHH', sku: 'B09XS7JWHH' });
    expect(xm5.promos).toEqual(expect.arrayContaining(['Limited time deal', 'Save $20.00 with coupon']));
    expect(byTitle(listings, 'Renewed').condition).toBe('refurbished');
    expect(byTitle(listings, 'Replacement Ear Pads').price).toBe(15.99);
  });
});

describe('Target', () => {
  it('reads current/comparison price and fulfilment status', async () => {
    const { listings } = await run(target);
    const black = byTitle(listings, 'Black');
    expect(black).toMatchObject({ price: 329.99, originalPrice: 399.99, inStock: true });
    expect(black.url).toBe('https://www.target.com/p/sony-wh-1000xm5-bluetooth-wireless-noise-canceling-headphones/-/A-86213535');
    expect(black.promos).toContain('Save 10% on select headphones with Target Circle');
    expect(black.couponSavings).toBe(0); // Circle offer is not a coupon/code
    expect(byTitle(listings, 'Silver').inStock).toBe(false);
  });
});

describe('Walmart', () => {
  it('parses __NEXT_DATA__ embedded JSON', async () => {
    const { listings } = await run(walmart);
    expect(listings.every((l) => l.source === 'embedded-json')).toBe(true);
    expect(listings.some((l) => l.title.includes('Beats'))).toBe(false); // sponsored
    const black = byTitle(listings, 'Headphones, Black');
    expect(black).toMatchObject({ price: 318, originalPrice: 399.99, inStock: true, rating: 4.5, sku: '1755861939' });
    expect(black.url).toBe('https://www.walmart.com/ip/Sony-WH-1000XM5-Wireless-Noise-Canceling-Headphones-Black/1755861939');
    expect(black.promos).toContain('Rollback');
    expect(byTitle(listings, 'Restored').condition).toBe('refurbished');
  });
});

describe('Newegg', () => {
  it('parses split prices, promo codes and OUT OF STOCK badges', async () => {
    const { listings } = await run(newegg);
    expect(listings.some((l) => l.title.includes('JBL'))).toBe(false); // sponsored
    const black = byTitle(listings, 'Black');
    expect(black).toMatchObject({ price: 299.99, originalPrice: 399.99, couponSavings: 15, promoCodes: ['SONYXM5DEAL'] });
    const silver = byTitle(listings, 'Silver');
    expect(silver.inStock).toBe(false);
    expect(silver.promos).toEqual([]); // "OUT OF STOCK" is availability, not a promo
    expect(byTitle(listings, 'Open Box').condition).toBe('open-box');
  });
});

describe('B&H Photo', () => {
  it('reads data-selenium attributes, stock and used condition', async () => {
    const { listings } = await run(bhphoto);
    expect(listings).toHaveLength(3);
    const black = listings.find((l) => l.url.includes('1702393-REG'))!;
    expect(black).toMatchObject({ price: 328, originalPrice: 399.99, inStock: true, condition: 'unknown' });
    expect(black.couponSavings).toBe(0); // "Instant Savings" is already applied
    expect(listings.find((l) => l.url.includes('-USE'))!.condition).toBe('used');
  });
});

describe('Micro Center', () => {
  it('reads itemprop price and per-store inventory', async () => {
    const { listings } = await run(microcenter);
    const black = byTitle(listings, 'Black');
    expect(black).toMatchObject({ price: 299.99, originalPrice: 399.99, inStock: true });
    expect(byTitle(listings, 'Midnight Blue').inStock).toBe(false);
  });
});

describe('REI (JSON-LD ItemList)', () => {
  it('extracts products from schema.org ItemList', async () => {
    const { listings } = await run(rei);
    expect(listings).toHaveLength(3);
    expect(listings.every((l) => l.source === 'json-ld')).toBe(true);
    expect(byTitle(listings, 'Garmin')).toMatchObject({ price: 449.95, inStock: true });
    expect(byTitle(listings, 'Strap').inStock).toBe(false);
  });
});

describe('defineHtmlAdapter (the "20 lines" path)', () => {
  const html = `<html><body><ul>
    <li class="p"><a class="t" href="/p/1">Acme Widget 3000</a><span class="pr">$49.99</span><s class="was">$59.99</s><em class="b">Use code WIDGET10 for 10% off</em><i class="st">In stock</i></li>
    <li class="p"><a class="t" href="/p/2">Acme Widget 3000 (Refurbished)</a><span class="pr">$29.99</span><i class="st">Sold out</i></li>
  </ul></body></html>`;
  const shop = defineHtmlAdapter({
    id: 'acme',
    name: 'Acme',
    homepage: 'https://acme.test',
    searchUrl: (q) => `https://acme.test/search?q=${encodeURIComponent(q)}`,
    selectors: { item: 'li.p', title: 'a.t', price: '.pr', originalPrice: '.was', badge: '.b', stock: '.st' },
  });

  it('produces normalised listings from selectors', async () => {
    const fetchImpl = (async () => new Response(html, { status: 200 })) as unknown as typeof fetch;
    const client = new HttpClient({ fetchImpl, minIntervalMs: 0, respectRobots: false });
    const listings = await shop.search('Acme Widget 3000', { http: client, limit: 10, env: {} });
    expect(listings).toHaveLength(2);
    expect(listings[0]).toMatchObject({
      store: 'acme',
      url: 'https://acme.test/p/1',
      price: 49.99,
      originalPrice: 59.99,
      promoCodes: ['WIDGET10'],
      couponSavings: 5,
      inStock: true,
    });
    expect(listings[1]).toMatchObject({ condition: 'refurbished', inStock: false });
  });
});

describe('condition & stock detection', () => {
  it.each([
    ['https://schema.org/NewCondition', 'new'],
    ['https://schema.org/RefurbishedCondition', 'refurbished'],
    ['https://schema.org/UsedCondition', 'used'],
    ['Open-Box Excellent', 'open-box'],
    ['Renewed Premium', 'refurbished'],
    ['Pre-Owned', 'used'],
    ['', 'unknown'],
  ])('condition %j → %s', (text, expected) => expect(detectCondition(text)).toBe(expected));

  it.each([
    ['https://schema.org/InStock', true],
    ['https://schema.org/OutOfStock', false],
    ['Sold Out', false],
    ['Add to Cart', true],
    ['8 IN STOCK at Tustin Store', true],
    ['Currently unavailable.', false],
    ['https://schema.org/PreOrder', false],
    ['More on the Way', null],
  ])('stock %j → %s', (text, expected) => expect(detectStock(text)).toBe(expected));
});
