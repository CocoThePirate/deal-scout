/**
 * Relevance filtering + ranking pipeline:
 *   title match → accessory filter → condition filter → price outliers → rank by effective price
 */
import type { Listing, RankedListing, RejectedListing } from '../types.js';
import { discountPercent, round2 } from '../util/price.js';
import { detectAccessory } from './accessory.js';
import { classifyOutliers } from './outliers.js';
import { estimateMsrp } from './score.js';
import { matchTitle, profileQuery, type QueryProfile } from './tokens.js';

export const MIN_RELEVANCE = 0.6;

export interface RankOptions {
  /** `new` (default) keeps new + unknown condition; `any` keeps open-box/refurb/used too. */
  condition?: 'new' | 'any';
  minRelevance?: number;
}

export interface RankResult {
  ranked: RankedListing[];
  rejected: RejectedListing[];
  msrp: number | null;
}

/** Relevance of a title to a query (0..1), or null when it fails a hard requirement. */
export function relevanceOf(profile: QueryProfile, title: string, minRelevance = MIN_RELEVANCE): { relevance: number; reason?: string } {
  const m = matchTitle(profile, title);
  const missingHard = m.missing.filter((x) => profile.models.includes(x) || profile.variants.includes(x));
  if (missingHard.length) return { relevance: m.score, reason: `not a match (missing "${missingHard.join('", "')}")` };
  if (m.variantMismatch) return { relevance: m.score, reason: `different variant ("${m.variantMismatch}")` };
  const threshold = profile.models.length || profile.variants.length ? minRelevance : Math.max(minRelevance, 0.75);
  if (m.score < threshold) return { relevance: m.score, reason: `low relevance (${Math.round(m.score * 100)}%)` };
  return { relevance: m.score };
}

export function anchorsFor(profile: QueryProfile): string[] {
  return [...profile.models, ...profile.variants, ...profile.words];
}

export function rankListings(query: string, listings: Listing[], opts: RankOptions = {}): RankResult {
  const profile = profileQuery(query);
  const anchors = anchorsFor(profile);
  const rejected: RejectedListing[] = [];
  const candidates: Array<{ listing: Listing; relevance: number }> = [];

  const pinned: Listing[] = [];
  for (const listing of listings) {
    if (listing.price == null) {
      rejected.push({ listing, reason: 'no price shown' });
      continue;
    }
    // The user chose this exact page — trust it rather than second-guessing the title.
    if (listing.tracked) {
      pinned.push(listing);
      continue;
    }
    const rel = relevanceOf(profile, listing.title, opts.minRelevance);
    if (rel.reason) {
      rejected.push({ listing, reason: rel.reason });
      continue;
    }
    const acc = detectAccessory(listing.title, profile.tokens, anchors);
    if (acc.accessory) {
      rejected.push({ listing, reason: acc.reason ?? 'accessory' });
      continue;
    }
    if ((opts.condition ?? 'new') === 'new' && listing.condition !== 'new' && listing.condition !== 'unknown') {
      rejected.push({ listing, reason: `condition: ${listing.condition}` });
      continue;
    }
    candidates.push({ listing, relevance: rel.relevance });
  }

  const msrp = estimateMsrp([...pinned, ...candidates.map((c) => c.listing)]);
  const verdicts = classifyOutliers(
    candidates.map((c) => c.listing.price as number),
    { msrp },
  );

  const ranked: RankedListing[] = [];
  candidates.forEach((c, i) => {
    if (verdicts[i].outlier) {
      rejected.push({ listing: c.listing, reason: verdicts[i].reason ?? 'price outlier' });
      return;
    }
    const price = c.listing.price as number;
    const effectivePrice = round2(Math.max(0, price - c.listing.couponSavings));
    ranked.push({
      ...c.listing,
      price,
      effectivePrice,
      discountPct: discountPercent(effectivePrice, c.listing.originalPrice ?? msrp),
      relevance: Math.round(c.relevance * 100) / 100,
    });
  });

  for (const listing of pinned) {
    const price = listing.price as number;
    const effectivePrice = round2(Math.max(0, price - listing.couponSavings));
    ranked.push({ ...listing, price, effectivePrice, discountPct: discountPercent(effectivePrice, listing.originalPrice ?? msrp), relevance: 1 });
  }

  ranked.sort((a, b) => {
    const stockA = a.inStock === false ? 1 : 0;
    const stockB = b.inStock === false ? 1 : 0;
    if (stockA !== stockB) return stockA - stockB;
    if (a.effectivePrice !== b.effectivePrice) return a.effectivePrice - b.effectivePrice;
    return b.relevance - a.relevance;
  });

  return { ranked, rejected, msrp };
}
