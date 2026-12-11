/** Wire up DB + HTTP client + DealScout from CLI/env options (live or offline demo). */
import { defaultDbPath, FIXTURES_DIR } from '../config.js';
import { DealScoutDB } from '../db/database.js';
import { HttpClient } from '../http/client.js';
import { MemoryCache } from '../http/cache.js';
import { createFixtureFetch } from '../http/fixtureFetch.js';
import { createLogger } from '../util/logger.js';
import { seedDemoHistory } from './demo.js';
import { DealScout } from './scout.js';

export interface RuntimeOptions {
  /** Show the browser window used for bot-walled pages. */
  browser?: boolean;
  db?: string;
  /** Serve saved fixture snapshots instead of hitting the network. */
  demo?: boolean;
  ignoreRobots?: boolean;
  /** Bypass the HTTP cache. */
  fresh?: boolean;
  verbose?: boolean;
  env?: Record<string, string | undefined>;
}

export function createScout(opts: RuntimeOptions = {}): DealScout {
  const baseEnv = opts.env ?? process.env;
  const logger = createLogger(Boolean(opts.verbose));
  const db = new DealScoutDB(opts.db ?? defaultDbPath(baseEnv, opts.demo));

  if (opts.demo) {
    // Offline: every request is answered from ./fixtures, no throttling needed. robots.txt
    // is moot because no real site is contacted.
    // Fixture posts have fixed dates, so don't age them out in the demo.
    const env = {
      ...baseEnv,
      BESTBUY_API_KEY: 'demo-key',
      EBAY_CLIENT_ID: 'demo-id',
      EBAY_CLIENT_SECRET: 'demo-secret',
      REDDIT_CLIENT_ID: '',
      REDDIT_CLIENT_SECRET: '',
      DEAL_SCOUT_MAX_DEAL_AGE_DAYS: '36500',
    };
    const http = new HttpClient({
      fetchImpl: createFixtureFetch(FIXTURES_DIR),
      cache: new MemoryCache(),
      minIntervalMs: 0,
      jitterMs: 0,
      respectRobots: false,
      logger,
    });
    const now = baseEnv.DEAL_SCOUT_DEMO_NOW ? () => new Date(baseEnv.DEAL_SCOUT_DEMO_NOW!) : undefined;
    seedDemoHistory(db, now ? now() : new Date());
    return new DealScout({ db, http, env, now });
  }

  const cache = db.responseCache();
  cache.prune();
  const http = new HttpClient({
    cache,
    fresh: opts.fresh,
    respectRobots: !opts.ignoreRobots,
    userAgent: baseEnv.DEAL_SCOUT_USER_AGENT || undefined,
    minIntervalMs: baseEnv.DEAL_SCOUT_MIN_INTERVAL_MS ? Number(baseEnv.DEAL_SCOUT_MIN_INTERVAL_MS) : undefined,
    logger,
    browserTimeoutMs: baseEnv.DEAL_SCOUT_BROWSER_TIMEOUT_MS ? Number(baseEnv.DEAL_SCOUT_BROWSER_TIMEOUT_MS) : undefined,
  });
  return new DealScout({ db, http, env: baseEnv });
}
