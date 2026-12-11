/**
 * Demo-mode helper: seeds ~10 weeks of clearly synthetic price history for the bundled
 * fixture product so the dashboard chart and verdicts have something to show offline.
 * Only ever called against the separate demo database.
 */
import type { DealScoutDB } from '../db/database.js';
import { round2 } from '../util/price.js';
import { queryKey } from '../util/text.js';

export const DEMO_QUERY = 'Sony WH-1000XM5';
export const DEMO_TRACKED_URL = 'https://www.target.com/p/sony-wh-1000xm5-bluetooth-wireless-noise-canceling-headphones/-/A-86213535';

export function seedDemoHistory(db: DealScoutDB, now: Date, days = 70): boolean {
  const key = queryKey(DEMO_QUERY);
  if (db.historyStats(key, 365, { now }).samples > 0) return false;

  // Deterministic PRNG so the demo looks the same every time.
  let seed = 42;
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const stores = [
    { id: 'bestbuy', base: 349.99 },
    { id: 'amazon', base: 339.0 },
    { id: 'walmart', base: 344.0 },
    { id: 'target', base: 349.99 },
  ];
  for (let d = days; d >= 1; d--) {
    const day = new Date(now.getTime() - d * 86_400_000);
    // A holiday-style dip ~3 weeks ago, otherwise hovering around $330–$350.
    const dip = d >= 18 && d <= 24 ? 50 : 0;
    for (const s of stores) {
      if (rand() < 0.25) continue;
      const price = round2(s.base - dip - rand() * 20);
      db.insertSnapshot({
        queryKey: key,
        store: s.id,
        title: `${DEMO_QUERY} Wireless Noise Canceling Headphones (demo history)`,
        url: `https://example.com/demo/${s.id}`,
        price,
        originalPrice: 399.99,
        capturedAt: new Date(day.getTime() + 12 * 3_600_000).toISOString(),
      });
    }
  }
  db.upsertWatch({ query: DEMO_QUERY, targetPrice: 300 });
  // Target disallows its search page in robots.txt, but its product pages are fine — show the workaround.
  db.addTrackedUrl(DEMO_QUERY, DEMO_TRACKED_URL);
  return true;
}
