import { encodeQuery } from './extract.js';
import { defineHtmlAdapter } from './define.js';

export const rei = defineHtmlAdapter({
  id: 'rei',
  name: 'REI',
  homepage: 'https://www.rei.com',
  notes: 'Search page (schema.org ItemList first). REI\'s robots.txt currently disallows /search, so it is skipped unless --ignore-robots is set.',
  searchUrl: (q) => `https://www.rei.com/search?q=${encodeQuery(q)}`,
  selectors: {
    item: '#search-results li[data-ui="product-tile"]',
    title: '[data-ui="product-title"]',
    link: 'a[data-ui="product-link"]',
    price: '[data-ui="sale-price"], [data-ui="display-price"]',
    originalPrice: '[data-ui="compare-at-price"]',
    badge: '[data-ui="product-badge"]',
    image: 'img',
  },
});
