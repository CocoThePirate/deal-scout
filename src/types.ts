/** Shared domain types for deal-scout. */

export type Condition = 'new' | 'open-box' | 'refurbished' | 'used' | 'unknown';

export type ListingSource = 'json-ld' | 'embedded-json' | 'html' | 'api';

/** A single product offer extracted from a store. */
export interface Listing {
  /** Adapter id, e.g. `bestbuy`. */
  store: string;
  /** Human readable store name, e.g. `Best Buy`. */
  storeName: string;
  title: string;
  url: string;
  /** Current selling price, or null when the store did not expose one. */
  price: number | null;
  /** Strike-through / list / MSRP price, when shown. */
  originalPrice: number | null;
  currency: string;
  /** true = in stock, false = sold out, null = unknown. */
  inStock: boolean | null;
  availabilityText?: string;
  condition: Condition;
  /** Promo badges / coupon blurbs found next to the product. */
  promos: string[];
  /** Explicit promo codes found in those blurbs. */
  promoCodes: string[];
  /** Savings that are offered but NOT yet reflected in `price` (clip coupon, code). */
  couponSavings: number;
  sku?: string;
  image?: string;
  rating?: number;
  /** Which extraction strategy produced the listing. */
  source: ListingSource;
  /** Came from a product page the user pinned (`deal-scout track`), not from a search. */
  tracked?: boolean;
}

/** A listing that survived relevance filtering, with derived pricing fields. */
export interface RankedListing extends Listing {
  price: number;
  effectivePrice: number;
  /** Percent below `originalPrice` (0–100), when known. */
  discountPct: number | null;
  /** 0..1 how well the title matches the query. */
  relevance: number;
}

export interface RejectedListing {
  listing: Listing;
  reason: string;
}

export type SourceStatus = 'ok' | 'empty' | 'blocked' | 'robots' | 'error' | 'skipped';

/** Per-store / per-deal-source outcome, so users can see what was (not) checked. */
export interface SourceReport {
  id: string;
  name: string;
  status: SourceStatus;
  count: number;
  durationMs: number;
  message?: string;
  fromCache?: boolean;
}

export interface DealPost {
  source: string;
  sourceName: string;
  title: string;
  url: string;
  /** ISO timestamp. */
  postedAt: string;
  price: number | null;
  codes: string[];
  rebates: string[];
  allTimeLow: boolean;
  score?: number;
  community?: string;
  relevance: number;
}

export interface PromoCode {
  code: string;
  source: string;
  url: string;
  context: string;
}

export type Verdict = 'great' | 'fair' | 'inflated' | 'unknown';

export interface HistoryStats {
  /** Lowest daily-best price in the window. */
  low: number | null;
  /** Median of daily-best prices in the window. */
  median: number | null;
  /** Number of distinct days with data. */
  samples: number;
  windowDays: number;
}

export interface PriceAssessment {
  verdict: Verdict;
  /** 0–100, higher is a better deal. */
  score: number;
  confidence: 'low' | 'medium' | 'high';
  reasons: string[];
  msrp: number | null;
  history: HistoryStats;
}

export interface SearchResult {
  query: string;
  queryKey: string;
  searchedAt: string;
  /** Relevant listings, best effective price first (in-stock before sold-out). */
  listings: RankedListing[];
  rejected: RejectedListing[];
  best: RankedListing | null;
  assessment: PriceAssessment;
  deals: DealPost[];
  promoCodes: PromoCode[];
  /** Codes never seen before for this query (populated when results are persisted). */
  newPromoCodes: string[];
  stores: SourceReport[];
  dealSources: SourceReport[];
  /** One report per tracked product page checked for this query. */
  tracked: SourceReport[];
}

export type ProgressEvent =
  | { type: 'store'; report: SourceReport }
  | { type: 'deal-source'; report: SourceReport }
  | { type: 'tracked'; report: SourceReport }
  | { type: 'phase'; phase: 'stores' | 'deals' | 'ranking' | 'done' };
