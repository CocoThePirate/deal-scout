import { describe, expect, it } from 'vitest';
import { isAllowed, parseRobots, RobotsGuard } from '../src/http/robots.js';

// Excerpts modelled on real retailer robots.txt files (Dec 2026).
const WALMART = `User-agent: *\nDisallow: /search\nDisallow: /cart\nAllow: /search/api/allowed$\n`;
const BH = `User-agent: *\nDisallow: *c/search*\nDisallow: /c/json*\n`;
const SPECIFIC = `User-agent: deal-scout\nDisallow: /private\n\nUser-agent: *\nDisallow: /\n`;
const MULTI_STAR = `User-agent: *\nDisallow: /a\n\nUser-agent: Googlebot\nDisallow: /\n\nUser-agent: *\nDisallow: /b\n`;

describe('robots.txt parsing & matching', () => {
  it('disallows by prefix and honours longer Allow rules and $ anchors', () => {
    const r = parseRobots(WALMART);
    expect(isAllowed(r, 'deal-scout', '/search?q=sony')).toBe(false);
    expect(isAllowed(r, 'deal-scout', '/search/api/allowed')).toBe(true);
    expect(isAllowed(r, 'deal-scout', '/search/api/allowed/x')).toBe(false);
    expect(isAllowed(r, 'deal-scout', '/ip/Sony/123')).toBe(true);
  });

  it('supports leading/trailing wildcards', () => {
    const r = parseRobots(BH);
    expect(isAllowed(r, 'deal-scout', '/c/search?q=sony')).toBe(false);
    expect(isAllowed(r, 'deal-scout', '/c/product/1702393-REG/sony.html')).toBe(true);
  });

  it('prefers a group naming our token over *', () => {
    const r = parseRobots(SPECIFIC);
    expect(isAllowed(r, 'deal-scout', '/s?k=x')).toBe(true);
    expect(isAllowed(r, 'deal-scout', '/private/x')).toBe(false);
    expect(isAllowed(r, 'otherbot', '/s?k=x')).toBe(false);
  });

  it('merges multiple * groups and ignores comments/blank Disallow', () => {
    const r = parseRobots(`${MULTI_STAR}\n# comment\nUser-agent: *\nDisallow:\n`);
    expect(isAllowed(r, 'deal-scout', '/a/1')).toBe(false);
    expect(isAllowed(r, 'deal-scout', '/b/1')).toBe(false);
    expect(isAllowed(r, 'deal-scout', '/c/1')).toBe(true);
  });

  it('treats an Allow/Disallow tie as Allow', () => {
    const r = parseRobots('User-agent: *\nDisallow: /p\nAllow: /p\n');
    expect(isAllowed(r, 'deal-scout', '/p/x')).toBe(true);
  });

  it('always allows /robots.txt itself', () => {
    expect(isAllowed(parseRobots('User-agent: *\nDisallow: /'), 'x', '/robots.txt')).toBe(true);
  });
});

describe('RobotsGuard', () => {
  it('caches per origin and maps HTTP status to policy', async () => {
    const calls: string[] = [];
    const responses: Record<string, { status: number; body: string }> = {
      'https://a.test/robots.txt': { status: 200, body: 'User-agent: *\nDisallow: /search' },
      'https://b.test/robots.txt': { status: 404, body: '' },
      'https://c.test/robots.txt': { status: 503, body: '' },
    };
    const guard = new RobotsGuard(async (url) => {
      calls.push(url);
      return responses[url];
    });
    expect((await guard.check('https://a.test/search?q=1')).allowed).toBe(false);
    expect((await guard.check('https://a.test/product/1')).allowed).toBe(true);
    expect((await guard.check('https://b.test/search')).allowed).toBe(true);
    const c = await guard.check('https://c.test/anything');
    expect(c.allowed).toBe(false);
    expect(c.reason).toMatch(/unreachable/);
    expect(calls.filter((u) => u.startsWith('https://a.test'))).toHaveLength(1);
  });

  it('treats network failures as disallow', async () => {
    const guard = new RobotsGuard(async () => {
      throw new Error('ECONNRESET');
    });
    expect((await guard.check('https://down.test/x')).allowed).toBe(false);
  });
});
