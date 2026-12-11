import { describe, expect, it } from 'vitest';
import { detectAccessory } from '../src/matcher/accessory.js';
import { anchorsFor, rankListings, relevanceOf } from '../src/matcher/match.js';
import { classifyOutliers } from '../src/matcher/outliers.js';
import { matchTitle, profileQuery, titleIndex, tokenize } from '../src/matcher/tokens.js';
import type { Listing } from '../src/types.js';

function listing(title: string, price: number | null, extra: Partial<Listing> = {}): Listing {
  return {
    store: extra.store ?? 'test',
    storeName: extra.storeName ?? 'Test',
    title,
    url: extra.url ?? `https://shop.test/${encodeURIComponent(title)}`,
    price,
    originalPrice: null,
    currency: 'USD',
    inStock: true,
    condition: 'new',
    promos: [],
    promoCodes: [],
    couponSavings: 0,
    source: 'html',
    ...extra,
  };
}

describe('query profiling & title matching', () => {
  it('extracts model numbers, variants and words', () => {
    expect(profileQuery('Sony WH-1000XM5')).toMatchObject({ models: ['wh1000xm5'], variants: [], words: ['sony'] });
    expect(profileQuery('Keychron Q1 Pro')).toMatchObject({ models: ['q1'], variants: ['pro'], words: ['keychron'] });
    expect(tokenize('Sony – WH-1000XM5/B (Black)')).toEqual(['sony', 'wh', '1000xm5', 'b', 'black']);
    expect(titleIndex(['wh', '1000xm5', 'b']).has('wh1000xm5')).toBe(true);
  });

  it.each([
    ['Sony WH-1000XM5 Wireless Headphones', true],
    ['SONY WH1000XM5/B Wireless Noise Canceling', true],
    ['Sony wh 1000xm5 headphones', true],
    ['WH-1000XM5 Wireless Headphones (no brand in title)', true],
    ['Sony WH-1000XM4 Wireless Headphones', false],
    ['Sony WF-1000XM5 Earbuds', false],
    ['Sony ULT Wear Headphones', false],
  ])('Sony WH-1000XM5 vs %j → %s', (title, ok) => {
    expect(relevanceOf(profileQuery('Sony WH-1000XM5'), title).reason == null).toBe(ok);
  });

  it.each([
    ['Keychron Q1 Pro Wireless Custom Mechanical Keyboard', true],
    ['Keychron Q1 Max QMK/VIA Wireless Keyboard', false],
    ['Keychron Q10 Wireless Custom Keyboard', false],
    ['Keychron Q1 Wired Keyboard', false],
  ])('Keychron Q1 Pro vs %j → %s', (title, ok) => {
    expect(relevanceOf(profileQuery('Keychron Q1 Pro'), title).reason == null).toBe(ok);
  });

  it('rejects an unrequested variant directly after the model', () => {
    const m = matchTitle(profileQuery('Keychron Q1'), 'Keychron Q1 Pro Wireless Keyboard');
    expect(m.variantMismatch).toBe('pro');
    expect(relevanceOf(profileQuery('Keychron Q1'), 'Keychron Q1 Pro Wireless Keyboard').reason).toMatch(/variant/);
    expect(relevanceOf(profileQuery('Keychron Q1'), 'Keychron Q1 Wired, Pro-grade aluminium').reason).toBeUndefined();
  });

  it('requires high coverage for model-less queries', () => {
    const p = profileQuery('kindle paperwhite signature edition');
    expect(relevanceOf(p, 'Amazon Kindle Paperwhite Signature Edition (32 GB)').reason).toBeUndefined();
    expect(relevanceOf(p, 'Kindle Scribe').reason).toMatch(/low relevance/);
  });
});

describe('accessory detection', () => {
  const sony = profileQuery('Sony WH-1000XM5');
  const sonyAnchors = anchorsFor(sony);
  const kq = profileQuery('Keychron Q1 Pro');
  const kqAnchors = anchorsFor(kq);
  const acc = (title: string, p = sony, a = sonyAnchors) => detectAccessory(title, p.tokens, a).accessory;

  it.each([
    'Replacement Ear Pads for Sony WH-1000XM5 Headphones, Protein Leather',
    'Hard Case for Sony WH-1000XM5 / WH-1000XM4 Wireless Headphones',
    'Ear Pads Replacement Compatible with Sony WH-1000XM5 Headphones',
    'Sony WH1000XM5 Headphone Case, Hard Shell Travel Carrying Case',
    'Sony WH-1000XM5 Replacement Ear Cushions',
    'WH-1000XM5 Headphone Stand',
    'Silicone Cover Skin for WH-1000XM5',
  ])('flags %j', (title) => expect(acc(title)).toBe(true));

  it.each([
    'Sony WH-1000XM5 Wireless Noise Canceling Headphones with Carrying Case',
    'Sony WH-1000XM5 The Best Wireless Noise Canceling Headphones, Black',
    'Sony WH-1000XM5/B Wireless Industry Leading Noise Canceling Headphones w/ USB-C Cable',
  ])('does not flag %j', (title) => expect(acc(title)).toBe(false));

  it('treats product features deep in a keyboard title as features, not accessories', () => {
    expect(acc('Keychron Q1 Pro Wireless Custom Mechanical Keyboard, 75% Layout, All Metal Aluminum Gasket Mount with Knob', kq, kqAnchors)).toBe(false);
    expect(acc('Keychron Q1 Pro QMK/VIA Wireless Custom Mechanical Keyboard - Shell White, K Pro Brown Switch', kq, kqAnchors)).toBe(false);
    expect(acc('Keychron Q1 Pro Keycaps Set, Double-Shot PBT', kq, kqAnchors)).toBe(true);
    expect(acc('Palm Rest Wrist Rest for Keychron Q1 Pro Keyboard, Walnut Wood', kq, kqAnchors)).toBe(true);
  });

  it('never holds a searched-for accessory against a listing', () => {
    const p = profileQuery('Keychron Q1 Pro keycaps');
    expect(detectAccessory('Keychron Q1 Pro Keycaps Set, Double-Shot PBT', p.tokens, anchorsFor(p)).accessory).toBe(false);
  });
});

describe('price outliers', () => {
  it('drops prices far below MSRP even with few peers', () => {
    const v = classifyOutliers([12.49, 318, 329.99], { msrp: 399.99 });
    expect(v.map((x) => x.outlier)).toEqual([true, false, false]);
  });
  it('drops marketplace gouging far above MSRP', () => {
    expect(classifyOutliers([749, 318], { msrp: 399.99 })[0].outlier).toBe(true);
  });
  it('uses the peer median without MSRP', () => {
    const v = classifyOutliers([15, 300, 310, 320, 1500]);
    expect(v.map((x) => x.outlier)).toEqual([true, false, false, false, true]);
  });
  it('does nothing with too little data', () => {
    expect(classifyOutliers([15, 300]).every((x) => !x.outlier)).toBe(true);
  });
});

describe('rankListings', () => {
  const listings: Listing[] = [
    listing('Sony WH-1000XM5 Wireless Headphones - Black', 328, { store: 'amazon', originalPrice: 399.99, couponSavings: 20 }),
    listing('Sony WH-1000XM5/B Wireless Headphones', 299.99, { store: 'newegg', originalPrice: 399.99, couponSavings: 15 }),
    listing('Sony WH-1000XM5 Wireless Headphones - Silver', 279, { store: 'x', inStock: false }),
    listing('Sony WH-1000XM5 (Renewed)', 219.99, { condition: 'refurbished' }),
    listing('Replacement Ear Pads for Sony WH-1000XM5', 15.99),
    listing('Sony WH-1000XM4 Wireless Headphones', 248),
    listing('Sony WH-1000XM5 Black', null),
    listing('SONY WH-1000XM5/B Wireless Headphones Black', 749),
    listing('Sony WH-1000XM5 tiny-price glitch', 29.99),
  ];

  it('filters, computes effective price and ranks in-stock first', () => {
    const { ranked, rejected, msrp } = rankListings('Sony WH-1000XM5', listings);
    expect(msrp).toBe(399.99);
    expect(ranked.map((l) => [l.store, l.effectivePrice])).toEqual([
      ['newegg', 284.99],
      ['amazon', 308],
      ['x', 279],
    ]);
    expect(ranked[0].discountPct).toBe(28.8);
    const reasons = Object.fromEntries(rejected.map((r) => [r.listing.title, r.reason]));
    expect(reasons['Sony WH-1000XM5 (Renewed)']).toBe('condition: refurbished');
    expect(reasons['Replacement Ear Pads for Sony WH-1000XM5']).toMatch(/accessory/);
    expect(reasons['Sony WH-1000XM4 Wireless Headphones']).toMatch(/missing "wh1000xm5"/);
    expect(reasons['Sony WH-1000XM5 Black']).toBe('no price shown');
    expect(reasons['SONY WH-1000XM5/B Wireless Headphones Black']).toMatch(/far above MSRP/);
    expect(reasons['Sony WH-1000XM5 tiny-price glitch']).toMatch(/far below/);
  });

  it('keeps refurbished/open-box with condition "any"', () => {
    const { ranked } = rankListings('Sony WH-1000XM5', listings, { condition: 'any' });
    expect(ranked[0]).toMatchObject({ condition: 'refurbished', effectivePrice: 219.99 });
  });
});
