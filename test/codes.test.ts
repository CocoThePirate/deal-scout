import { describe, expect, it } from 'vitest';
import { couponSavings, extractPromoCodes, extractRebates, mentionsAllTimeLow } from '../src/deals/codes.js';

const codes = (t: string) => extractPromoCodes(t).map((c) => c.code);

describe('promo code extraction', () => {
  it.each([
    ['Save $15 with promo code SONYXM5DEAL, limited offer', ['SONYXM5DEAL']],
    ['Apply code: HOLIDAY25 at checkout', ['HOLIDAY25']],
    ['$159 w/ code KEYCHRON20 (Keychron.com)', ['KEYCHRON20']],
    ['Coupon: SAVE-10 works', ['SAVE-10']],
    ['use code "EXTRA15" for 15% off', ['EXTRA15']],
    ['Enter BFCM2026 at checkout', ['BFCM2026']],
    ['Code AUDIO10 and code AUDIO10 again', ['AUDIO10']],
  ])('%j → %j', (text, expected) => expect(codes(text)).toEqual(expected));

  it.each([
    'No code needed.',
    'Discount applied in cart, no coupon code required',
    'code applies automatically at checkout',
    'Code: FREE shipping',
    'Use the clip coupon on the page',
    'promo code 4K',
    'source code is on GitHub',
  ])('ignores %j', (text) => expect(codes(text)).toEqual([]));

  it('returns context around each code', () => {
    const [c] = extractPromoCodes('Newegg has it for $299.99. Apply promo code SONYXM5DEAL at checkout to drop it.');
    expect(c.context).toContain('SONYXM5DEAL');
    expect(c.context.length).toBeLessThan(140);
  });
});

describe('rebates and all-time-low context', () => {
  it('finds rebate snippets', () => {
    expect(extractRebates('$279.99 after $50 mail-in rebate at Crutchfield')).toEqual(['$50 mail-in rebate']);
    expect(extractRebates('Get a $100 Visa prepaid card rebate when you buy two')).toEqual(['$100 Visa prepaid card rebate']);
    expect(extractRebates('nothing to see here')).toEqual([]);
  });
  it.each([
    ['This is an all-time low for new units', true],
    ['$284.99 at Newegg - ATL', true],
    ['lowest price ever', true],
    ['matches the historical low', true],
    ['atlas mountains', false],
    ['great price', false],
  ])('ATL %j → %s', (text, expected) => expect(mentionsAllTimeLow(text)).toBe(expected));
});

describe('couponSavings', () => {
  it('counts only savings that need a coupon/code', () => {
    expect(couponSavings(['Save $20.00 with coupon'], 328)).toBe(20);
    expect(couponSavings(['Extra 10% off with code SAVE10'], 200)).toBe(20);
    expect(couponSavings(['Clip coupon: save 5%'], 100)).toBe(5);
    expect(couponSavings(['Save $70'], 329.99)).toBe(0); // already applied
    expect(couponSavings(['Instant Savings: $71.99'], 328)).toBe(0);
    expect(couponSavings(['Save $20 with coupon', '$30 off w/ code BIG30'], 300)).toBe(30);
  });
  it('never exceeds 90% of the price and ignores missing prices', () => {
    expect(couponSavings(['$500 off with code HUGE'], 100)).toBe(90);
    expect(couponSavings(['$5 off with code X'], null)).toBe(0);
  });
});
