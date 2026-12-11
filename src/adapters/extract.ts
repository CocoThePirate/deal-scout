/** Shared normalisation helpers used by every adapter. */
import type { Condition, Listing, ListingSource } from '../types.js';
import { couponSavings, extractPromoCodes } from '../deals/codes.js';
import { round2 } from '../util/price.js';
import { absoluteUrl, collapseWhitespace, unique } from '../util/text.js';
import type { RawListing, StoreAdapter } from './types.js';

/** Map free text or a schema.org itemCondition URL to our Condition enum. */
export function detectCondition(text: string | undefined | null): Condition {
  if (!text) return 'unknown';
  const t = text.toLowerCase();
  if (/open[\s-]?box/.test(t)) return 'open-box';
  if (/refurb|renewed|restored|reconditioned|certified\s+pre[\s-]?owned/.test(t)) return 'refurbished';
  if (/\bused\b|pre[\s-]?owned|usedcondition|damagedcondition|second[\s-]?hand/.test(t)) return 'used';
  if (/\bnew\b|newcondition|brand new/.test(t)) return 'new';
  return 'unknown';
}

/** Map availability text or a schema.org availability URL to in-stock true/false/null. */
export function detectStock(text: string | undefined | null): boolean | null {
  if (!text) return null;
  const t = text.toLowerCase();
  if (/outofstock|out of stock|sold\s*out|soldout|discontinued|unavailable|not available|currently unavailable|coming soon/.test(t)) {
    return false;
  }
  if (/instock|in stock|limitedavailability|onlineonly|instoreonly|add to cart|ships|shipping|arrives|available|in-stock|pick up|pickup|delivery/.test(t)) {
    return true;
  }
  if (/preorder|pre-order|backorder/.test(t)) return false;
  return null;
}

/** Turn a RawListing into a fully-populated Listing. */
export function finalizeListing(raw: RawListing, adapter: Pick<StoreAdapter, 'id' | 'name' | 'homepage'>, source: ListingSource): Listing {
  const title = collapseWhitespace(raw.title ?? '');
  const promos = unique((raw.promos ?? []).map(collapseWhitespace).filter((p) => p.length > 1 && p.length < 200));
  const price = raw.price != null && raw.price > 0 ? round2(raw.price) : null;
  let originalPrice = raw.originalPrice != null && raw.originalPrice > 0 ? round2(raw.originalPrice) : null;
  if (originalPrice != null && price != null && originalPrice <= price) originalPrice = null;
  let condition = raw.condition ?? 'unknown';
  if (condition === 'unknown' || condition === 'new') {
    const fromTitle = detectCondition(title);
    if (fromTitle !== 'unknown' && fromTitle !== 'new') condition = fromTitle;
  }
  const promoCodes = unique(promos.flatMap((p) => extractPromoCodes(p).map((c) => c.code)));
  return {
    store: adapter.id,
    storeName: adapter.name,
    title,
    url: absoluteUrl(raw.url, adapter.homepage),
    price,
    originalPrice,
    currency: raw.currency ?? 'USD',
    inStock: raw.inStock ?? (raw.availabilityText ? detectStock(raw.availabilityText) : null),
    availabilityText: raw.availabilityText ? collapseWhitespace(raw.availabilityText) : undefined,
    condition,
    promos,
    promoCodes,
    couponSavings: couponSavings(promos, price),
    sku: raw.sku,
    image: raw.image ? absoluteUrl(raw.image, adapter.homepage) || undefined : undefined,
    rating: raw.rating,
    source,
  };
}

/** Drop listings without a title/url and de-duplicate by URL (keeping the cheapest). */
export function dedupeListings(listings: Listing[]): Listing[] {
  const byUrl = new Map<string, Listing>();
  for (const l of listings) {
    if (!l.title || !l.url) continue;
    const key = l.url.replace(/[?#].*$/, '');
    const prev = byUrl.get(key);
    if (!prev || (l.price != null && (prev.price == null || l.price < prev.price))) byUrl.set(key, l);
  }
  return [...byUrl.values()];
}

/** Encode a query for `?q=` style search URLs (spaces as `+`). */
export function encodeQuery(q: string): string {
  return encodeURIComponent(q.trim()).replace(/%20/g, '+');
}
