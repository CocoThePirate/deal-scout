import { encodeQuery } from './extract.js';
import { defineHtmlAdapter } from './define.js';

export const bhphoto = defineHtmlAdapter({
  id: 'bhphoto',
  name: 'B&H Photo',
  homepage: 'https://www.bhphotovideo.com',
  notes: 'Search page (/c/search). B&H\'s robots.txt disallows search URLs, so this adapter is skipped unless --ignore-robots is set.',
  searchUrl: (q) => `https://www.bhphotovideo.com/c/search?q=${encodeQuery(q)}`,
  selectors: {
    item: '[data-selenium="miniProductPage"]',
    title: '[data-selenium="miniProductPageProductName"]',
    link: 'a[data-selenium="miniProductPageProductNameLink"]',
    price: '[data-selenium="pricingPrice"]',
    originalPrice: '[data-selenium="strikeThroughPrice"]',
    badge: '[data-selenium="miniProductPageSavingsMessage"], [data-selenium="promotionBadge"], [data-selenium="couponMessage"]',
    stock: '[data-selenium="stockStatus"]',
    condition: '[data-selenium="conditionLabel"]',
    image: 'img[data-selenium="miniProductPageImg"]',
  },
});
