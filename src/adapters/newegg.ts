import { encodeQuery } from './extract.js';
import { defineHtmlAdapter } from './define.js';

export const newegg = defineHtmlAdapter({
  id: 'newegg',
  name: 'Newegg',
  homepage: 'https://www.newegg.com',
  notes: 'Search results page (/p/pl). Newegg sits behind Cloudflare and may serve a challenge.',
  searchUrl: (q) => `https://www.newegg.com/p/pl?d=${encodeQuery(q)}`,
  selectors: {
    item: '.item-cell',
    skip: '.item-sponsored-box',
    title: 'a.item-title',
    price: '.price-current',
    originalPrice: '.price-was-data, .price-was',
    badge: '.item-promo, .item-promo-code, .price-note',
    image: 'a.item-img img',
  },
});
