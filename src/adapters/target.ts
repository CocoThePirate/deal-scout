import { encodeQuery } from './extract.js';
import { defineHtmlAdapter } from './define.js';

export const target = defineHtmlAdapter({
  id: 'target',
  name: 'Target',
  homepage: 'https://www.target.com',
  notes: 'Search page (/s). Target\'s robots.txt currently disallows /s?, so this adapter is skipped unless --ignore-robots is set.',
  searchUrl: (q) => `https://www.target.com/s?searchTerm=${encodeQuery(q)}`,
  selectors: {
    item: '[data-test="@web/site-top-of-funnel/ProductCardWrapper"]',
    title: 'a[data-test="product-title"]',
    price: '[data-test="current-price"]',
    originalPrice: '[data-test="comparison-price"]',
    badge: '[data-test="product-card-promo"], [data-test="sale-badge"], [data-test="circle-offer"]',
    stock: '[data-test="fulfillment-message"]',
    image: 'picture img',
  },
});
