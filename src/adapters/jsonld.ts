/**
 * schema.org JSON-LD extraction. Many retailers embed `Product` / `ItemList` structured
 * data for search engines; it is far more stable than CSS selectors, so every HTML
 * adapter tries it first.
 */
import type { CheerioAPI } from 'cheerio';
import { parsePrice } from '../util/price.js';
import { detectCondition, detectStock } from './extract.js';
import type { RawListing } from './types.js';

type Json = Record<string, unknown>;

const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const asArray = <T>(v: T | T[] | undefined | null): T[] => (v == null ? [] : Array.isArray(v) ? v : [v]);

function typesOf(node: Json): string[] {
  return asArray(node['@type'] as string | string[] | undefined).map((t) => String(t).replace(/^.*[/#]/, ''));
}

/** Parse every `<script type="application/ld+json">` block, tolerating minor breakage. */
export function extractJsonLd($: CheerioAPI): unknown[] {
  const out: unknown[] = [];
  $('script[type="application/ld+json"]').each((_, el) => {
    const raw = $(el).text().trim().replace(/^<!\[CDATA\[|\]\]>$/g, '');
    if (!raw) return;
    try {
      out.push(JSON.parse(raw));
    } catch {
      try {
        // Common breakage: raw newlines/tabs inside strings, trailing commas.
        out.push(JSON.parse(raw.replace(/[\u0000-\u001f]+/g, ' ').replace(/,\s*([}\]])/g, '$1')));
      } catch {
        /* ignore unparsable block */
      }
    }
  });
  return out;
}

/** Walk JSON-LD graphs (arrays, @graph, ItemList, ProductGroup variants) and yield Product nodes. */
export function findProductNodes(roots: unknown[]): Json[] {
  const products: Json[] = [];
  const seen = new Set<unknown>();
  const visit = (node: unknown, depth: number): void => {
    if (depth > 8 || node == null || seen.has(node)) return;
    if (Array.isArray(node)) {
      node.forEach((n) => visit(n, depth + 1));
      return;
    }
    if (!isObj(node)) return;
    seen.add(node);
    const types = typesOf(node);
    if (types.includes('Product') || types.includes('IndividualProduct')) {
      products.push(node);
      return;
    }
    if (types.includes('ProductGroup')) {
      const variants = asArray(node.hasVariant as unknown[]);
      if (variants.length) variants.forEach((v) => visit(isObj(v) ? { name: node.name, url: node.url, ...v } : v, depth + 1));
      else products.push(node);
      return;
    }
    if (node['@graph']) visit(node['@graph'], depth + 1);
    if (types.includes('ItemList') || node.itemListElement) {
      for (const el of asArray(node.itemListElement as unknown[])) {
        if (isObj(el) && el.item) visit(isObj(el.item) ? { url: el.url, ...el.item } : el.item, depth + 1);
        else visit(el, depth + 1);
      }
    }
  };
  roots.forEach((r) => visit(r, 0));
  return products;
}

function str(v: unknown): string | undefined {
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return String(v);
  if (isObj(v) && typeof v['@id'] === 'string') return v['@id'] as string;
  if (isObj(v) && typeof v.name === 'string') return v.name as string;
  return undefined;
}

interface OfferInfo {
  price: number | null;
  originalPrice: number | null;
  availability?: string;
  condition?: string;
  url?: string;
  currency?: string;
}

function readOffer(offer: Json): OfferInfo {
  let price = parsePrice(offer.price ?? offer.lowPrice);
  let originalPrice: number | null = null;
  for (const spec of asArray(offer.priceSpecification as Json | Json[])) {
    if (!isObj(spec)) continue;
    const type = String(spec.priceType ?? '');
    const value = parsePrice(spec.price);
    if (/ListPrice|StrikethroughPrice|MSRP|SRP/i.test(type)) originalPrice = Math.max(originalPrice ?? 0, value ?? 0) || null;
    else if (price == null && value != null) price = value;
  }
  if (originalPrice == null && offer.highPrice != null && offer['@type'] !== 'AggregateOffer') {
    originalPrice = parsePrice(offer.highPrice);
  }
  return {
    price,
    originalPrice,
    availability: str(offer.availability),
    condition: str(offer.itemCondition),
    url: str(offer.url),
    currency: str(offer.priceCurrency),
  };
}

/** Convert one schema.org Product node into a RawListing (cheapest offer wins). */
export function productNodeToRaw(node: Json): RawListing | null {
  const name = str(node.name);
  if (!name) return null;
  const offers = asArray(node.offers as Json | Json[]).flatMap((o) =>
    isObj(o) && asArray(o.offers as Json[]).length ? asArray(o.offers as Json[]) : [o],
  );
  const infos = offers.filter(isObj).map(readOffer);
  const priced = infos.filter((i) => i.price != null).sort((a, b) => (a.price ?? 0) - (b.price ?? 0));
  const offer: OfferInfo = priced[0] ?? infos[0] ?? { price: null, originalPrice: null };
  const rating = isObj(node.aggregateRating) ? Number(node.aggregateRating.ratingValue) : undefined;
  const image = asArray(node.image as unknown[]).map(str).find(Boolean);
  const conditionText = offer.condition ?? str(node.itemCondition);
  return {
    title: name.replace(/\s+/g, ' ').trim(),
    url: offer.url ?? str(node.url) ?? '',
    price: offer.price,
    originalPrice: offer.originalPrice,
    currency: offer.currency,
    availabilityText: offer.availability,
    inStock: detectStock(offer.availability),
    condition: conditionText ? detectCondition(conditionText) : undefined,
    sku: str(node.sku) ?? str(node.mpn) ?? str(node.productID),
    image,
    rating: Number.isFinite(rating) ? rating : undefined,
  };
}

export function jsonLdListings($: CheerioAPI): RawListing[] {
  return findProductNodes(extractJsonLd($))
    .map(productNodeToRaw)
    .filter((r): r is RawListing => r != null);
}
