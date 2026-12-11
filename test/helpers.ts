import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DealScout } from '../src/core/scout.js';
import { DealScoutDB } from '../src/db/database.js';
import { HttpClient, type HttpClientOptions } from '../src/http/client.js';
import { createFixtureFetch, type FixtureRoute } from '../src/http/fixtureFetch.js';

export const ROOT = fileURLToPath(new URL('../', import.meta.url));
export const FIXTURES = join(ROOT, 'fixtures');
export const FIXED_NOW = new Date('2026-12-10T12:00:00.000Z');

export const noSleep = async () => {};

/** HttpClient that answers from ./fixtures, never sleeps and records every requested URL. */
export function fixtureHttp(opts: Partial<HttpClientOptions> & { routes?: FixtureRoute[] } = {}) {
  const requests: string[] = [];
  const { routes, ...rest } = opts;
  const http = new HttpClient({
    fetchImpl: createFixtureFetch(FIXTURES, { routes, onRequest: (u) => requests.push(u) }),
    minIntervalMs: 0,
    jitterMs: 0,
    respectRobots: false,
    sleep: noSleep,
    ...rest,
  });
  return { http, requests };
}

export function makeScout(
  opts: { env?: Record<string, string | undefined>; now?: Date; http?: HttpClient; db?: DealScoutDB } = {},
) {
  const db = opts.db ?? new DealScoutDB(':memory:');
  const http = opts.http ?? fixtureHttp().http;
  const now = opts.now ?? FIXED_NOW;
  const scout = new DealScout({
    db,
    http,
    env: opts.env ?? { BESTBUY_API_KEY: 'test-key' },
    now: () => now,
  });
  return { scout, db, http };
}
