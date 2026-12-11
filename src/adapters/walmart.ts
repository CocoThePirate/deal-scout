import type { CheerioAPI } from 'cheerio';
import { parsePrice } from '../util/price.js';
import { detectCondition, detectStock, encodeQuery } from './extract.js';
import { defineHtmlAdapter } from './define.js';
import type { RawListing } from './types.js';

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Walmart server-renders search results into a Next.js `__NEXT_DATA__` JSON blob. */
export function walmartNextData($: CheerioAPI): RawListing[] | null {
  const raw = $('script#__NEXT_DATA__').first().text();
  if (!raw) return null;
  const data = JSON.parse(raw) as Json;
  const stacks: Json[] = data?.props?.pageProps?.initialData?.searchResult?.itemStacks ?? [];
  const items: Json[] = stacks.flatMap((s) => (Array.isArray(s.items) ? s.items : []));
  return items
    .filter((i) => i && (i.__typename === 'Product' || (i.name && i.canonicalUrl)) && !i.isSponsoredFlag)
    .map((i): RawListing => {
      const pi: Json = i.priceInfo ?? {};
      const availability: string | undefined = i.availabilityStatusV2?.display ?? i.availabilityStatusDisplayValue;
      const conditionText: string | undefined = i.conditionV2?.text ?? i.condition;
      const promos: string[] = [
        ...((i.badges?.flags ?? []) as Json[]).map((f) => String(f.text ?? '')),
        ...((i.badges?.tags ?? []) as Json[]).map((t) => String(t.text ?? '')),
        ...(pi.savings ? [String(pi.savings)] : []),
      ].filter(Boolean);
      return {
        title: String(i.name ?? ''),
        url: String(i.canonicalUrl ?? ''),
        price: parsePrice(pi.currentPrice?.price) ?? parsePrice(pi.linePrice) ?? parsePrice(i.price),
        originalPrice: parsePrice(pi.wasPrice?.price ?? pi.wasPrice) ?? parsePrice(pi.listPrice),
        availabilityText: availability,
        inStock: availability ? detectStock(availability) : null,
        condition: conditionText ? detectCondition(conditionText) : undefined,
        promos,
        image: i.imageInfo?.thumbnailUrl ?? i.image,
        rating: typeof i.averageRating === 'number' ? i.averageRating : undefined,
        sku: i.usItemId ? String(i.usItemId) : undefined,
      };
    });
}

export const walmart = defineHtmlAdapter({
  id: 'walmart',
  name: 'Walmart',
  homepage: 'https://www.walmart.com',
  notes: 'Search page (__NEXT_DATA__). Walmart\'s robots.txt disallows /search, so this adapter is skipped unless --ignore-robots is set.',
  searchUrl: (q) => `https://www.walmart.com/search?q=${encodeQuery(q)}`,
  extractEmbedded: walmartNextData,
  selectors: {
    item: '[data-item-id]',
    title: '[data-automation-id="product-title"]',
    link: 'a[link-identifier]',
    price: '[data-automation-id="product-price"]',
    badge: '[data-testid="badgeTagComponent"]',
  },
});
