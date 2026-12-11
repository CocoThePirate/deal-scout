import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { sendNtfy, validateTopic, type NtfyMessage } from '../src/core/notify.js';
import { checkWatchlist, shouldNotifyPrice, syncWatchFile } from '../src/core/watchlist.js';
import type { WatchItem } from '../src/db/database.js';
import { FIXED_NOW, makeScout } from './helpers.js';

const searchOptions = { stores: ['newegg', 'amazon'] };

function recorder() {
  const sent: Array<{ topic: string; msg: NtfyMessage }> = [];
  const notifier = vi.fn(async (topic: string, msg: NtfyMessage) => void sent.push({ topic, msg }));
  return { sent, notifier };
}

describe('checkWatchlist', () => {
  it('notifies when the best price hits the target, once per price level', async () => {
    const { scout, db } = makeScout();
    db.upsertWatch({ query: 'Sony WH-1000XM5', targetPrice: 300, ntfyTopic: 'my-deals' });
    const { sent, notifier } = recorder();

    const [r1] = await checkWatchlist(scout, { notifier, searchOptions, now: () => FIXED_NOW });
    expect(r1).toMatchObject({ hit: true, notified: true, topic: 'my-deals' });
    expect(r1.best).toMatchObject({ storeName: 'Newegg', effectivePrice: 284.99 });
    expect(sent[0].msg.title).toBe('Sony WH-1000XM5 is $284.99 at Newegg');
    expect(sent[0].msg.message).toContain('target $300.00');
    expect(sent[0].msg.message).toContain('New promo codes: SONYXM5DEAL (Newegg), AUDIO10 (Reddit)');
    expect(sent[0].msg.click).toBe('https://www.newegg.com/p/N82E16826R270001');
    expect(db.getWatch('Sony WH-1000XM5')).toMatchObject({ lastBestPrice: 284.99, lastNotifiedPrice: 284.99, lastBestStore: 'Newegg' });

    // Same price an hour later → no repeat alert (and the code is no longer new).
    const [r2] = await checkWatchlist(scout, { notifier, searchOptions, now: () => new Date(FIXED_NOW.getTime() + 3_600_000) });
    expect(r2).toMatchObject({ hit: true, notified: false, newCodes: [] });
    expect(sent).toHaveLength(1);
  });

  it('notifies about a new promo code even when the price is above target', async () => {
    const { scout, db } = makeScout();
    db.upsertWatch({ query: 'Sony WH-1000XM5', targetPrice: 200 });
    const { sent, notifier } = recorder();
    const [r] = await checkWatchlist(scout, { notifier, searchOptions, ntfyTopic: 'fallback-topic' });
    expect(r).toMatchObject({ hit: false, notified: true, topic: 'fallback-topic', newCodes: ['SONYXM5DEAL', 'AUDIO10'] });
    expect(sent[0].msg.title).toBe('New promo code for Sony WH-1000XM5');
    expect(sent[0].msg.tags).toEqual(['ticket']);
    expect(db.getWatch('Sony WH-1000XM5')?.lastNotifiedPrice).toBeNull();
  });

  it('dry run sends nothing and changes no state', async () => {
    const { scout, db } = makeScout();
    db.upsertWatch({ query: 'Sony WH-1000XM5', targetPrice: 300, ntfyTopic: 'my-deals' });
    const { notifier } = recorder();
    const [r] = await checkWatchlist(scout, { notifier, searchOptions, dryRun: true });
    expect(r.message).toBeDefined();
    expect(r.notified).toBe(false);
    expect(r.newCodes).toEqual(['SONYXM5DEAL', 'AUDIO10']);
    expect(notifier).not.toHaveBeenCalled();
    expect(db.getWatch('Sony WH-1000XM5')?.lastCheckedAt).toBeNull();
    expect(db.listSearches()).toHaveLength(0);
    expect(db.knownPromoCodes('Sony WH-1000XM5')).toHaveLength(0);
  });

  it('computes the alert without a topic, and records notifier failures', async () => {
    const { scout, db } = makeScout();
    db.upsertWatch({ query: 'Sony WH-1000XM5', targetPrice: 300 });
    const [noTopic] = await checkWatchlist(scout, { searchOptions });
    expect(noTopic).toMatchObject({ notified: false, topic: null });
    expect(noTopic.message).toBeDefined();

    const { scout: s2, db: db2 } = makeScout();
    db2.upsertWatch({ query: 'Sony WH-1000XM5', targetPrice: 300, ntfyTopic: 't' });
    const [failed] = await checkWatchlist(s2, {
      searchOptions,
      notifier: async () => {
        throw new Error('ntfy responded with HTTP 502');
      },
    });
    expect(failed).toMatchObject({ notified: false, error: 'notification failed: ntfy responded with HTTP 502' });
    expect(db2.getWatch('Sony WH-1000XM5')?.lastNotifiedPrice).toBeNull(); // will retry next run
  });

  it('isolates per-item failures', async () => {
    const { scout, db } = makeScout();
    db.upsertWatch({ query: 'Sony WH-1000XM5', targetPrice: 300 });
    const results = await checkWatchlist(scout, { searchOptions: { stores: ['does-not-exist'] } });
    expect(results[0].error).toMatch(/Unknown store/);
  });
});

describe('shouldNotifyPrice', () => {
  const base: WatchItem = {
    id: 1, query: 'x', queryKey: 'x', targetPrice: 300, ntfyTopic: null, condition: 'new', createdAt: '', lastCheckedAt: null,
    lastBestPrice: null, lastBestStore: null, lastBestUrl: null, lastNotifiedAt: null, lastNotifiedPrice: null,
  };
  const day = (n: number) => new Date(FIXED_NOW.getTime() + n * 86_400_000);
  it('applies target, drop and re-notify rules', () => {
    expect(shouldNotifyPrice(base, 301, FIXED_NOW)).toBe(false);
    expect(shouldNotifyPrice(base, 300, FIXED_NOW)).toBe(true);
    const notified = { ...base, lastNotifiedPrice: 290, lastNotifiedAt: FIXED_NOW.toISOString() };
    expect(shouldNotifyPrice(notified, 290, day(1))).toBe(false);
    expect(shouldNotifyPrice(notified, 289.99, day(1))).toBe(true);
    expect(shouldNotifyPrice(notified, 295, day(6))).toBe(false);
    expect(shouldNotifyPrice(notified, 295, day(7))).toBe(true);
  });
});

describe('syncWatchFile', () => {
  it('loads watchlist.json items into the DB and validates them', () => {
    const dir = mkdtempSync(join(tmpdir(), 'deal-scout-watch-'));
    try {
      const good = join(dir, 'watchlist.json');
      writeFileSync(good, JSON.stringify({ ntfyTopic: 'ci-topic', items: [{ query: 'Sony WH-1000XM5', target: 299 }, { query: 'Keychron Q1 Pro', target: 160, condition: 'any' }] }));
      const { db } = makeScout();
      expect(syncWatchFile(db, good)).toEqual({ synced: 2, urls: 0, ntfyTopic: 'ci-topic' });
      expect(db.listWatch().map((w) => [w.query, w.targetPrice, w.condition])).toEqual([
        ['Sony WH-1000XM5', 299, 'new'],
        ['Keychron Q1 Pro', 160, 'any'],
      ]);
      const bad = join(dir, 'bad.json');
      writeFileSync(bad, JSON.stringify({ items: [{ query: 'x' }] }));
      expect(() => syncWatchFile(db, bad)).toThrow(/positive "target"/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('sendNtfy', () => {
  it('publishes JSON to the server root with optional bearer token', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;
    await sendNtfy('my-deals', { title: 'Price drop ≤ $300 🎯', message: 'hi', click: 'https://x.test', tags: ['moneybag'] }, { server: 'https://ntfy.example/', token: 'tk', fetchImpl });
    expect(calls[0].url).toBe('https://ntfy.example/');
    expect((calls[0].init.headers as Record<string, string>).authorization).toBe('Bearer tk');
    expect(JSON.parse(String(calls[0].init.body))).toEqual({
      topic: 'my-deals', title: 'Price drop ≤ $300 🎯', message: 'hi', tags: ['moneybag'], priority: 3, click: 'https://x.test',
    });
  });

  it('rejects bad topics and non-2xx responses', async () => {
    expect(() => validateTopic('has spaces')).toThrow();
    expect(() => validateTopic('../etc')).toThrow();
    const fetchImpl = (async () => new Response('', { status: 429 })) as unknown as typeof fetch;
    await expect(sendNtfy('ok-topic', { title: 't', message: 'm' }, { fetchImpl, server: 'https://n.test' })).rejects.toThrow(/429/);
  });
});
