/** Price parsing and formatting helpers (USD-first, tolerant of messy retail markup). */

const PRICE_RE = /(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?/;

/** Round to cents, avoiding binary float noise. */
export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Parse a price out of a number or a string such as `"$1,299.99"`, `"Now $279.99"`,
 * `"$348.00 - $399.99"` (first value wins) or `"Was: $399.99"`.
 * Returns null for missing, zero, negative or non-finite values.
 */
export function parsePrice(input: unknown): number | null {
  if (input == null) return null;
  if (typeof input === 'number') {
    return Number.isFinite(input) && input > 0 ? round2(input) : null;
  }
  if (typeof input !== 'string') return null;
  const text = input.replace(/ /g, ' ').trim();
  if (!text) return null;
  const m = PRICE_RE.exec(text);
  if (!m) return null;
  const whole = m[1].replace(/,/g, '');
  const cents = m[2] ? m[2].padEnd(2, '0') : '00';
  const value = Number(`${whole}.${cents}`);
  return Number.isFinite(value) && value > 0 ? round2(value) : null;
}

/** Join a split price like Amazon/Newegg `<strong>279</strong><sup>.99</sup>`. */
export function joinSplitPrice(whole: string | undefined, fraction: string | undefined): number | null {
  if (!whole) return null;
  const w = whole.replace(/[^\d]/g, '');
  const f = (fraction ?? '').replace(/[^\d]/g, '').slice(0, 2);
  if (!w) return null;
  return parsePrice(`${w}.${f || '00'}`);
}

const formatters = new Map<string, Intl.NumberFormat>();

export function formatPrice(n: number | null | undefined, currency = 'USD'): string {
  if (n == null || !Number.isFinite(n)) return '—';
  let fmt = formatters.get(currency);
  if (!fmt) {
    fmt = new Intl.NumberFormat('en-US', { style: 'currency', currency });
    formatters.set(currency, fmt);
  }
  return fmt.format(n);
}

/** Percent discount of `price` vs `original` (0–100, one decimal), or null when not a discount. */
export function discountPercent(price: number | null, original: number | null): number | null {
  if (price == null || original == null || original <= 0 || price >= original) return null;
  return Math.round(((original - price) / original) * 1000) / 10;
}

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : round2((s[mid - 1] + s[mid]) / 2);
}
