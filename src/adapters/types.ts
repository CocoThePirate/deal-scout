import type { HttpClient } from '../http/client.js';
import type { Listing } from '../types.js';

export interface AdapterContext {
  http: HttpClient;
  /** Max listings to return. */
  limit: number;
  env: Record<string, string | undefined>;
}

/**
 * Everything a store integration must implement. Most stores can be declared with
 * `defineHtmlAdapter` (see ./define.ts) in ~20 lines; fully custom adapters (official
 * APIs, unusual markup) implement `search` directly.
 */
export interface StoreAdapter {
  /** Stable, lowercase id used on the CLI (`--stores bestbuy,amazon`). */
  readonly id: string;
  readonly name: string;
  /** Store homepage, used for robots.txt checks and display. */
  readonly homepage: string;
  /** `scrape` adapters respect robots.txt; `api` adapters use an official API. */
  readonly kind: 'scrape' | 'api' | 'hybrid';
  /** Short note shown by `deal-scout stores`. */
  readonly notes?: string;
  /** The URL that would be requested for a query (used by `stores` / robots preview). */
  searchUrl(query: string, env: Record<string, string | undefined>): string;
  /** Return `true`, or a human readable reason the adapter cannot run (e.g. missing API key). */
  isAvailable?(env: Record<string, string | undefined>): true | string;
  search(query: string, ctx: AdapterContext): Promise<Listing[]>;
}

/** What an extraction strategy returns before normalisation. */
export interface RawListing {
  title: string;
  url: string;
  price?: number | null;
  originalPrice?: number | null;
  currency?: string;
  inStock?: boolean | null;
  availabilityText?: string;
  condition?: Listing['condition'];
  promos?: string[];
  sku?: string;
  image?: string;
  rating?: number;
}
