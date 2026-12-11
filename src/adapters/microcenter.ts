import { encodeQuery } from './extract.js';
import { defineHtmlAdapter } from './define.js';

export const microcenter = defineHtmlAdapter({
  id: 'microcenter',
  name: 'Micro Center',
  homepage: 'https://www.microcenter.com',
  notes: 'Search results page. Many prices are in-store only; Micro Center sits behind Cloudflare.',
  searchUrl: (q) => `https://www.microcenter.com/search/search_results.aspx?Ntt=${encodeQuery(q)}&myStore=false`,
  selectors: {
    item: 'li.product_wrapper',
    title: 'a.productClickItemV2',
    price: '[itemprop="price"]',
    originalPrice: '.standardDiscount .strike, .price-label .strike',
    badge: '.highlight, .promo-text, .clearance',
    stock: '.stock, .inventory',
    image: 'img.SearchResultProductImage',
  },
});
