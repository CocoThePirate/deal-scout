/**
 * DealScout — the orchestration layer shared by the CLI and the web dashboard:
 * run store adapters + deal sources concurrently, rank, score against history, persist.
 */
import * as cheerio from 'cheerio';
import { ALL_ADAPTERS } from '../adapters/index.js';
import { finalizeListing } from '../adapters/extract.js';
import { jsonLdListings } from '../adapters/jsonld.js';
import type { StoreAdapter } from '../adapters/types.js';
import { DealScoutDB } from '../db/database.js';
import { ALL_DEAL_SOURCES, findDeals } from '../deals/index.js';
import type { DealSource } from '../deals/types.js';
import { HttpClient } from '../http/client.js';
import { describeError, NoResultsHint } from '../http/errors.js';
import { rankListings } from '../matcher/match.js';
import { assessPrice } from '../matcher/score.js';
import type { Listing, ProgressEvent, PromoCode, SearchResult, SourceReport } from '../types.js';
import { queryKey } from '../util/text.js';

export interface DealScoutOptions {
  db: DealScoutDB;
  http: HttpClient;
  adapters?: readonly StoreAdapter[];
  dealSources?: readonly DealSource[];
  env?: Record<string, string | undefined>;
  /** Clock injection for deterministic tests. */
  now?: () => Date;
}

export interface SearchOptions {
  /** Adapter ids to query (default: all). */
  stores?: string[];
  condition?: 'new' | 'any';
  /** Also search community deal sources (default true). */
  deals?: boolean;
  /** Max listings per store (default 12). */
  limitPerStore?: number;
  /** Fetch product pages for top listings missing MSRP (JSON-LD), slower. */
  deep?: boolean;
  /** Save results to price history (default true). */
  persist?: boolean;
  /** Days of history used for the verdict (default 90). */
  historyDays?: number;
  onProgress?: (event: ProgressEvent) => void;
}

/** True when `url` is http(s) and on the same registrable site as `homepage` (e.g. www.newegg.com ↔ newegg.com). */
export function isSameSite(url: string, homepage: string): boolean {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    const site = new URL(homepage).hostname.replace(/^www\./, '');
    return u.hostname === site || u.hostname.endsWith(`.${site}`);
  } catch {
    return false;
  }
}

/** Run async tasks with bounded concurrency, preserving order. */
async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return out;
}

export class DealScout {
  readonly db: DealScoutDB;
  readonly http: HttpClient;
  readonly adapters: readonly StoreAdapter[];
  readonly dealSources: readonly DealSource[];
  readonly env: Record<string, string | undefined>;
  private readonly now: () => Date;

  constructor(opts: DealScoutOptions) {
    this.db = opts.db;
    this.http = opts.http;
    this.adapters = opts.adapters ?? ALL_ADAPTERS;
    this.dealSources = opts.dealSources ?? ALL_DEAL_SOURCES;
    this.env = opts.env ?? process.env;
    this.now = opts.now ?? (() => new Date());
  }

  private selectAdapters(ids?: string[]): StoreAdapter[] {
    if (!ids || ids.length === 0) return [...this.adapters];
    const wanted = new Set(ids.map((s) => s.trim().toLowerCase()));
    const unknown = [...wanted].filter((id) => !this.adapters.some((a) => a.id === id));
    if (unknown.length) throw new Error(`Unknown store(s): ${unknown.join(', ')}. Run "deal-scout stores" to list them.`);
    return this.adapters.filter((a) => wanted.has(a.id));
  }

  private async runAdapter(adapter: StoreAdapter, query: string, limit: number): Promise<{ listings: Listing[]; report: SourceReport }> {
    const started = Date.now();
    const available = adapter.isAvailable?.(this.env) ?? true;
    if (available !== true) {
      return {
        listings: [],
        report: { id: adapter.id, name: adapter.name, status: 'skipped', count: 0, durationMs: 0, message: available },
      };
    }
    try {
      const listings = await adapter.search(query, { http: this.http, limit, env: this.env });
      return {
        listings,
        report: {
          id: adapter.id,
          name: adapter.name,
          status: listings.length ? 'ok' : 'empty',
          count: listings.length,
          durationMs: Date.now() - started,
        },
      };
    } catch (err) {
      if (err instanceof NoResultsHint) {
        return { listings: [], report: { id: adapter.id, name: adapter.name, status: 'empty', count: 0, durationMs: Date.now() - started, message: err.message } };
      }
      const { status, message } = describeError(err);
      return { listings: [], report: { id: adapter.id, name: adapter.name, status, count: 0, durationMs: Date.now() - started, message } };
    }
  }

  /**
   * Fill in MSRP/availability from a product page's JSON-LD (used by `--deep`). Only URLs on the
   * listing's own store domain are fetched — scraped hrefs must never steer requests elsewhere
   * (e.g. to hosts on your local network).
   */
  private async enrich(listing: Listing): Promise<Listing> {
    const adapter = this.adapters.find((a) => a.id === listing.store);
    if (!adapter || !isSameSite(listing.url, adapter.homepage)) return listing;
    try {
      const res = await this.http.get(listing.url, { kind: 'page' });
      const product = jsonLdListings(cheerio.load(res.body))[0];
      if (!product) return listing;
      const enriched = finalizeListing({ ...product, title: listing.title, url: listing.url }, { id: listing.store, name: listing.storeName, homepage: listing.url }, listing.source);
      return {
        ...listing,
        price: listing.price ?? enriched.price,
        originalPrice: listing.originalPrice ?? enriched.originalPrice,
        inStock: listing.inStock ?? enriched.inStock,
        condition: listing.condition === 'unknown' ? enriched.condition : listing.condition,
      };
    } catch {
      return listing;
    }
  }

  async search(query: string, opts: SearchOptions = {}): Promise<SearchResult> {
    const q = query.trim();
    if (!q) throw new Error('Search query must not be empty');
    const key = queryKey(q);
    const emit = opts.onProgress ?? (() => {});
    const adapters = this.selectAdapters(opts.stores);
    const limit = opts.limitPerStore ?? 12;

    emit({ type: 'phase', phase: 'stores' });
    const storeRuns = mapLimit(adapters, 4, async (a) => {
      const r = await this.runAdapter(a, q, limit);
      emit({ type: 'store', report: r.report });
      return r;
    });
    const dealsRun =
      opts.deals === false
        ? Promise.resolve({ posts: [], codes: [] as PromoCode[], reports: [] as SourceReport[] })
        : findDeals(q, {
            http: this.http,
            env: this.env,
            sources: this.dealSources,
            now: this.now(),
            maxAgeDays: Number(this.env.DEAL_SCOUT_MAX_DEAL_AGE_DAYS) || 60,
            onReport: (report) => emit({ type: 'deal-source', report }),
          });

    const [runs, deals] = await Promise.all([storeRuns, dealsRun]);
    emit({ type: 'phase', phase: 'ranking' });

    let all = runs.flatMap((r) => r.listings);
    if (opts.deep) {
      const firstPass = rankListings(q, all, { condition: opts.condition });
      const needs = new Set(firstPass.ranked.filter((l) => l.originalPrice == null).slice(0, 6).map((l) => l.url));
      all = await Promise.all(all.map((l) => (needs.has(l.url) ? this.enrich(l) : l)));
    }

    const { ranked, rejected, msrp } = rankListings(q, all, { condition: opts.condition });
    const best = ranked.find((l) => l.inStock !== false) ?? null;
    const history = this.db.historyStats(key, opts.historyDays ?? 90, { condition: opts.condition ?? 'new', now: this.now() });
    const assessment = assessPrice(best, { msrp, history });

    // Promo codes: from store badges first, then community posts.
    const promoCodes = new Map<string, PromoCode>();
    for (const l of ranked) {
      for (const code of l.promoCodes) {
        if (!promoCodes.has(code)) {
          promoCodes.set(code, { code, source: l.storeName, url: l.url, context: l.promos.find((p) => p.includes(code)) ?? '' });
        }
      }
    }
    for (const c of deals.codes) if (!promoCodes.has(c.code)) promoCodes.set(c.code, c);

    const result: SearchResult = {
      query: q,
      queryKey: key,
      searchedAt: this.now().toISOString(),
      listings: ranked,
      rejected,
      best,
      assessment,
      deals: deals.posts,
      promoCodes: [...promoCodes.values()],
      newPromoCodes: [],
      stores: runs.map((r) => r.report),
      dealSources: deals.reports,
    };

    if (opts.persist !== false) {
      result.newPromoCodes = this.db.recordSearch(result).newPromoCodes;
    } else {
      const known = new Set(this.db.knownPromoCodes(key).map((c) => c.code));
      result.newPromoCodes = result.promoCodes.map((c) => c.code).filter((c) => !known.has(c));
    }
    emit({ type: 'phase', phase: 'done' });
    return result;
  }
}
