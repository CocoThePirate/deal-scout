import { NoResultsHint } from '../http/errors.js';
import type { Listing } from '../types.js';
import { parsePrice } from '../util/price.js';
import { parseSearchHtml, type HtmlAdapterSpec } from './define.js';
import { dedupeListings, detectCondition, encodeQuery, finalizeListing } from './extract.js';
import type { AdapterContext, StoreAdapter } from './types.js';

/**
 * Best Buy: uses the official Products API when `BESTBUY_API_KEY` is set (free key at
 * https://developer.bestbuy.com), otherwise falls back to the search page.
 */
const htmlSpec: HtmlAdapterSpec = {
  id: 'bestbuy',
  name: 'Best Buy',
  homepage: 'https://www.bestbuy.com',
  searchUrl: (q) => `https://www.bestbuy.com/site/searchpage.jsp?st=${encodeQuery(q)}`,
  selectors: {
    item: 'li.sku-item',
    title: '.sku-title a, h4.sku-header a',
    price: '.priceView-customer-price span[aria-hidden="true"], .priceView-customer-price span',
    originalPrice: '.pricing-price__regular-price',
    badge: '.pricing-price__savings, .offer-link, .sku-badge, .pricing-price__savings-label',
    stock: '.fulfillment-add-to-cart-button button, button.add-to-cart-button',
    condition: '.open-box-option__label',
    image: 'img.product-image',
  },
};

export interface BestBuyApiProduct {
  sku: number | string;
  name: string;
  salePrice?: number;
  regularPrice?: number;
  onlineAvailability?: boolean;
  url?: string;
  condition?: string;
  customerReviewAverage?: number | null;
  image?: string;
  onSale?: boolean;
  dollarSavings?: number;
  offers?: Array<{ text?: string; type?: string }>;
}

export function bestBuyApiUrl(query: string, apiKey: string, pageSize = 15): string {
  const terms = query
    .split(/\s+/)
    .map((t) => t.replace(/[^\p{L}\p{N}-]/gu, ''))
    .filter(Boolean)
    .map((t) => `search=${encodeURIComponent(t)}`)
    .join('&');
  const show = 'sku,name,salePrice,regularPrice,onlineAvailability,url,condition,customerReviewAverage,image,onSale,dollarSavings,offers';
  return `https://api.bestbuy.com/v1/products(${terms})?apiKey=${encodeURIComponent(apiKey)}&format=json&pageSize=${pageSize}&show=${show}`;
}

export function bestBuyApiListings(products: BestBuyApiProduct[], adapter: Pick<StoreAdapter, 'id' | 'name' | 'homepage'>): Listing[] {
  return dedupeListings(
    products.map((p) =>
      finalizeListing(
        {
          title: p.name,
          url: p.url ?? `https://www.bestbuy.com/site/${p.sku}.p?skuId=${p.sku}`,
          price: parsePrice(p.salePrice),
          originalPrice: parsePrice(p.regularPrice),
          inStock: p.onlineAvailability ?? null,
          availabilityText: p.onlineAvailability == null ? undefined : p.onlineAvailability ? 'Available online' : 'Sold out online',
          condition: p.condition ? detectCondition(p.condition) : 'unknown',
          promos: (p.offers ?? []).map((o) => o.text ?? '').filter(Boolean),
          sku: String(p.sku),
          image: p.image,
          rating: p.customerReviewAverage ?? undefined,
        },
        adapter,
        'api',
      ),
    ),
  );
}

async function searchHtml(query: string, ctx: AdapterContext): Promise<Listing[]> {
  const res = await ctx.http.get(htmlSpec.searchUrl(query), { kind: 'page' });
  const listings = parseSearchHtml(bestbuy, htmlSpec, res.body).slice(0, ctx.limit);
  if (listings.length === 0 && /product-list-item|sku-block/.test(res.body)) {
    // Since 2025 the search grid is hydrated client-side from an escaped GraphQL payload.
    throw new NoResultsHint('search page is client-rendered — set BESTBUY_API_KEY to use the official API');
  }
  return listings;
}

export const bestbuy: StoreAdapter = {
  id: 'bestbuy',
  name: 'Best Buy',
  homepage: 'https://www.bestbuy.com',
  kind: 'hybrid',
  notes: 'Official Products API when BESTBUY_API_KEY is set (recommended). The search page is now client-rendered, so the HTML fallback usually finds nothing.',
  searchUrl: (q, env) => (env.BESTBUY_API_KEY ? bestBuyApiUrl(q, 'REDACTED') : htmlSpec.searchUrl(q)),
  async search(query: string, ctx: AdapterContext): Promise<Listing[]> {
    const key = ctx.env.BESTBUY_API_KEY;
    if (!key) return searchHtml(query, ctx);
    const data = await ctx.http.getJson<{ products?: BestBuyApiProduct[] }>(bestBuyApiUrl(query, key), { kind: 'api' });
    return bestBuyApiListings(data.products ?? [], bestbuy).slice(0, ctx.limit);
  },
};

/** Exposed for fixture tests of the HTML fallback. */
export const parseBestBuyHtml = (html: string): Listing[] => parseSearchHtml(bestbuy, htmlSpec, html);
