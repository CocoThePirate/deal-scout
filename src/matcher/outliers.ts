/**
 * Price outlier filtering — the last line of defence against accessories, parts and
 * marketplace gouging that slipped past the title heuristics.
 */
import { median } from '../util/price.js';

export interface OutlierOptions {
  /** Prices below `reference * lowRatio` are dropped. Default 0.4. */
  lowRatio?: number;
  /** With a known MSRP, prices above `msrp * highRatioMsrp` are dropped. Default 1.75. */
  highRatioMsrp?: number;
  /** Without MSRP, prices above `median * highRatioMedian` are dropped (needs ≥4 prices). Default 3. */
  highRatioMedian?: number;
  msrp?: number | null;
}

export interface OutlierVerdict {
  outlier: boolean;
  reason?: string;
}

export function classifyOutliers(prices: number[], opts: OutlierOptions = {}): OutlierVerdict[] {
  const lowRatio = opts.lowRatio ?? 0.4;
  const highMsrp = opts.highRatioMsrp ?? 1.75;
  const highMedian = opts.highRatioMedian ?? 3;
  const med = median(prices);
  const msrp = opts.msrp ?? null;
  // Prefer MSRP as the reference; otherwise the peer median (only meaningful with ≥3 prices).
  const reference = msrp ?? (prices.length >= 3 ? med : null);

  return prices.map((p) => {
    if (reference != null && p < reference * lowRatio) {
      return { outlier: true, reason: `price outlier ($${p} is far below the typical $${reference})` };
    }
    if (msrp != null && p > msrp * highMsrp) {
      return { outlier: true, reason: `price outlier ($${p} is far above MSRP $${msrp})` };
    }
    if (msrp == null && med != null && prices.length >= 4 && p > med * highMedian) {
      return { outlier: true, reason: `price outlier ($${p} is far above the typical $${med})` };
    }
    return { outlier: false };
  });
}
