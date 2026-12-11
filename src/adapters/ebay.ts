/**
 * eBay via the official Browse API (https://developer.ebay.com/api-docs/buy/browse/overview.html).
 * Needs a free developer keyset: EBAY_CLIENT_ID + EBAY_CLIENT_SECRET (production "App ID"/"Cert ID").
 *
 * Only fixed-price ("Buy It Now") listings are used — an auction's current bid isn't a price —
 * and sellers below a feedback threshold are skipped so the marketplace stays "reputable".
 */
import { clientCredentialsToken } from '../http/oauth.js';
import type { Condition, Listing } from '../types.js';
import { parsePrice, round2 } from '../util/price.js';
import { dedupeListings, finalizeListing } from './extract.js';
import type { AdapterContext, StoreAdapter } from './types.js';

const API = 'https://api.ebay.com';
const SCOPE = 'https://api.ebay.com/oauth/api_scope';

/** Skip sellers below this positive-feedback percentage (or with very little history). */
export const MIN_SELLER_FEEDBACK_PCT = 97;
export const MIN_SELLER_FEEDBACK_SCORE = 50;

interface Money {
  value?: string;
  currency?: string;
}

export interface EbayItemSummary {
  itemId: string;
  title: string;
  price?: Money;
  marketingPrice?: { originalPrice?: Money; discountPercentage?: string };
  condition?: string;
  conditionId?: string;
  itemWebUrl?: string;
  image?: { imageUrl?: string };
  seller?: { username?: string; feedbackPercentage?: string; feedbackScore?: number };
  buyingOptions?: string[];
  shippingOptions?: Array<{ shippingCostType?: string; shippingCost?: Money }>;
}

/** eBay condition ids: 1000 New, 1500/1750 New other/with defects, 2000–2500 refurbished, 3000+ used. */
export function ebayCondition(conditionId?: string, label?: string): Condition {
  const id = Number(conditionId);
  if (id === 1000) return 'new';
  if (id === 1500 || id === 1750) return 'open-box';
  if (id >= 2000 && id < 3000) return 'refurbished';
  if (id >= 3000) return 'used';
  if (label && /new/i.test(label)) return 'new';
  return 'unknown';
}

export function ebaySearchUrl(query: string, limit = 25): string {
  const params = new URLSearchParams({
    q: query.trim(),
    limit: String(limit),
    filter: 'buyingOptions:{FIXED_PRICE},priceCurrency:USD',
  });
  return `${API}/buy/browse/v1/item_summary/search?${params}`;
}

export function ebayListings(items: EbayItemSummary[], adapter: Pick<StoreAdapter, 'id' | 'name' | 'homepage'>): Listing[] {
  const out: Listing[] = [];
  for (const item of items) {
    if (!item.buyingOptions?.includes('FIXED_PRICE')) continue;
    const feedbackPct = Number(item.seller?.feedbackPercentage);
    const feedbackScore = item.seller?.feedbackScore ?? 0;
    if (!(feedbackPct >= MIN_SELLER_FEEDBACK_PCT) || feedbackScore < MIN_SELLER_FEEDBACK_SCORE) continue;

    const itemPrice = parsePrice(item.price?.value);
    if (itemPrice == null) continue;
    // Effective cost includes shipping (when eBay states a fixed cost).
    const shipping = parsePrice(item.shippingOptions?.find((s) => s.shippingCost)?.shippingCost?.value) ?? 0;
    const price = round2(itemPrice + shipping);
    const original = parsePrice(item.marketingPrice?.originalPrice?.value);

    const promos = [
      `Seller ${item.seller?.username ?? 'unknown'} (${feedbackPct}% positive)`,
      ...(shipping > 0 ? [`incl. $${shipping.toFixed(2)} shipping`] : []),
    ];
    out.push(
      finalizeListing(
        {
          title: item.title,
          url: item.itemWebUrl ?? `https://www.ebay.com/itm/${encodeURIComponent(item.itemId)}`,
          price,
          originalPrice: original, // eBay's stated list price; shipping only affects what you pay
          inStock: true, // the Browse API only returns purchasable listings
          condition: ebayCondition(item.conditionId, item.condition),
          promos,
          sku: item.itemId,
          image: item.image?.imageUrl,
        },
        adapter,
        'api',
      ),
    );
  }
  return dedupeListings(out);
}

export const ebay: StoreAdapter = {
  id: 'ebay',
  name: 'eBay',
  homepage: 'https://www.ebay.com',
  kind: 'api',
  notes: `Official Browse API (free key: EBAY_CLIENT_ID / EBAY_CLIENT_SECRET). Buy-It-Now only; sellers below ${MIN_SELLER_FEEDBACK_PCT}% positive feedback are skipped.`,
  searchUrl: (q) => ebaySearchUrl(q),
  isAvailable(env) {
    return env.EBAY_CLIENT_ID && env.EBAY_CLIENT_SECRET ? true : 'set EBAY_CLIENT_ID and EBAY_CLIENT_SECRET to enable';
  },
  async search(query: string, ctx: AdapterContext): Promise<Listing[]> {
    const token = await clientCredentialsToken(ctx.http, {
      provider: 'eBay',
      tokenUrl: `${API}/identity/v1/oauth2/token`,
      clientId: ctx.env.EBAY_CLIENT_ID!,
      clientSecret: ctx.env.EBAY_CLIENT_SECRET!,
      body: `grant_type=client_credentials&scope=${encodeURIComponent(SCOPE)}`,
    });
    const data = await ctx.http.getJson<{ itemSummaries?: EbayItemSummary[] }>(ebaySearchUrl(query), {
      kind: 'api',
      headers: { authorization: `Bearer ${token}`, 'x-ebay-c-marketplace-id': 'EBAY_US' },
    });
    return ebayListings(data.itemSummaries ?? [], ebay).slice(0, ctx.limit);
  },
};
