import { describe, expect, it } from 'vitest';
import type { ProgressEvent } from '../src/types.js';
import { FIXED_NOW, fixtureHttp, makeScout } from './helpers.js';

const Q = 'Sony WH-1000XM5';

describe('DealScout.search (offline, all adapters + deal sources)', () => {
  it('ranks the real product across stores and filters out the noise', async () => {
    const events: ProgressEvent[] = [];
    const { scout, db } = makeScout();
    const r = await scout.search(Q, { onProgress: (e) => events.push(e) });

    expect(r.stores.map((s) => [s.id, s.status])).toEqual([
      ['bestbuy', 'ok'],
      ['ebay', 'skipped'], // no EBAY_CLIENT_ID/SECRET in this test's env
      ['amazon', 'ok'],
      ['target', 'ok'],
      ['walmart', 'ok'],
      ['newegg', 'ok'],
      ['bhphoto', 'ok'],
      ['microcenter', 'ok'],
      ['rei', 'ok'],
    ]);
    expect(events.filter((e) => e.type === 'store')).toHaveLength(9);
    expect(r.tracked).toEqual([]);
    expect(events.filter((e) => e.type === 'deal-source')).toHaveLength(2);
    expect(events.at(-1)).toEqual({ type: 'phase', phase: 'done' });

    // Best = Newegg $299.99 minus the $15 promo code.
    expect(r.best).toMatchObject({ store: 'newegg', price: 299.99, effectivePrice: 284.99, promoCodes: ['SONYXM5DEAL'] });
    expect(r.assessment).toMatchObject({ verdict: 'great', msrp: 399.99 });

    // Every surviving listing really is a new WH-1000XM5.
    for (const l of r.listings) {
      expect(l.title).toMatch(/WH-?1000XM5/i);
      expect(l.price).toBeGreaterThan(250);
      expect(['new', 'unknown']).toContain(l.condition);
    }
    const prices = r.listings.filter((l) => l.inStock !== false).map((l) => l.effectivePrice);
    expect(prices).toEqual([...prices].sort((a, b) => a - b));
    expect(r.listings.findIndex((l) => l.inStock === false)).toBeGreaterThan(prices.length - 1);

    // Accessories, other models, refurbs and gouged marketplace listings were rejected — with reasons.
    const rejected = (needle: string) => r.rejected.find((x) => x.listing.title.includes(needle))?.reason;
    expect(rejected('Replacement Ear Pads for Sony')).toMatch(/accessory/);
    expect(rejected('Hard Case for Sony')).toMatch(/accessory/);
    expect(rejected('Headphone Case')).toMatch(/accessory/);
    expect(rejected('WH-1000XM4')).toMatch(/not a match/);
    expect(rejected('Restored')).toMatch(/condition/);
    expect(rejected('SONY WH-1000XM5/B Wireless Noise Canceling Headphones Black')).toMatch(/outlier/);
    expect(rejected('Garmin')).toMatch(/not a match/);

    // Promo codes from store badges and community posts; deals filtered to relevant posts.
    expect(r.promoCodes.map((c) => c.code).sort()).toEqual(['AUDIO10', 'SONYXM5DEAL']);
    expect(r.newPromoCodes.sort()).toEqual(['AUDIO10', 'SONYXM5DEAL']);
    expect(r.deals.length).toBeGreaterThanOrEqual(3);
    expect(r.deals.every((d) => /WH-1000XM5/i.test(d.title))).toBe(true);

    // Persisted.
    expect(db.listSearches()[0]).toMatchObject({ bestPrice: 284.99, bestStore: 'newegg', verdict: 'great' });
    expect(db.historyStats(Q, 90, { now: FIXED_NOW }).samples).toBe(1);
  });

  it('returns JSON-serialisable results', async () => {
    const { scout } = makeScout();
    const r = await scout.search(Q, { stores: ['amazon'], deals: false });
    expect(JSON.parse(JSON.stringify(r)).best.store).toBe('amazon');
  });

  it('includes refurbished/open-box listings with condition "any"', async () => {
    const { scout } = makeScout();
    const r = await scout.search(Q, { condition: 'any', deals: false });
    expect(r.best).toMatchObject({ store: 'amazon', condition: 'refurbished', effectivePrice: 219.99 });
  });

    it('reports robots.txt refusals and bot walls per store without failing the search', async () => {
    const { http, requests } = fixtureHttp({
      respectRobots: true,
      escalate: false,
      routes: [
        { match: 'www\\.walmart\\.com/robots\\.txt', file: 'robots/walmart.txt' },
        { match: 'www\\.amazon\\.com/robots\\.txt', file: 'robots/amazon.txt' },
        { match: 'amazon\\.com/s\\?', file: 'blocks/amazon-captcha.html' },
        { match: 'newegg\\.com/p/pl', file: 'blocks/cloudflare.html', status: 403 },
      ],
    });

    const { scout } = makeScout({ http });
    const r = await scout.search(Q, { deals: false });
    const status = Object.fromEntries(r.stores.map((s) => [s.id, `${s.status}${s.message ? `: ${s.message}` : ''}`]));
    expect(status.walmart).toBe('robots: robots.txt disallows /search');
    expect(status.amazon).toBe('blocked: Amazon captcha');
    expect(status.newegg).toBe('blocked: Cloudflare challenge');
    expect(status.bestbuy).toBe('ok'); // official API is not robots-gated
    expect(requests.some((u) => u.includes('walmart.com/search'))).toBe(false);
    // The best price now comes from a store that answered.
    expect(r.best?.store).toBe('microcenter');
  });

  it('surfaces adapter hints as an "empty" status with a message', async () => {
    const { http } = fixtureHttp({ routes: [{ match: 'bestbuy\\.com/site/searchpage', file: 'stores/bestbuy/search-client-rendered.html' }] });
    const { scout } = makeScout({ http, env: {} });
    const r = await scout.search(Q, { stores: ['bestbuy'], deals: false });
    expect(r.stores[0]).toMatchObject({ status: 'empty', message: expect.stringContaining('BESTBUY_API_KEY') });
  });

  it('marks adapters skipped when they report themselves unavailable', async () => {
    const { scout } = makeScout();
    const custom = {
      ...scout.adapters[0],
      id: 'needs-key',
      name: 'Needs Key',
      isAvailable: () => 'set NEEDS_KEY to enable' as const,
    };
    const { DealScout } = await import('../src/core/scout.js');
    const s2 = new DealScout({ db: scout.db, http: scout.http, adapters: [custom], env: {}, now: () => FIXED_NOW });
    const r = await s2.search(Q, { deals: false });
    expect(r.stores[0]).toMatchObject({ status: 'skipped', message: 'set NEEDS_KEY to enable' });
  });

  it('uses stored price history in the verdict', async () => {
    const { scout, db } = makeScout();
    for (let d = 1; d <= 20; d++) {
      db.insertSnapshot({
        queryKey: 'sony wh-1000xm5',
        store: 'amazon',
        title: 'Sony WH-1000XM5',
        url: 'https://x',
        price: 240,
        capturedAt: new Date(FIXED_NOW.getTime() - d * 86_400_000).toISOString(),
      });
    }
    const r = await scout.search(Q, { deals: false, persist: false });
    expect(r.assessment.history).toMatchObject({ low: 240, median: 240, samples: 20 });
    expect(r.assessment.verdict).toBe('fair'); // 29% under MSRP, but well above what it usually sells for
    expect(r.assessment.reasons.join(' ')).toMatch(/above the typical \$240\.00/);
    expect(r.assessment.confidence).toBe('high');
  });

  it('enriches listings with product-page JSON-LD in deep mode', async () => {
    const { http, requests } = fixtureHttp({ routes: [{ match: 'newegg\\.com/p/pl', file: 'stores/newegg/search-no-msrp.html' }] });
    const { scout } = makeScout({ http });
    const shallow = await scout.search(Q, { stores: ['newegg'], deals: false, persist: false });
    expect(shallow.best?.originalPrice).toBeNull();
    const deep = await scout.search(Q, { stores: ['newegg'], deals: false, persist: false, deep: true });
    expect(deep.best).toMatchObject({ originalPrice: 399.99, inStock: true, condition: 'new' });
    expect(requests.some((u) => u.includes('/p/N82E16826R270001'))).toBe(true);
  });

  it('validates input', async () => {
    const { scout } = makeScout();
    await expect(scout.search('   ')).rejects.toThrow(/empty/);
    await expect(scout.search(Q, { stores: ['nope'] })).rejects.toThrow(/Unknown store/);
  });

  it('handles a second product (Keychron Q1 Pro): variants, accessories, codes', async () => {
    const { scout } = makeScout();
    const r = await scout.search('Keychron Q1 Pro', { stores: ['bestbuy', 'amazon', 'newegg'] });
    expect(r.listings.map((l) => [l.store, l.effectivePrice])).toEqual([
      ['newegg', 169.99],
      ['amazon', 179],
      ['bestbuy', 199.99],
    ]);
    expect(r.rejected.map((x) => x.reason).join('\n')).toMatch(/missing "pro"[\s\S]*missing "q1"|missing "q1"[\s\S]*missing "pro"/);
    expect(r.promoCodes.map((c) => c.code)).toEqual(['KEYCHRON20']);
    expect(r.deals).toHaveLength(1); // the Q1 Max post is filtered out
  });
});
