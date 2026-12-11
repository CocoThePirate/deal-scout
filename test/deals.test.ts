import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findDeals, parseRedditListing, parseSlickdealsRss, reddit, slickdeals } from '../src/deals/index.js';
import { FIXED_NOW, FIXTURES, fixtureHttp } from './helpers.js';

const read = (p: string) => readFileSync(join(FIXTURES, p), 'utf8');

describe('Slickdeals RSS', () => {
  it('parses items, strips tracking params and HTML', () => {
    const posts = parseSlickdealsRss(read('deals/slickdeals/search-sony-wh-1000xm5.xml'));
    expect(posts).toHaveLength(3);
    expect(posts[0]).toMatchObject({
      title: 'Sony WH-1000XM5 Wireless Noise Canceling Headphones $284.99 w/ code + Free Shipping',
      url: 'https://slickdeals.net/f/19012345-sony-wh-1000xm5-wireless-noise-canceling-headphones-284-99',
      postedAt: '2026-12-08T15:24:00.000Z',
    });
    expect(posts[0].text).toContain('Apply promo code SONYXM5DEAL at checkout');
    expect(posts[0].text).not.toContain('<b>');
  });
});

describe('Reddit', () => {
  it('parses listings and drops expired/removed posts', () => {
    const posts = parseRedditListing(JSON.parse(read('deals/reddit/search-sony-wh-1000xm5.json')));
    expect(posts.map((p) => p.title)).not.toContain('[Headphones] Sony WH-1000XM5 $299 in-store at Micro Center');
    expect(posts[0]).toMatchObject({ community: 'r/deals', score: 120 });
    expect(posts[0].url).toMatch(/^https:\/\/www\.reddit\.com\/r\/deals\/comments\//);
  });

  it('uses the official OAuth API when credentials are configured', async () => {
    const { http, requests } = fixtureHttp({
      routes: [{ match: 'reddit\\.com/api/v1/access_token', file: '../fixtures/deals/reddit/empty.json' }],
    });
    // The token endpoint fixture has no access_token → the source reports an error, but we can still
    // assert which endpoints were hit.
    await reddit.search('Sony WH-1000XM5', { http, env: { REDDIT_CLIENT_ID: 'id', REDDIT_CLIENT_SECRET: 'secret' } }).catch(() => {});
    expect(requests[0]).toBe('https://www.reddit.com/api/v1/access_token');
  });
});

describe('findDeals', () => {
  it('keeps relevant, recent posts and aggregates codes/rebates/ATL flags', async () => {
    const { http } = fixtureHttp();
    const res = await findDeals('Sony WH-1000XM5', { http, env: {}, now: FIXED_NOW });
    const titles = res.posts.map((p) => p.title);
    expect(titles.some((t) => t.includes('WH-1000XM4'))).toBe(false); // other model
    expect(titles.some((t) => t.includes('Bose'))).toBe(false); // unrelated
    expect(titles.some((t) => t.includes('Woot'))).toBe(false); // older than 60 days
    expect(titles.some((t) => t.includes('Micro Center'))).toBe(false); // expired flair
    expect(res.posts.map((p) => p.postedAt)).toEqual([...res.posts.map((p) => p.postedAt)].sort().reverse());

    const sd = res.posts.find((p) => p.source === 'slickdeals' && p.codes.length)!;
    expect(sd).toMatchObject({ codes: ['SONYXM5DEAL'], allTimeLow: true, price: 284.99 });
    const rebate = res.posts.find((p) => p.rebates.length)!;
    expect(rebate.rebates).toEqual(['$50 mail-in rebate']);

    expect(res.codes.map((c) => c.code).sort()).toEqual(['AUDIO10', 'SONYXM5DEAL']); // not XM4SAVE
    expect(res.reports.map((r) => [r.id, r.status])).toEqual([
      ['slickdeals', 'ok'],
      ['reddit', 'ok'],
    ]);
  });

  it('reports robots.txt refusals per source instead of failing', async () => {
    const { http } = fixtureHttp({
      respectRobots: true,
      routes: [
        { match: 'slickdeals\\.net/robots\\.txt', file: '../fixtures/robots/slickdeals.txt' },
        { match: 'www\\.reddit\\.com/robots\\.txt', file: '../fixtures/robots/reddit.txt' },
      ],
    });
    const res = await findDeals('Sony WH-1000XM5', { http, env: {}, now: FIXED_NOW, sources: [slickdeals, reddit] });
    expect(res.reports.map((r) => r.status)).toEqual(['robots', 'robots']);
    expect(res.posts).toEqual([]);
  });
});
