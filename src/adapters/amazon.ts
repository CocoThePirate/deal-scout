import { encodeQuery } from './extract.js';
import { defineHtmlAdapter } from './define.js';

export const amazon = defineHtmlAdapter({
  id: 'amazon',
  name: 'Amazon',
  homepage: 'https://www.amazon.com',
  notes: 'Search results page. Amazon frequently answers automated clients with a captcha; deal-scout reports that as "blocked".',
  searchUrl: (q) => `https://www.amazon.com/s?k=${encodeQuery(q)}`,
  jsonLd: false,
  selectors: {
    item: 'div[data-component-type="s-search-result"]',
    skip: '.puis-sponsored-label-text, .s-sponsored-label-text',
    // Current layout: brand in its own small <h2>, product name in <a><h2>…</h2></a>.
    title: 'a h2, h2 a, h2.a-text-normal',
    brand: 'h2.a-size-mini',
    link: 'a:has(h2), h2 a',
    price: '.a-price:not(.a-text-price) .a-offscreen',
    originalPrice: '.a-price.a-text-price .a-offscreen',
    badge: '.a-badge-text, .s-coupon-unclipped, .s-coupon-clipped, .s-promotion-text',
    stock: '.s-availability, .a-color-price',
    image: 'img.s-image',
  },
  postProcess(listing) {
    // Canonicalise to /dp/ASIN so the same product de-dupes across searches.
    const asin = /\/dp\/([A-Z0-9]{10})/.exec(listing.url)?.[1];
    return asin ? { ...listing, url: `https://www.amazon.com/dp/${asin}`, sku: listing.sku ?? asin } : listing;
  },
});
