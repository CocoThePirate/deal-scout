import { describeError } from '../http/errors.js';
import { relevanceOf } from '../matcher/match.js';
import { profileQuery } from '../matcher/tokens.js';
import type { DealPost, PromoCode, SourceReport } from '../types.js';
import { parsePrice } from '../util/price.js';
import { absoluteUrl, collapseWhitespace } from '../util/text.js';
import { extractPromoCodes, extractRebates, mentionsAllTimeLow } from './codes.js';
import { reddit } from './reddit.js';
import { slickdeals } from './slickdeals.js';
import type { DealSource, DealSourceContext, RawDealPost } from './types.js';

export { extractPromoCodes, extractRebates, mentionsAllTimeLow, couponSavings } from './codes.js';
export { parseSlickdealsRss, slickdeals } from './slickdeals.js';
export { parseRedditListing, reddit } from './reddit.js';
export type { DealSource, RawDealPost } from './types.js';

export const ALL_DEAL_SOURCES: readonly DealSource[] = [slickdeals, reddit];

export interface FindDealsOptions extends DealSourceContext {
  sources?: readonly DealSource[];
  /** Ignore posts older than this. Default 60 days. */
  maxAgeDays?: number;
  now?: Date;
  onReport?: (report: SourceReport) => void;
}

export interface FindDealsResult {
  posts: DealPost[];
  codes: PromoCode[];
  reports: SourceReport[];
}

/** Turn a raw post into a DealPost (codes, rebates, ATL flag, price), or null if irrelevant. */
export function analyzePost(query: string, source: DealSource, raw: RawDealPost): DealPost | null {
  const rel = relevanceOf(profileQuery(query), raw.title, 0.5);
  if (rel.reason) return null;
  return {
    source: source.id,
    sourceName: source.name,
    title: collapseWhitespace(raw.title),
    url: absoluteUrl(raw.url, source.homepage), // http(s) only
    postedAt: raw.postedAt,
    price: parsePrice(/\$\s?[\d,]+(?:\.\d{2})?/.exec(raw.title)?.[0]),
    codes: extractPromoCodes(raw.text).map((c) => c.code),
    rebates: extractRebates(raw.text),
    allTimeLow: mentionsAllTimeLow(raw.text),
    score: raw.score,
    community: raw.community,
    relevance: Math.round(rel.relevance * 100) / 100,
  };
}

export async function findDeals(query: string, opts: FindDealsOptions): Promise<FindDealsResult> {
  const sources = opts.sources ?? ALL_DEAL_SOURCES;
  const now = opts.now ?? new Date();
  const maxAgeMs = (opts.maxAgeDays ?? 60) * 24 * 60 * 60 * 1000;
  const reports: SourceReport[] = [];
  const posts: DealPost[] = [];
  const codes = new Map<string, PromoCode>();

  await Promise.all(
    sources.map(async (source) => {
      const started = Date.now();
      let report: SourceReport;
      try {
        const raws = await source.search(query, opts);
        const fresh = raws.filter((r) => now.getTime() - Date.parse(r.postedAt) <= maxAgeMs);
        const analyzed = fresh.map((raw) => ({ raw, post: analyzePost(query, source, raw) }));
        const relevant = analyzed.flatMap((a) => (a.post ? [a.post] : []));
        posts.push(...relevant);
        for (const { raw, post } of analyzed) {
          if (!post) continue;
          for (const c of extractPromoCodes(raw.text)) {
            if (!codes.has(c.code)) codes.set(c.code, { code: c.code, source: source.name, url: post.url, context: c.context });
          }
        }
        report = { id: source.id, name: source.name, status: relevant.length ? 'ok' : 'empty', count: relevant.length, durationMs: Date.now() - started };
      } catch (err) {
        const { status, message } = describeError(err);
        report = { id: source.id, name: source.name, status, count: 0, durationMs: Date.now() - started, message };
      }
      reports.push(report);
      opts.onReport?.(report);
    }),
  );

  posts.sort((a, b) => Date.parse(b.postedAt) - Date.parse(a.postedAt));
  reports.sort((a, b) => sources.findIndex((s) => s.id === a.id) - sources.findIndex((s) => s.id === b.id));
  return { posts, codes: [...codes.values()], reports };
}
