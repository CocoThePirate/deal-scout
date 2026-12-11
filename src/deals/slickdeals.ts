import * as cheerio from 'cheerio';
import { encodeQuery } from '../adapters/extract.js';
import { stripHtml } from '../util/text.js';
import type { DealSource, RawDealPost } from './types.js';

export function slickdealsSearchUrl(query: string): string {
  return `https://slickdeals.net/newsearch.php?mode=frontpage&searcharea=deals&searchin=first&rss=1&q=${encodeQuery(query)}`;
}

/** Parse a Slickdeals RSS 2.0 feed. */
export function parseSlickdealsRss(xml: string): RawDealPost[] {
  const $ = cheerio.load(xml, { xml: true });
  const posts: RawDealPost[] = [];
  $('item').each((_, el) => {
    const item = $(el);
    const title = stripHtml(item.children('title').text());
    const url = item.children('link').text().trim().replace(/\?utm_[^#]*$/, '');
    const date = Date.parse(item.children('pubDate').text().trim());
    const body = item.find('content\\:encoded').text() || item.children('description').text();
    if (!title || !url) return;
    posts.push({
      title,
      url,
      postedAt: Number.isFinite(date) ? new Date(date).toISOString() : new Date(0).toISOString(),
      text: `${title}\n${stripHtml(body)}`,
      community: 'Slickdeals',
    });
  });
  return posts;
}

export const slickdeals: DealSource = {
  id: 'slickdeals',
  name: 'Slickdeals',
  homepage: 'https://slickdeals.net',
  notes: 'RSS search feed. Slickdeals\' robots.txt currently disallows RSS search, so it is skipped unless --ignore-robots is set.',
  async search(query, ctx) {
    const res = await ctx.http.get(slickdealsSearchUrl(query), { kind: 'feed' });
    return parseSlickdealsRss(res.body);
  },
};
