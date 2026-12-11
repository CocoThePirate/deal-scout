/**
 * Deal scoring: is the best price a Great Deal, a Fair Price, or Inflated — judged
 * against MSRP (from strike-through prices) and the price history stored in SQLite.
 */
import type { HistoryStats, Listing, PriceAssessment, RankedListing } from '../types.js';
import { formatPrice, round2 } from '../util/price.js';

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

/**
 * Most common strike-through price among new-condition listings (ties → the higher one).
 * A single store's inflated "was" price shouldn't define MSRP when others agree.
 */
export function estimateMsrp(listings: Pick<Listing, 'originalPrice' | 'condition'>[]): number | null {
  const counts = new Map<number, number>();
  for (const l of listings) {
    if (l.originalPrice == null || (l.condition !== 'new' && l.condition !== 'unknown')) continue;
    const key = Math.round(l.originalPrice * 100) / 100;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  let best: number | null = null;
  let bestCount = 0;
  for (const [price, count] of counts) {
    if (count > bestCount || (count === bestCount && best != null && price > best)) {
      best = price;
      bestCount = count;
    }
  }
  return best;
}

export const MIN_HISTORY_SAMPLES = 3;

export function assessPrice(
  best: Pick<RankedListing, 'effectivePrice'> | null,
  context: { msrp: number | null; history: HistoryStats },
): PriceAssessment {
  const { msrp, history } = context;
  if (!best) {
    return { verdict: 'unknown', score: 0, confidence: 'low', reasons: ['No matching listings with a price were found.'], msrp, history };
  }
  const price = best.effectivePrice;
  const reasons: string[] = [];
  let score = 50;
  let signals = 0;

  if (msrp != null && msrp > 0) {
    signals += 1;
    const discount = (msrp - price) / msrp;
    // Being above MSRP is penalised twice as hard as an equal discount is rewarded.
    score += discount >= 0 ? clamp(discount * 150, 0, 40) : clamp(discount * 300, -40, 0);
    if (discount >= 0.005) reasons.push(`${Math.round(discount * 100)}% below MSRP (${formatPrice(msrp)})`);
    else if (discount <= -0.005) reasons.push(`${Math.round(-discount * 100)}% above MSRP (${formatPrice(msrp)})`);
    else reasons.push(`At MSRP (${formatPrice(msrp)})`);
  }

  if (history.samples >= MIN_HISTORY_SAMPLES && history.low != null && history.median != null) {
    signals += 1;
    const vsMedian = (history.median - price) / history.median;
    score += clamp(vsMedian * 200, -30, 30);
    if (price <= history.low * 1.02) {
      score += 15;
      reasons.push(
        price < history.low
          ? `New ${history.windowDays}-day low (previous low ${formatPrice(history.low)})`
          : `Matches the ${history.windowDays}-day low (${formatPrice(history.low)})`,
      );
    }
    if (vsMedian >= 0.02) reasons.push(`${Math.round(vsMedian * 100)}% below the typical ${formatPrice(history.median)}`);
    else if (vsMedian <= -0.02) reasons.push(`${Math.round(-vsMedian * 100)}% above the typical ${formatPrice(history.median)}`);
  } else if (history.samples > 0) {
    reasons.push(`Only ${history.samples} day(s) of history so far`);
  }

  if (signals === 0) reasons.push('No MSRP or price history yet — tracking starts now');

  score = Math.round(clamp(score, 0, 100));
  const verdict = score >= 70 ? 'great' : score < 40 ? 'inflated' : 'fair';
  const confidence = signals === 2 ? 'high' : signals === 1 ? 'medium' : 'low';
  return { verdict, score, confidence, reasons, msrp: msrp != null ? round2(msrp) : null, history };
}

export const VERDICT_LABEL: Record<PriceAssessment['verdict'], string> = {
  great: 'Great Deal',
  fair: 'Fair Price',
  inflated: 'Inflated',
  unknown: 'No Data',
};
