/** Scheduled watchlist checks: search each item, notify on target hits and new promo codes. */
import { readFileSync } from 'node:fs';
import type { DealScoutDB, WatchItem } from '../db/database.js';
import { VERDICT_LABEL } from '../matcher/score.js';
import type { RankedListing, SearchResult } from '../types.js';
import { formatPrice } from '../util/price.js';
import { normalizeTrackedUrl } from '../util/url.js';
import { sendNtfy, validateTopic, type NtfyMessage } from './notify.js';
import type { DealScout, SearchOptions } from './scout.js';

export type Notifier = (topic: string, msg: NtfyMessage) => Promise<void>;

export interface WatchCheckResult {
  item: WatchItem;
  best: RankedListing | null;
  hit: boolean;
  newCodes: string[];
  notified: boolean;
  topic: string | null;
  message?: NtfyMessage;
  error?: string;
  result?: SearchResult;
}

export interface CheckOptions {
  /** Fallback topic for items without their own. */
  ntfyTopic?: string;
  /** Compute and print, but don't notify or update notification state. */
  dryRun?: boolean;
  notifier?: Notifier;
  /** Re-send a price alert for an unchanged price after this many days. Default 7. */
  renotifyAfterDays?: number;
  searchOptions?: Omit<SearchOptions, 'condition' | 'onProgress'>;
  onItem?: (r: WatchCheckResult) => void;
  now?: () => Date;
}

const DAY_MS = 86_400_000;

export function shouldNotifyPrice(item: WatchItem, price: number, now: Date, renotifyAfterDays = 7): boolean {
  if (price > item.targetPrice) return false;
  if (item.lastNotifiedPrice == null || item.lastNotifiedAt == null) return true;
  if (price < item.lastNotifiedPrice - 0.005) return true; // dropped further since last alert
  return now.getTime() - Date.parse(item.lastNotifiedAt) >= renotifyAfterDays * DAY_MS;
}

export function buildMessage(item: WatchItem, result: SearchResult, priceAlert: boolean, newCodes: string[]): NtfyMessage {
  const best = result.best;
  const lines: string[] = [];
  if (best) {
    lines.push(
      `${best.storeName}: ${formatPrice(best.effectivePrice)} (target ${formatPrice(item.targetPrice)}) — ${VERDICT_LABEL[result.assessment.verdict]}`,
    );
    if (result.assessment.reasons[0]) lines.push(result.assessment.reasons[0]);
  }
  if (newCodes.length) {
    const details = newCodes.map((c) => {
      const pc = result.promoCodes.find((p) => p.code === c);
      return pc ? `${c} (${pc.source})` : c;
    });
    lines.push(`New promo code${newCodes.length > 1 ? 's' : ''}: ${details.join(', ')}`);
  }
  return {
    title: priceAlert && best ? `${item.query} is ${formatPrice(best.effectivePrice)} at ${best.storeName}` : `New promo code for ${item.query}`,
    message: lines.join('\n'),
    click: best?.url,
    tags: priceAlert ? ['moneybag', 'chart_with_downwards_trend'] : ['ticket'],
    priority: priceAlert ? 4 : 3,
  };
}

export async function checkWatchlist(scout: DealScout, opts: CheckOptions = {}): Promise<WatchCheckResult[]> {
  const now = opts.now ?? (() => new Date());
  const notifier: Notifier = opts.notifier ?? ((topic, msg) => sendNtfy(topic, msg));
  const results: WatchCheckResult[] = [];

  for (const item of scout.db.listWatch()) {
    const topic = item.ntfyTopic ?? opts.ntfyTopic ?? null;
    let out: WatchCheckResult;
    try {
      const result = await scout.search(item.query, { ...opts.searchOptions, condition: item.condition, persist: !opts.dryRun });
      const best = result.best;
      const checkedAt = now();
      const priceAlert = best != null && shouldNotifyPrice(item, best.effectivePrice, checkedAt, opts.renotifyAfterDays);
      const newCodes = result.newPromoCodes;
      const wantNotify = priceAlert || newCodes.length > 0;
      const message = wantNotify ? buildMessage(item, result, priceAlert, newCodes) : undefined;
      let notified = false;
      let error: string | undefined;

      if (message && topic && !opts.dryRun) {
        try {
          await notifier(validateTopic(topic), message);
          notified = true;
        } catch (err) {
          error = `notification failed: ${err instanceof Error ? err.message : String(err)}`;
        }
      }
      if (!opts.dryRun) {
        scout.db.updateWatchCheck(item.id, {
          checkedAt: checkedAt.toISOString(),
          bestPrice: best?.effectivePrice ?? null,
          bestStore: best?.storeName ?? null,
          bestUrl: best?.url ?? null,
          ...(notified && priceAlert ? { notifiedPrice: best!.effectivePrice } : {}),
        });
      }
      out = {
        item,
        best,
        hit: best != null && best.effectivePrice <= item.targetPrice,
        newCodes,
        notified,
        topic,
        message,
        error,
        result,
      };
    } catch (err) {
      out = { item, best: null, hit: false, newCodes: [], notified: false, topic, error: err instanceof Error ? err.message : String(err) };
    }
    results.push(out);
    opts.onItem?.(out);
  }
  return results;
}

export interface WatchFile {
  ntfyTopic?: string;
  items: Array<{ query: string; target: number; condition?: 'new' | 'any'; ntfyTopic?: string; urls?: string[] }>;
}

/** Load a `watchlist.json` (used by the GitHub Actions workflow) into the database. */
export function syncWatchFile(db: DealScoutDB, path: string): { synced: number; urls: number; ntfyTopic?: string } {
  const parsed = JSON.parse(readFileSync(path, 'utf8')) as WatchFile;
  if (!parsed || !Array.isArray(parsed.items)) throw new Error(`${path}: expected { "items": [...] }`);
  let urls = 0;
  for (const it of parsed.items) {
    if (!it.query || !(Number(it.target) > 0)) throw new Error(`${path}: every item needs "query" and a positive "target"`);
    if (it.urls != null && !Array.isArray(it.urls)) throw new Error(`${path}: "urls" must be an array of product page URLs`);
    db.upsertWatch({ query: it.query, targetPrice: Number(it.target), condition: it.condition, ntfyTopic: it.ntfyTopic ?? null });
    for (const u of it.urls ?? []) {
      try {
        db.addTrackedUrl(it.query, normalizeTrackedUrl(String(u)));
        urls += 1;
      } catch (err) {
        throw new Error(`${path}: ${(err as Error).message}`);
      }
    }
  }
  return { synced: parsed.items.length, urls, ntfyTopic: parsed.ntfyTopic };
}
