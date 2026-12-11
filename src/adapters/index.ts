import { amazon } from './amazon.js';
import { bestbuy } from './bestbuy.js';
import { bhphoto } from './bhphoto.js';
import { ebay } from './ebay.js';
import { microcenter } from './microcenter.js';
import { newegg } from './newegg.js';
import { rei } from './rei.js';
import { target } from './target.js';
import type { StoreAdapter } from './types.js';
import { walmart } from './walmart.js';

export { defineHtmlAdapter, parseSearchHtml, selectorListings } from './define.js';
export type { HtmlAdapterSpec, SelectorSpec } from './define.js';
export type { AdapterContext, RawListing, StoreAdapter } from './types.js';

/** Registry of built-in adapters. Order = display order. */
export const ALL_ADAPTERS: readonly StoreAdapter[] = [bestbuy, ebay, amazon, target, walmart, newegg, bhphoto, microcenter, rei];

export function getAdapters(ids?: string[]): StoreAdapter[] {
  if (!ids || ids.length === 0) return [...ALL_ADAPTERS];
  const wanted = ids.map((s) => s.trim().toLowerCase()).filter(Boolean);
  const unknown = wanted.filter((id) => !ALL_ADAPTERS.some((a) => a.id === id));
  if (unknown.length) {
    throw new Error(`Unknown store(s): ${unknown.join(', ')}. Available: ${ALL_ADAPTERS.map((a) => a.id).join(', ')}`);
  }
  return ALL_ADAPTERS.filter((a) => wanted.includes(a.id));
}
