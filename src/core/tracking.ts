/**
 * Tracked product pages: instead of (or in addition to) searching a store, check the exact
 * product pages the user pinned to a query.
 *
 * Why: many retailers disallow automated access to their *search* pages in robots.txt but
 * allow product pages, and a pinned URL is never the wrong product. Requests still go
 * through the polite HttpClient (robots.txt, throttling, cache, bot-wall detection).
 */
import * as cheerio from 'cheerio';
import type { CheerioAPI } from 'cheerio';
import { finalizeListing, detectCondition, detectStock } from '../adapters/extract.js';
import { jsonLdListings } from '../adapters/jsonld.js';
import type { RawListing, StoreAdapter } from '../adapters/types.js';
import type { TrackedUrl } from '../db/database.js';
import type { HttpClient } from '../http/client.js';
import { describeError } from '../http/errors.js';
import type { Listing, ListingSource, SourceReport } from '../types.js';
import { parsePrice } from '../util/price.js';
import { collapseWhitespace } from '../util/text.js';
import { isSameSite, urlIdentity } from '../util/url.js';

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface StoreRef {
  id: string;
  name: string;
  homepage: string;
}

/** Map a URL to a known adapter (for a nice store name), or to its hostname. */
export function storeForUrl(url: string, adapters: readonly Pick<StoreAdapter, 'id' | 'name' | 'homepage'>[]): StoreRef {
  const known = adapters.find((a) => isSameSite(url, a.homepage));
  if (known) return { id: known.id, name: known.name, homepage: known.homepage };
  const u = new URL(url);
  const host = u.hostname.replace(/^www\./, '');
  return { id: host, name: host, homepage: u.origin };
}

/** Walmart-style Next.js product payload: props.pageProps.initialData.data.product. */
function nextDataProduct($: CheerioAPI): RawListing | null {
  const raw = $('script#__NEXT_DATA__').first().text();
  if (!raw) return null;
  let data: Json;
  try {
    data = JSON.parse(raw) as Json;
  } catch {
    return null;
  }
  const p: Json | undefined = data?.props?.pageProps?.initialData?.data?.product;
  if (!p?.name) return null;
  const pi: Json = p.priceInfo ?? {};
  const availability: string | undefined = p.availabilityStatus ?? p.availabilityStatusV2?.value;
  return {
    title: String(p.name),
    url: String(p.canonicalUrl ?? ''),
    price: parsePrice(pi.currentPrice?.price) ?? parsePrice(pi.currentPrice?.priceString),
    originalPrice: parsePrice(pi.wasPrice?.price) ?? parsePrice(pi.listPrice?.price),
    availabilityText: availability ? availability.replace(/_/g, ' ') : undefined,
    inStock: availability ? detectStock(availability.replace(/_/g, ' ')) : null,
    condition: p.conditionV2?.text ? detectCondition(String(p.conditionV2.text)) : undefined,
    sku: p.usItemId ? String(p.usItemId) : undefined,
  };
}

/** Open Graph / schema.org microdata fallback used by many smaller shops. */
function metaProduct($: CheerioAPI): RawListing | null {
  const meta = (sel: string) => $(sel).first().attr('content')?.trim();
  const price =
    parsePrice(meta('meta[property="product:price:amount"]')) ??
    parsePrice(meta('meta[property="og:price:amount"]')) ??
    parsePrice(meta('meta[itemprop="price"]')) ??
    parsePrice($('[itemprop="price"]').first().attr('content'));
  if (price == null) return null;
  const availability =
    meta('meta[property="product:availability"]') ??
    meta('meta[property="og:availability"]') ??
    $('[itemprop="availability"]').first().attr('href') ??
    $('[itemprop="availability"]').first().attr('content');
  const title = meta('meta[property="og:title"]') ?? collapseWhitespace($('h1').first().text()) ?? collapseWhitespace($('title').text());
  return {
    title: title || collapseWhitespace($('title').text()),
    url: '',
    price,
    originalPrice: parsePrice(meta('meta[property="product:original_price:amount"]')),
    availabilityText: availability,
    inStock: availability ? detectStock(availability) : null,
    condition: meta('meta[property="product:condition"]') ? detectCondition(meta('meta[property="product:condition"]')) : undefined,
  };
}

/**
 * Extract the product on a product page. Tries JSON-LD (preferring the Product whose URL
 * matches the page), then embedded Next.js data, then price meta tags.
 */
export function parseProductPage(html: string, pageUrl: string, store: StoreRef): Listing | null {
  const $ = cheerio.load(html);
  const strategies: Array<[ListingSource, () => RawListing | null]> = [
    [
      'json-ld',
      () => {
        const products = jsonLdListings($).filter((p) => p.price != null);
        const id = urlIdentity(pageUrl);
        return products.find((p) => p.url && urlIdentity(new URL(p.url, pageUrl).toString()) === id) ?? products[0] ?? null;
      },
    ],
    ['embedded-json', () => nextDataProduct($)],
    ['html', () => metaProduct($)],
  ];
  for (const [source, run] of strategies) {
    let raw: RawListing | null = null;
    try {
      raw = run();
    } catch {
      raw = null;
    }
    if (!raw || raw.price == null) continue;
    const title = raw.title || collapseWhitespace($('h1').first().text()) || collapseWhitespace($('title').text());
    // Always report the URL the user pinned, not whatever canonical URL the page declares.
    const listing = finalizeListing({ ...raw, title, url: pageUrl }, store, source);
    return { ...listing, url: pageUrl, tracked: true };
  }
  return null;
}

export interface TrackedCheck {
  tracked: TrackedUrl;
  listing: Listing | null;
  report: SourceReport;
}

/** Fetch and parse one tracked page, turning every failure into a report instead of an exception. */
export async function checkTrackedUrl(
  http: HttpClient,
  tracked: TrackedUrl,
  adapters: readonly Pick<StoreAdapter, 'id' | 'name' | 'homepage'>[],
): Promise<TrackedCheck> {
  const started = Date.now();
  const store = storeForUrl(tracked.url, adapters);
  const base = { id: `tracked-${tracked.id}`, name: `${store.name} page` };
  try {
    const res = await http.get(tracked.url, { kind: 'page' });
    const listing = parseProductPage(res.body, tracked.url, store);
    if (!listing) {
      return {
        tracked,
        listing: null,
        report: { ...base, status: 'empty', count: 0, durationMs: Date.now() - started, message: 'no price in the page HTML (it may be loaded by JavaScript)' },
      };
    }
    return { tracked, listing, report: { ...base, status: 'ok', count: 1, durationMs: Date.now() - started, fromCache: res.fromCache } };
  } catch (err) {
    const { status, message } = describeError(err);
    return { tracked, listing: null, report: { ...base, status, count: 0, durationMs: Date.now() - started, message } };
  }
}
