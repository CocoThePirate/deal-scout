import { describe, expect, it } from 'vitest';
import { discountPercent, formatPrice, joinSplitPrice, median, parsePrice } from '../src/util/price.js';
import { absoluteUrl, queryKey, stripHtml, truncate } from '../src/util/text.js';

describe('parsePrice', () => {
  it.each([
    ['$1,299.99', 1299.99],
    ['Now $279.99', 279.99],
    ['$348.00 - $399.99', 348],
    ['Was: $399.99', 399.99],
    ['from $279', 279],
    ['USD 45.5', 45.5],
    [329.99, 329.99],
    ['  $0.99 ', 0.99],
  ])('parses %j', (input, expected) => {
    expect(parsePrice(input)).toBe(expected);
  });

  it.each([[null], [undefined], [''], ['Free'], ['$0.00'], [-5], [Number.NaN], [{}]])('rejects %j', (input) => {
    expect(parsePrice(input)).toBeNull();
  });

  it('joins split whole/fraction prices', () => {
    expect(joinSplitPrice('1,299', '.99')).toBe(1299.99);
    expect(joinSplitPrice('328', undefined)).toBe(328);
    expect(joinSplitPrice('', '99')).toBeNull();
  });
});

describe('price helpers', () => {
  it('formats USD', () => {
    expect(formatPrice(1299.5)).toBe('$1,299.50');
    expect(formatPrice(null)).toBe('—');
  });
  it('computes discount percent only for real discounts', () => {
    expect(discountPercent(299.99, 399.99)).toBe(25);
    expect(discountPercent(400, 399.99)).toBeNull();
    expect(discountPercent(100, null)).toBeNull();
  });
  it('computes medians', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([1, 2, 3, 4])).toBe(2.5);
    expect(median([])).toBeNull();
  });
});

describe('text helpers', () => {
  it('normalises query keys', () => {
    expect(queryKey('  Sony   WH-1000XM5! ')).toBe('sony wh-1000xm5');
    expect(queryKey('Sony WH-1000XM5')).toBe(queryKey('sony wh-1000xm5'));
  });
  it('resolves only http(s) URLs', () => {
    expect(absoluteUrl('/dp/B0', 'https://www.amazon.com')).toBe('https://www.amazon.com/dp/B0');
    expect(absoluteUrl('javascript:alert(1)', 'https://x.com')).toBe('');
    expect(absoluteUrl(undefined, 'https://x.com')).toBe('');
  });
  it('strips HTML and decodes entities', () => {
    expect(stripHtml('<p>Use <b>code</b> &amp; save&nbsp;now<script>x()</script></p>')).toBe('Use code & save now');
  });
  it('truncates with an ellipsis', () => {
    expect(truncate('abcdefghij', 5)).toBe('abcd…');
    expect(truncate('abc', 5)).toBe('abc');
  });
});
