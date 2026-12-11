/**
 * `defineHtmlAdapter` turns a small declarative spec into a full StoreAdapter.
 *
 * Extraction strategies run in order and the first that yields priced listings wins:
 *   1. `extractEmbedded` — site-specific embedded JSON (e.g. `__NEXT_DATA__`)
 *   2. schema.org JSON-LD `Product` / `ItemList` blocks
 *   3. CSS `selectors` fallback
 */
import * as cheerio from 'cheerio';
import type { CheerioAPI, Cheerio } from 'cheerio';
import type { AnyNode } from 'domhandler';
import type { Listing, ListingSource } from '../types.js';
import { joinSplitPrice, parsePrice } from '../util/price.js';
import { collapseWhitespace } from '../util/text.js';
import { dedupeListings, detectCondition, detectStock, finalizeListing } from './extract.js';
import { jsonLdListings } from './jsonld.js';
import type { AdapterContext, RawListing, StoreAdapter } from './types.js';

export interface SelectorSpec {
  /** One element per product card. */
  item: string;
  title: string;
  /** Optional brand element shown separately from the title (prepended when missing from it). */
  brand?: string;
  /** Anchor for the product URL (defaults to `title`, then the first `a[href]`). */
  link?: string;
  /** Element whose text (or `content` / `data-price` attribute) is the price. */
  price: string;
  /** Optional split price: whole-dollar and cents elements. */
  priceWhole?: string;
  priceFraction?: string;
  originalPrice?: string;
  /** Promo badges / coupon blurbs (all matches are collected). */
  badge?: string;
  stock?: string;
  condition?: string;
  image?: string;
  sku?: string;
  /** Cards matching this selector (inside the item) are skipped, e.g. sponsored ads. */
  skip?: string;
}

export interface HtmlAdapterSpec {
  id: string;
  name: string;
  homepage: string;
  notes?: string;
  searchUrl: (query: string) => string;
  selectors?: SelectorSpec;
  /** Set false to skip the JSON-LD strategy. */
  jsonLd?: boolean;
  extractEmbedded?: ($: CheerioAPI, html: string) => RawListing[] | null;
  /** Final per-listing tweak (e.g. canonicalise URLs). */
  postProcess?: (listing: Listing) => Listing | null;
}

function textOf($el: Cheerio<AnyNode>): string {
  return collapseWhitespace($el.first().text());
}

function priceOf($el: Cheerio<AnyNode>): number | null {
  if ($el.length === 0) return null;
  const first = $el.first();
  return (
    parsePrice(first.attr('content')) ??
    parsePrice(first.attr('data-price')) ??
    parsePrice(first.attr('aria-label')) ??
    parsePrice(textOf(first))
  );
}

/** Generic selector-driven extraction, exported so custom adapters can reuse it. */
export function selectorListings($: CheerioAPI, s: SelectorSpec): RawListing[] {
  const out: RawListing[] = [];
  $(s.item).each((_, el) => {
    const card = $(el);
    if (s.skip && card.find(s.skip).length) return;
    const titleEl = card.find(s.title).first();
    // Prefer visible text: title attributes are often generic ("View Details").
    let title = textOf(titleEl) || collapseWhitespace(titleEl.attr('title') ?? titleEl.attr('data-name') ?? '');
    const brand = s.brand ? textOf(card.find(s.brand)) : '';
    if (brand && title && !title.toLowerCase().includes(brand.toLowerCase())) title = `${brand} ${title}`;
    const linkEl = s.link ? card.find(s.link).first() : titleEl.is('a') ? titleEl : titleEl.closest('a').length ? titleEl.closest('a') : card.find('a[href]').first();
    const url = linkEl.attr('href') ?? card.find('a[href]').first().attr('href') ?? '';
    let price = priceOf(card.find(s.price));
    if (price == null && s.priceWhole) {
      price = joinSplitPrice(textOf(card.find(s.priceWhole)), s.priceFraction ? textOf(card.find(s.priceFraction)) : undefined);
    }
    const promos: string[] = [];
    let badgeStock = '';
    if (s.badge) {
      card.find(s.badge).each((__, b) => {
        const t = collapseWhitespace($(b).text());
        // Short badges like "OUT OF STOCK" describe availability, not a promotion.
        if (t.length < 30 && detectStock(t) !== null && !/save|off|coupon|code|deal/i.test(t)) badgeStock = t;
        else promos.push(t);
      });
    }
    const stockText = (s.stock ? textOf(card.find(s.stock)) : '') || badgeStock;
    const conditionText = s.condition ? textOf(card.find(s.condition)) : '';
    const img = s.image ? card.find(s.image).first() : null;
    out.push({
      title,
      url,
      price,
      originalPrice: s.originalPrice ? priceOf(card.find(s.originalPrice)) : null,
      promos,
      availabilityText: stockText || undefined,
      inStock: stockText ? detectStock(stockText) : null,
      condition: conditionText ? detectCondition(conditionText) : undefined,
      image: img?.attr('src') ?? img?.attr('data-src') ?? undefined,
      sku: s.sku ? card.find(s.sku).first().text().trim() || card.attr(s.sku) : undefined,
    });
  });
  return out;
}

export function defineHtmlAdapter(spec: HtmlAdapterSpec): StoreAdapter {
  const adapter: StoreAdapter = {
    id: spec.id,
    name: spec.name,
    homepage: spec.homepage,
    kind: 'scrape',
    notes: spec.notes,
    searchUrl: (q) => spec.searchUrl(q),
    async search(query: string, ctx: AdapterContext): Promise<Listing[]> {
      const res = await ctx.http.get(spec.searchUrl(query), { kind: 'page' });
      return parseSearchHtml(adapter, spec, res.body).slice(0, ctx.limit);
    },
  };
  return adapter;
}

/** Run the extraction strategies over a search-results HTML document. */
export function parseSearchHtml(adapter: Pick<StoreAdapter, 'id' | 'name' | 'homepage'>, spec: HtmlAdapterSpec, html: string): Listing[] {
  const $ = cheerio.load(html);
  const strategies: Array<[ListingSource, () => RawListing[] | null]> = [
    ['embedded-json', () => (spec.extractEmbedded ? spec.extractEmbedded($, html) : null)],
    ['json-ld', () => (spec.jsonLd === false ? null : jsonLdListings($))],
    ['html', () => (spec.selectors ? selectorListings($, spec.selectors) : null)],
  ];
  for (const [source, run] of strategies) {
    let raws: RawListing[] | null = null;
    try {
      raws = run();
    } catch {
      raws = null; // a broken strategy should never sink the others
    }
    if (!raws || raws.length === 0) continue;
    let listings = dedupeListings(raws.map((r) => finalizeListing(r, adapter, source)));
    if (spec.postProcess) listings = listings.map(spec.postProcess).filter((l): l is Listing => l != null);
    if (listings.some((l) => l.price != null)) return listings;
  }
  return [];
}
