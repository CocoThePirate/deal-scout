import { encodeQuery } from '../adapters/extract.js';
import type { DealSource, DealSourceContext, RawDealPost } from './types.js';

const DEFAULT_SUBREDDITS = 'buildapcsales+deals';
const API_USER_AGENT = 'node:deal-scout:v0.1.0 (open-source price comparison CLI)';

interface RedditChild {
  data: {
    title?: string;
    selftext?: string;
    permalink?: string;
    url?: string;
    created_utc?: number;
    score?: number;
    subreddit?: string;
    link_flair_text?: string | null;
    removed_by_category?: string | null;
    over_18?: boolean;
  };
}

/** Build a post URL that is guaranteed to stay on reddit.com. */
function redditUrl(permalink: string): string {
  const u = new URL(permalink.startsWith('/') ? permalink : `/${permalink}`, 'https://www.reddit.com');
  return u.origin === 'https://www.reddit.com' ? u.toString() : 'https://www.reddit.com/';
}

export function parseRedditListing(json: unknown): RawDealPost[] {
  const children = (json as { data?: { children?: RedditChild[] } })?.data?.children ?? [];
  return children
    .map((c) => c.data)
    .filter((d) => d && d.title && d.permalink && !d.removed_by_category && !d.over_18)
    .filter((d) => !/expired|sold\s*out|\boos\b|dead/i.test(d.link_flair_text ?? ''))
    .map((d) => ({
      title: d.title!,
      url: redditUrl(d.permalink!),
      postedAt: new Date((d.created_utc ?? 0) * 1000).toISOString(),
      text: `${d.title}\n${d.selftext ?? ''}\n${d.url ?? ''}`,
      score: d.score,
      community: d.subreddit ? `r/${d.subreddit}` : undefined,
    }));
}

function searchParams(query: string): string {
  return `q=${encodeQuery(query)}&restrict_sr=1&sort=new&t=year&limit=25&raw_json=1`;
}

// Access tokens live in memory only — never in the SQLite HTTP cache, which may be persisted
// (e.g. to an Actions cache) and read by others.
const tokenMemo = new Map<string, { token: string; expiresAt: number }>();

async function oauthToken(ctx: DealSourceContext, id: string, secret: string): Promise<string> {
  const memo = tokenMemo.get(id);
  if (memo && memo.expiresAt > Date.now()) return memo.token;
  const res = await ctx.http.request('https://www.reddit.com/api/v1/access_token', {
    kind: 'api',
    method: 'POST',
    body: 'grant_type=client_credentials',
    headers: {
      authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`,
      'content-type': 'application/x-www-form-urlencoded',
      'user-agent': API_USER_AGENT,
    },
    cacheTtlMs: 0,
  });
  const parsed = JSON.parse(res.body) as { access_token?: string; expires_in?: number };
  if (!parsed.access_token) throw new Error('Reddit OAuth did not return an access token');
  const ttlMs = Math.max(60, (parsed.expires_in ?? 3600) - 300) * 1000;
  tokenMemo.set(id, { token: parsed.access_token, expiresAt: Date.now() + ttlMs });
  return parsed.access_token;
}

/**
 * Reddit: with `REDDIT_CLIENT_ID` + `REDDIT_CLIENT_SECRET` (a free "script" app) we use the
 * official OAuth API. Without credentials we fall back to the public `.json` search, which
 * is subject to robots.txt (Reddit currently disallows all crawling) — so it is skipped
 * unless `--ignore-robots` is set.
 */
export const reddit: DealSource = {
  id: 'reddit',
  name: 'Reddit',
  homepage: 'https://www.reddit.com',
  notes: 'Official OAuth API when REDDIT_CLIENT_ID/REDDIT_CLIENT_SECRET are set; robots-gated public JSON otherwise.',
  async search(query, ctx) {
    const subs = (ctx.env.DEAL_SCOUT_SUBREDDITS ?? DEFAULT_SUBREDDITS).replace(/[^A-Za-z0-9_+]/g, '');
    const id = ctx.env.REDDIT_CLIENT_ID;
    const secret = ctx.env.REDDIT_CLIENT_SECRET;
    if (id && secret) {
      const token = await oauthToken(ctx, id, secret);
      const res = await ctx.http.get(`https://oauth.reddit.com/r/${subs}/search?${searchParams(query)}`, {
        kind: 'api',
        cacheTtlMs: 0, // authenticated response; don't persist
        headers: { authorization: `Bearer ${token}`, 'user-agent': API_USER_AGENT },
      });
      return parseRedditListing(JSON.parse(res.body));
    }
    const res = await ctx.http.get(`https://www.reddit.com/r/${subs}/search.json?${searchParams(query)}`, {
      kind: 'feed',
      headers: { 'user-agent': API_USER_AGENT },
    });
    return parseRedditListing(JSON.parse(res.body));
  },
};
