import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DealScoutDB } from '../src/db/database.js';
import type { SearchResult } from '../src/types.js';
import { FIXED_NOW } from './helpers.js';

const DAY = 86_400_000;
const iso = (daysAgo: number) => new Date(FIXED_NOW.getTime() - daysAgo * DAY).toISOString();

function snap(db: DealScoutDB, daysAgo: number, price: number, extra: Partial<Parameters<DealScoutDB['insertSnapshot']>[0]> = {}) {
  db.insertSnapshot({ queryKey: 'sony wh-1000xm5', store: 'amazon', title: 't', url: 'https://x', price, capturedAt: iso(daysAgo), ...extra });
}

function fakeResult(overrides: Partial<SearchResult> = {}): SearchResult {
  const best = {
    store: 'newegg', storeName: 'Newegg', title: 'Sony WH-1000XM5', url: 'https://newegg.test/1', price: 299.99, originalPrice: 399.99,
    currency: 'USD', inStock: true, condition: 'new' as const, promos: [], promoCodes: ['SONYXM5DEAL'], couponSavings: 15,
    source: 'html' as const, effectivePrice: 284.99, discountPct: 28.8, relevance: 1,
  };
  return {
    query: 'Sony WH-1000XM5', queryKey: 'sony wh-1000xm5', searchedAt: FIXED_NOW.toISOString(), listings: [best], rejected: [], best,
    assessment: { verdict: 'great', score: 90, confidence: 'medium', reasons: [], msrp: 399.99, history: { low: null, median: null, samples: 0, windowDays: 90 } },
    deals: [], promoCodes: [{ code: 'SONYXM5DEAL', source: 'Newegg', url: 'https://newegg.test/1', context: '' }], newPromoCodes: [],
    stores: [], dealSources: [], tracked: [], ...overrides,
  };
}

let tmp: string | null = null;
afterEach(() => {
  if (tmp) rmSync(tmp, { recursive: true, force: true });
  tmp = null;
});

describe('DealScoutDB', () => {
  it('creates the schema on disk and reopens idempotently', () => {
    tmp = mkdtempSync(join(tmpdir(), 'deal-scout-'));
    const path = join(tmp, 'nested', 'test.db');
    const a = new DealScoutDB(path);
    a.upsertWatch({ query: 'Sony WH-1000XM5', targetPrice: 300 });
    a.close();
    const b = new DealScoutDB(path);
    expect(b.listWatch()).toHaveLength(1);
    expect(['node:sqlite', 'better-sqlite3']).toContain(b.sql.driver);
    b.close();
  });

  it('records searches, snapshots and reports new promo codes only once', () => {
    const db = new DealScoutDB(':memory:');
    const first = db.recordSearch(fakeResult());
    expect(first.newPromoCodes).toEqual(['SONYXM5DEAL']);
    const second = db.recordSearch(fakeResult({ searchedAt: new Date(FIXED_NOW.getTime() + 1000).toISOString() }));
    expect(second.newPromoCodes).toEqual([]);
    expect(db.knownPromoCodes('SONY  wh-1000xm5')).toHaveLength(1);
    expect(db.listSearches()).toHaveLength(2);
    expect(db.trackedQueries()).toEqual([expect.objectContaining({ query: 'Sony WH-1000XM5', searches: 2 })]);
  });

  it('computes daily best (in-stock, new) and history stats over a window', () => {
    const db = new DealScoutDB(':memory:');
    snap(db, 1, 320);
    snap(db, 1, 310, { store: 'newegg' });
    snap(db, 2, 300);
    snap(db, 2, 250, { inStock: false }); // sold out — ignored
    snap(db, 3, 200, { condition: 'refurbished' }); // not new — ignored
    snap(db, 3, 330);
    snap(db, 120, 199); // outside the 90-day window
    const daily = db.dailyBest('Sony WH-1000XM5', 90, { now: FIXED_NOW });
    expect(daily.map((d) => [d.price, d.store])).toEqual([
      [330, 'amazon'],
      [300, 'amazon'],
      [310, 'newegg'],
    ]);
    expect(db.historyStats('Sony WH-1000XM5', 90, { now: FIXED_NOW })).toEqual({ low: 300, median: 310, samples: 3, windowDays: 90 });
    expect(db.historyStats('Sony WH-1000XM5', 90, { now: FIXED_NOW, condition: 'any' }).low).toBe(200);
    expect(db.storeHistory('Sony WH-1000XM5', 90, { now: FIXED_NOW }).length).toBeGreaterThanOrEqual(4);
  });

  it('manages the watchlist (upsert by query, lookup by id or name, remove)', () => {
    const db = new DealScoutDB(':memory:');
    const a = db.upsertWatch({ query: 'Sony WH-1000XM5', targetPrice: 300, ntfyTopic: 'topic-a' });
    const b = db.upsertWatch({ query: 'sony  WH-1000XM5', targetPrice: 280 });
    expect(b.id).toBe(a.id);
    expect(b).toMatchObject({ targetPrice: 280, ntfyTopic: 'topic-a' }); // topic kept when omitted
    expect(db.getWatch(a.id)?.query).toBe('sony WH-1000XM5');
    expect(db.getWatch(String(a.id))).toBeDefined();
    db.updateWatchCheck(a.id, { checkedAt: iso(0), bestPrice: 284.99, bestStore: 'Newegg', bestUrl: 'https://n', notifiedPrice: 284.99 });
    expect(db.getWatch('Sony WH-1000XM5')).toMatchObject({ lastBestPrice: 284.99, lastNotifiedPrice: 284.99 });
    expect(() => db.upsertWatch({ query: ' ', targetPrice: 1 })).toThrow();
    expect(() => db.upsertWatch({ query: 'x', targetPrice: 0 })).toThrow();
    expect(db.removeWatch('Sony WH-1000XM5')).toBe(true);
    expect(db.removeWatch(999)).toBe(false);
  });

  it('provides an HTTP response cache with expiry and pruning', () => {
    const db = new DealScoutDB(':memory:');
    let now = 1_000;
    const cache = db.responseCache(() => now);
    cache.set('k', { url: 'https://x', status: 200, body: 'hello', fetchedAt: now }, 500);
    expect(cache.get('k')?.body).toBe('hello');
    now += 600;
    expect(cache.get('k')).toBeUndefined();
    expect(cache.prune()).toBe(1);
  });
});
