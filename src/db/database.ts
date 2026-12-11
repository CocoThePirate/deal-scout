import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { CachedResponse, ResponseCache } from '../http/cache.js';
import type { Condition, HistoryStats, SearchResult } from '../types.js';
import { median, round2 } from '../util/price.js';
import { queryKey as toQueryKey } from '../util/text.js';
import { openSqlite, type SqlDatabase } from './driver.js';

const SCHEMA_VERSION = 2;

const MIGRATIONS: Record<number, string> = {
  1: `
    CREATE TABLE IF NOT EXISTS searches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      query TEXT NOT NULL,
      query_key TEXT NOT NULL,
      searched_at TEXT NOT NULL,
      best_price REAL,
      best_store TEXT,
      verdict TEXT,
      listing_count INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_searches_key ON searches(query_key, searched_at);

    CREATE TABLE IF NOT EXISTS price_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      search_id INTEGER REFERENCES searches(id) ON DELETE CASCADE,
      query_key TEXT NOT NULL,
      store TEXT NOT NULL,
      title TEXT NOT NULL,
      url TEXT NOT NULL,
      price REAL NOT NULL,
      effective_price REAL NOT NULL,
      original_price REAL,
      condition TEXT NOT NULL,
      in_stock INTEGER,
      captured_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_snapshots_key ON price_snapshots(query_key, captured_at);

    CREATE TABLE IF NOT EXISTS watchlist (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      query TEXT NOT NULL,
      query_key TEXT NOT NULL UNIQUE,
      target_price REAL NOT NULL,
      ntfy_topic TEXT,
      condition TEXT NOT NULL DEFAULT 'new',
      created_at TEXT NOT NULL,
      last_checked_at TEXT,
      last_best_price REAL,
      last_best_store TEXT,
      last_best_url TEXT,
      last_notified_at TEXT,
      last_notified_price REAL
    );

    CREATE TABLE IF NOT EXISTS promo_codes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      query_key TEXT NOT NULL,
      code TEXT NOT NULL,
      source TEXT NOT NULL,
      url TEXT NOT NULL,
      context TEXT NOT NULL DEFAULT '',
      first_seen_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      UNIQUE(query_key, code)
    );

    CREATE TABLE IF NOT EXISTS http_cache (
      key TEXT PRIMARY KEY,
      url TEXT NOT NULL,
      status INTEGER NOT NULL,
      body TEXT NOT NULL,
      fetched_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );
  `,
  2: `
    CREATE TABLE IF NOT EXISTS tracked_urls (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      query TEXT NOT NULL,
      query_key TEXT NOT NULL,
      url TEXT NOT NULL,
      added_at TEXT NOT NULL,
      last_checked_at TEXT,
      last_status TEXT,
      last_message TEXT,
      last_price REAL,
      UNIQUE(query_key, url)
    );
    CREATE INDEX IF NOT EXISTS idx_tracked_key ON tracked_urls(query_key);
  `,
};

export interface TrackedUrl {
  id: number;
  query: string;
  queryKey: string;
  url: string;
  addedAt: string;
  lastCheckedAt: string | null;
  lastStatus: string | null;
  lastMessage: string | null;
  lastPrice: number | null;
}

interface TrackedRow {
  id: number;
  query: string;
  query_key: string;
  url: string;
  added_at: string;
  last_checked_at: string | null;
  last_status: string | null;
  last_message: string | null;
  last_price: number | null;
}

const toTracked = (r: TrackedRow): TrackedUrl => ({
  id: r.id,
  query: r.query,
  queryKey: r.query_key,
  url: r.url,
  addedAt: r.added_at,
  lastCheckedAt: r.last_checked_at,
  lastStatus: r.last_status,
  lastMessage: r.last_message,
  lastPrice: r.last_price,
});

export interface WatchItem {
  id: number;
  query: string;
  queryKey: string;
  targetPrice: number;
  ntfyTopic: string | null;
  condition: 'new' | 'any';
  createdAt: string;
  lastCheckedAt: string | null;
  lastBestPrice: number | null;
  lastBestStore: string | null;
  lastBestUrl: string | null;
  lastNotifiedAt: string | null;
  lastNotifiedPrice: number | null;
}

export interface DailyBest {
  day: string;
  price: number;
  store: string;
  url: string;
}

export interface StoreDailyPrice {
  day: string;
  store: string;
  price: number;
}

export interface SearchSummary {
  id: number;
  query: string;
  queryKey: string;
  searchedAt: string;
  bestPrice: number | null;
  bestStore: string | null;
  verdict: string | null;
  listingCount: number;
}

interface WatchRow {
  id: number;
  query: string;
  query_key: string;
  target_price: number;
  ntfy_topic: string | null;
  condition: string;
  created_at: string;
  last_checked_at: string | null;
  last_best_price: number | null;
  last_best_store: string | null;
  last_best_url: string | null;
  last_notified_at: string | null;
  last_notified_price: number | null;
}

function toWatch(r: WatchRow): WatchItem {
  return {
    id: r.id,
    query: r.query,
    queryKey: r.query_key,
    targetPrice: r.target_price,
    ntfyTopic: r.ntfy_topic,
    condition: r.condition === 'any' ? 'any' : 'new',
    createdAt: r.created_at,
    lastCheckedAt: r.last_checked_at,
    lastBestPrice: r.last_best_price,
    lastBestStore: r.last_best_store,
    lastBestUrl: r.last_best_url,
    lastNotifiedAt: r.last_notified_at,
    lastNotifiedPrice: r.last_notified_price,
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** All persistence for deal-scout: searches, price snapshots, watchlist, promo codes, HTTP cache. */
export class DealScoutDB {
  readonly sql: SqlDatabase;

  constructor(readonly path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.sql = openSqlite(path);
    this.sql.exec('PRAGMA foreign_keys = ON;');
    if (path !== ':memory:') this.sql.exec('PRAGMA journal_mode = WAL;');
    this.migrate();
  }

  private migrate(): void {
    const row = this.sql.prepare('PRAGMA user_version').get<{ user_version: number }>();
    let version = row?.user_version ?? 0;
    while (version < SCHEMA_VERSION) {
      version += 1;
      this.sql.transaction(() => {
        this.sql.exec(MIGRATIONS[version]);
        this.sql.exec(`PRAGMA user_version = ${version}`);
      });
    }
  }

  close(): void {
    this.sql.close();
  }

  // ---------------------------------------------------------------- searches

  /**
   * Persist a search: one `searches` row, a snapshot per relevant listing, and promo codes.
   * Returns the codes that had never been seen for this query before.
   */
  recordSearch(result: SearchResult): { searchId: number; newPromoCodes: string[] } {
    return this.sql.transaction(() => {
      const { lastInsertRowid: searchId } = this.sql
        .prepare(
          `INSERT INTO searches (query, query_key, searched_at, best_price, best_store, verdict, listing_count)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          result.query,
          result.queryKey,
          result.searchedAt,
          result.best?.effectivePrice ?? null,
          result.best?.store ?? null,
          result.assessment.verdict,
          result.listings.length,
        );

      const insertSnap = this.sql.prepare(
        `INSERT INTO price_snapshots
           (search_id, query_key, store, title, url, price, effective_price, original_price, condition, in_stock, captured_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const l of result.listings) {
        insertSnap.run(
          searchId,
          result.queryKey,
          l.store,
          l.title,
          l.url,
          l.price,
          l.effectivePrice,
          l.originalPrice,
          l.condition,
          l.inStock == null ? null : l.inStock,
          result.searchedAt,
        );
      }

      const newPromoCodes: string[] = [];
      const findCode = this.sql.prepare('SELECT id FROM promo_codes WHERE query_key = ? AND code = ?');
      const insertCode = this.sql.prepare(
        `INSERT INTO promo_codes (query_key, code, source, url, context, first_seen_at, last_seen_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      const touchCode = this.sql.prepare('UPDATE promo_codes SET last_seen_at = ? WHERE id = ?');
      for (const pc of result.promoCodes) {
        const existing = findCode.get<{ id: number }>(result.queryKey, pc.code);
        if (existing) {
          touchCode.run(result.searchedAt, existing.id);
        } else {
          insertCode.run(result.queryKey, pc.code, pc.source, pc.url, pc.context, result.searchedAt, result.searchedAt);
          newPromoCodes.push(pc.code);
        }
      }
      return { searchId, newPromoCodes };
    });
  }

  listSearches(limit = 20): SearchSummary[] {
    return this.sql
      .prepare(
        `SELECT id, query, query_key, searched_at, best_price, best_store, verdict, listing_count
         FROM searches ORDER BY searched_at DESC, id DESC LIMIT ?`,
      )
      .all<{
        id: number;
        query: string;
        query_key: string;
        searched_at: string;
        best_price: number | null;
        best_store: string | null;
        verdict: string | null;
        listing_count: number;
      }>(limit)
      .map((r) => ({
        id: r.id,
        query: r.query,
        queryKey: r.query_key,
        searchedAt: r.searched_at,
        bestPrice: r.best_price,
        bestStore: r.best_store,
        verdict: r.verdict,
        listingCount: r.listing_count,
      }));
  }

  /** Distinct queries that have history, most recent first. */
  trackedQueries(): Array<{ query: string; queryKey: string; lastSearchedAt: string; searches: number }> {
    return this.sql
      .prepare(
        `SELECT query_key, MAX(searched_at) AS last_at, COUNT(*) AS n,
                (SELECT query FROM searches s2 WHERE s2.query_key = s.query_key ORDER BY searched_at DESC LIMIT 1) AS query
         FROM searches s GROUP BY query_key ORDER BY last_at DESC`,
      )
      .all<{ query_key: string; last_at: string; n: number; query: string }>()
      .map((r) => ({ query: r.query, queryKey: r.query_key, lastSearchedAt: r.last_at, searches: r.n }));
  }

  // ----------------------------------------------------------------- history

  private conditionClause(condition: 'new' | 'any'): string {
    return condition === 'new' ? `AND condition IN ('new', 'unknown')` : '';
  }

  /** Best (lowest effective) in-stock price per day. */
  dailyBest(queryOrKey: string, days = 90, opts: { condition?: 'new' | 'any'; now?: Date } = {}): DailyBest[] {
    const key = toQueryKey(queryOrKey);
    const since = new Date((opts.now ?? new Date()).getTime() - days * DAY_MS).toISOString();
    return this.sql
      .prepare(
        `SELECT substr(captured_at, 1, 10) AS day, MIN(effective_price) AS price, store, url
         FROM price_snapshots
         WHERE query_key = ? AND captured_at >= ? AND (in_stock IS NULL OR in_stock = 1)
         ${this.conditionClause(opts.condition ?? 'new')}
         GROUP BY day ORDER BY day ASC`,
      )
      .all<DailyBest>(key, since)
      .map((r) => ({ ...r, price: round2(r.price) }));
  }

  /** Lowest price per store per day (for multi-line charts). */
  storeHistory(queryOrKey: string, days = 90, opts: { condition?: 'new' | 'any'; now?: Date } = {}): StoreDailyPrice[] {
    const key = toQueryKey(queryOrKey);
    const since = new Date((opts.now ?? new Date()).getTime() - days * DAY_MS).toISOString();
    return this.sql
      .prepare(
        `SELECT substr(captured_at, 1, 10) AS day, store, MIN(effective_price) AS price
         FROM price_snapshots
         WHERE query_key = ? AND captured_at >= ? ${this.conditionClause(opts.condition ?? 'new')}
         GROUP BY day, store ORDER BY day ASC, store ASC`,
      )
      .all<StoreDailyPrice>(key, since);
  }

  historyStats(queryOrKey: string, days = 90, opts: { condition?: 'new' | 'any'; now?: Date } = {}): HistoryStats {
    const daily = this.dailyBest(queryOrKey, days, opts);
    const prices = daily.map((d) => d.price);
    return {
      low: prices.length ? Math.min(...prices) : null,
      median: median(prices),
      samples: prices.length,
      windowDays: days,
    };
  }

  // --------------------------------------------------------------- watchlist

  upsertWatch(input: { query: string; targetPrice: number; ntfyTopic?: string | null; condition?: 'new' | 'any' }): WatchItem {
    const key = toQueryKey(input.query);
    if (!key) throw new Error('Watch query must not be empty');
    if (!(input.targetPrice > 0)) throw new Error('Target price must be a positive number');
    this.sql
      .prepare(
        `INSERT INTO watchlist (query, query_key, target_price, ntfy_topic, condition, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(query_key) DO UPDATE SET
           query = excluded.query,
           target_price = excluded.target_price,
           ntfy_topic = COALESCE(excluded.ntfy_topic, watchlist.ntfy_topic),
           condition = excluded.condition`,
      )
      .run(
        input.query.replace(/\s+/g, ' ').trim(),
        key,
        round2(input.targetPrice),
        input.ntfyTopic ?? null,
        input.condition ?? 'new',
        new Date().toISOString(),
      );
    return this.getWatch(key)!;
  }

  listWatch(): WatchItem[] {
    return this.sql.prepare('SELECT * FROM watchlist ORDER BY created_at ASC, id ASC').all<WatchRow>().map(toWatch);
  }

  /** Look up by numeric id or by query text. */
  getWatch(idOrQuery: number | string): WatchItem | undefined {
    const row =
      typeof idOrQuery === 'number' || /^\d+$/.test(String(idOrQuery))
        ? this.sql.prepare('SELECT * FROM watchlist WHERE id = ?').get<WatchRow>(Number(idOrQuery))
        : this.sql.prepare('SELECT * FROM watchlist WHERE query_key = ?').get<WatchRow>(toQueryKey(String(idOrQuery)));
    return row ? toWatch(row) : undefined;
  }

  removeWatch(idOrQuery: number | string): boolean {
    const item = this.getWatch(idOrQuery);
    if (!item) return false;
    this.sql.prepare('DELETE FROM watchlist WHERE id = ?').run(item.id);
    return true;
  }

  updateWatchCheck(
    id: number,
    patch: { checkedAt: string; bestPrice: number | null; bestStore: string | null; bestUrl: string | null; notifiedPrice?: number | null },
  ): void {
    this.sql
      .prepare(
        `UPDATE watchlist SET last_checked_at = ?, last_best_price = ?, last_best_store = ?, last_best_url = ? WHERE id = ?`,
      )
      .run(patch.checkedAt, patch.bestPrice, patch.bestStore, patch.bestUrl, id);
    if (patch.notifiedPrice !== undefined) {
      this.sql
        .prepare('UPDATE watchlist SET last_notified_at = ?, last_notified_price = ? WHERE id = ?')
        .run(patch.checkedAt, patch.notifiedPrice, id);
    }
  }

  // ----------------------------------------------------------- tracked URLs

  /** Pin a product page to a query. `url` must already be validated (see normalizeTrackedUrl). */
  addTrackedUrl(query: string, url: string): TrackedUrl {
    const key = toQueryKey(query);
    if (!key) throw new Error('Query must not be empty');
    this.sql
      .prepare(
        `INSERT INTO tracked_urls (query, query_key, url, added_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(query_key, url) DO NOTHING`,
      )
      .run(query.replace(/\s+/g, ' ').trim(), key, url, new Date().toISOString());
    return toTracked(this.sql.prepare('SELECT * FROM tracked_urls WHERE query_key = ? AND url = ?').get<TrackedRow>(key, url)!);
  }

  /** All tracked URLs, or only those for one query. */
  listTrackedUrls(query?: string): TrackedUrl[] {
    const rows = query
      ? this.sql.prepare('SELECT * FROM tracked_urls WHERE query_key = ? ORDER BY id').all<TrackedRow>(toQueryKey(query))
      : this.sql.prepare('SELECT * FROM tracked_urls ORDER BY query_key, id').all<TrackedRow>();
    return rows.map(toTracked);
  }

  /** Remove by numeric id or exact URL (all queries). Returns how many were removed. */
  removeTrackedUrl(idOrUrl: number | string): number {
    if (typeof idOrUrl === 'number' || /^\d+$/.test(String(idOrUrl))) {
      return this.sql.prepare('DELETE FROM tracked_urls WHERE id = ?').run(Number(idOrUrl)).changes;
    }
    return this.sql.prepare('DELETE FROM tracked_urls WHERE url = ?').run(String(idOrUrl).trim()).changes;
  }

  updateTrackedStatus(id: number, patch: { checkedAt: string; status: string; message?: string | null; price?: number | null }): void {
    this.sql
      .prepare('UPDATE tracked_urls SET last_checked_at = ?, last_status = ?, last_message = ?, last_price = ? WHERE id = ?')
      .run(patch.checkedAt, patch.status, patch.message ?? null, patch.price ?? null, id);
  }

  // ------------------------------------------------------------ promo codes

  knownPromoCodes(queryOrKey: string): Array<{ code: string; source: string; url: string; context: string; firstSeenAt: string; lastSeenAt: string }> {
    return this.sql
      .prepare(
        `SELECT code, source, url, context, first_seen_at AS firstSeenAt, last_seen_at AS lastSeenAt
         FROM promo_codes WHERE query_key = ? ORDER BY last_seen_at DESC`,
      )
      .all(toQueryKey(queryOrKey));
  }

  // -------------------------------------------------------------- http cache

  /** A ResponseCache backed by the `http_cache` table. */
  responseCache(now: () => number = Date.now): ResponseCache & { prune(): number } {
    const get = this.sql.prepare('SELECT url, status, body, fetched_at FROM http_cache WHERE key = ? AND expires_at > ?');
    const set = this.sql.prepare(
      `INSERT INTO http_cache (key, url, status, body, fetched_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET url = excluded.url, status = excluded.status, body = excluded.body,
         fetched_at = excluded.fetched_at, expires_at = excluded.expires_at`,
    );
    const prune = this.sql.prepare('DELETE FROM http_cache WHERE expires_at <= ?');
    return {
      get(key: string): CachedResponse | undefined {
        const r = get.get<{ url: string; status: number; body: string; fetched_at: number }>(key, now());
        return r ? { url: r.url, status: r.status, body: r.body, fetchedAt: r.fetched_at } : undefined;
      },
      set(key: string, value: CachedResponse, ttlMs: number): void {
        set.run(key, value.url, value.status, value.body, value.fetchedAt, now() + ttlMs);
      },
      prune(): number {
        return prune.run(now()).changes;
      },
    };
  }

  /** Testing / demo helper: insert a synthetic snapshot. */
  insertSnapshot(s: {
    queryKey: string;
    store: string;
    title: string;
    url: string;
    price: number;
    effectivePrice?: number;
    originalPrice?: number | null;
    condition?: Condition;
    inStock?: boolean | null;
    capturedAt: string;
  }): void {
    this.sql
      .prepare(
        `INSERT INTO price_snapshots
           (search_id, query_key, store, title, url, price, effective_price, original_price, condition, in_stock, captured_at)
         VALUES (NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        s.queryKey,
        s.store,
        s.title,
        s.url,
        s.price,
        s.effectivePrice ?? s.price,
        s.originalPrice ?? null,
        s.condition ?? 'new',
        s.inStock == null ? null : s.inStock,
        s.capturedAt,
      );
  }
}
