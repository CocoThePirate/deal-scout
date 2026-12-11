import { describe, expect, it } from 'vitest';
import { assessPrice, estimateMsrp } from '../src/matcher/score.js';
import type { HistoryStats } from '../src/types.js';

const noHistory: HistoryStats = { low: null, median: null, samples: 0, windowDays: 90 };
const hist = (low: number, median: number, samples = 30): HistoryStats => ({ low, median, samples, windowDays: 90 });

describe('estimateMsrp', () => {
  it('uses the most common strike-through price of new listings', () => {
    expect(
      estimateMsrp([
        { originalPrice: 399.99, condition: 'new' },
        { originalPrice: 399.99, condition: 'unknown' },
        { originalPrice: 449.99, condition: 'new' },
        { originalPrice: 599, condition: 'refurbished' },
        { originalPrice: null, condition: 'new' },
      ]),
    ).toBe(399.99);
  });
  it('breaks ties toward the higher price and returns null without data', () => {
    expect(estimateMsrp([{ originalPrice: 100, condition: 'new' }, { originalPrice: 120, condition: 'new' }])).toBe(120);
    expect(estimateMsrp([])).toBeNull();
  });
});

describe('assessPrice', () => {
  it('Great Deal: well below MSRP', () => {
    const a = assessPrice({ effectivePrice: 284.99 }, { msrp: 399.99, history: noHistory });
    expect(a.verdict).toBe('great');
    expect(a.confidence).toBe('medium');
    expect(a.reasons[0]).toBe('29% below MSRP ($399.99)');
  });

  it('Fair Price: small discount', () => {
    expect(assessPrice({ effectivePrice: 369.99 }, { msrp: 399.99, history: noHistory }).verdict).toBe('fair');
  });

  it('Inflated: above MSRP', () => {
    const a = assessPrice({ effectivePrice: 429.99 }, { msrp: 399.99, history: noHistory });
    expect(a.verdict).toBe('inflated');
    expect(a.reasons[0]).toMatch(/above MSRP/);
  });

  it('Great Deal: new historical low even without MSRP', () => {
    const a = assessPrice({ effectivePrice: 279 }, { msrp: null, history: hist(289, 329) });
    expect(a.verdict).toBe('great');
    expect(a.reasons.join(' ')).toMatch(/New 90-day low/);
  });

  it('Inflated: "sale" price that is well above the usual price', () => {
    // 15% off a list price, but 12% above what it normally sells for.
    const a = assessPrice({ effectivePrice: 339.99 }, { msrp: 399.99, history: hist(279, 299) });
    expect(a.verdict).not.toBe('great');
    const b = assessPrice({ effectivePrice: 339.99 }, { msrp: null, history: hist(279, 299) });
    expect(b.verdict).toBe('inflated');
    expect(b.reasons.join(' ')).toMatch(/above the typical/);
  });

  it('needs at least 3 days of history before trusting it', () => {
    const a = assessPrice({ effectivePrice: 300 }, { msrp: null, history: hist(250, 260, 2) });
    expect(a.verdict).toBe('fair');
    expect(a.confidence).toBe('low');
    expect(a.reasons).toContain('Only 2 day(s) of history so far');
  });

  it('high confidence with both signals; unknown without a listing', () => {
    expect(assessPrice({ effectivePrice: 300 }, { msrp: 399.99, history: hist(290, 320) }).confidence).toBe('high');
    expect(assessPrice(null, { msrp: 399.99, history: noHistory }).verdict).toBe('unknown');
  });
});
