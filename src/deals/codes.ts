/**
 * Heuristics for pulling promo codes, rebates and "all-time low" context out of free text
 * (store promo badges, Slickdeals posts, Reddit titles/self-text).
 */
import { collapseWhitespace, unique } from '../util/text.js';
import { round2 } from '../util/price.js';

/** Words that follow "code" in prose but are never actual codes. */
const STOPWORDS = new Set([
  'CODE', 'CODES', 'NEEDED', 'REQUIRED', 'ONLY', 'APPLIED', 'APPLIES', 'APPLY', 'AUTO', 'AUTOMATIC',
  'CHECKOUT', 'FREE', 'SAVE', 'OFF', 'NONE', 'BELOW', 'ABOVE', 'HERE', 'CART', 'WITH', 'THE', 'AND',
  'FOR', 'YMMV', 'ATL', 'EXPIRED', 'DEAD', 'NOT', 'PRIME', 'WORKS', 'WORKING', 'VALID', 'INCLUDED',
  'PAGE', 'LINK', 'POST', 'TEXT', 'EMAIL', 'SIGNUP', 'SHOWN', 'USED', 'ALSO', 'FROM', 'THIS', 'THAT',
  'SALE', 'DEAL', 'PRICE', 'NEW', 'USA', 'SHIPPING', 'ZIP', 'QR', 'UPC', 'SKU', 'MODEL', 'PROMO',
]);

const CODE_KEYWORD_RE =
  /\b(?:promo(?:tional)?\s+|coupon\s+|discount\s+|offer\s+|voucher\s+)?code\b\s*(?:is\s+)?[:=\-–]?\s*["'“‘`([]?\s*([A-Za-z0-9][A-Za-z0-9_-]{2,23})/gi;
const COUPON_COLON_RE = /\b(?:coupon|promo|voucher)\s*[:=]\s*["'“‘`([]?\s*([A-Za-z0-9][A-Za-z0-9_-]{2,23})/gi;
const USE_AT_CHECKOUT_RE = /\b(?:use|enter|apply)\s+["'“‘`]?([A-Za-z0-9][A-Za-z0-9_-]{3,23})["'”’`]?\s+(?:at|in|during)\s+(?:checkout|cart)/gi;

export interface FoundCode {
  code: string;
  context: string;
}

function looksLikeCode(candidate: string): boolean {
  if (candidate.length < 4 || candidate.length > 24) return false;
  if (!/^[A-Z0-9][A-Z0-9_-]*$/.test(candidate)) return false; // real codes are upper-case
  if (!/[A-Z]/.test(candidate)) return false; // must contain a letter
  if (/^\d+[A-Z]?$/.test(candidate) && candidate.length < 6) return false; // e.g. "4K", "1080P"
  if (STOPWORDS.has(candidate)) return false;
  return true;
}

function contextAround(text: string, index: number, length: number): string {
  const start = Math.max(0, index - 50);
  const end = Math.min(text.length, index + length + 50);
  return collapseWhitespace(`${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`);
}

/** Extract likely promo codes (with a snippet of surrounding text) from free text. */
export function extractPromoCodes(text: string): FoundCode[] {
  if (!text) return [];
  const found = new Map<string, FoundCode>();
  for (const re of [CODE_KEYWORD_RE, COUPON_COLON_RE, USE_AT_CHECKOUT_RE]) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
      const code = m[1].replace(/[-_]+$/, '');
      if (!looksLikeCode(code) || found.has(code)) continue;
      found.set(code, { code, context: contextAround(text, m.index, m[0].length) });
    }
  }
  return [...found.values()];
}

/** "$50 mail-in rebate", "$100 Visa prepaid card rebate" — the precise form, preferred. */
const REBATE_AMOUNT_RE =
  /\$\s?\d+(?:\.\d{2})?\s+(?:(?:mail[- ]in|instant|visa|prepaid|virtual|manufacturer)\s+)*(?:prepaid\s+card\s+)?rebate\b/gi;
/** Fallback when no amount is stated: "mail-in rebate available", "instant rebate". */
const REBATE_LOOSE_RE = /\b(?:mail[- ]in|instant|manufacturer)\s+rebate\b[^.;,\n]{0,30}/gi;

export function extractRebates(text: string): string[] {
  if (!text) return [];
  const precise = unique([...text.matchAll(REBATE_AMOUNT_RE)].map((m) => collapseWhitespace(m[0])));
  if (precise.length) return precise;
  return unique([...text.matchAll(REBATE_LOOSE_RE)].map((m) => collapseWhitespace(m[0]).replace(/[\s,]+$/, '')));
}

const ATL_RE = /\b(?:all[- ]time[- ]low|lowest[- ]price[- ]ever|lowest\s+ever|historic(?:al)?\s+low|new\s+low|record\s+low|best\s+price\s+ever)\b/i;

/** Does the text claim an all-time-low / record price? */
export function mentionsAllTimeLow(text: string): boolean {
  return ATL_RE.test(text) || /\bATL\b/.test(text);
}

const COUPON_HINT = /\b(coupon|code|clip|promo|w\/\s*code|checkout)\b/i;

/**
 * Savings advertised in a promo blurb that are *not* already applied to the shown price
 * (e.g. "Save $20 with coupon", "Extra 10% off with code SAVE10"). Badges like
 * "Save $50" without a coupon/code hint describe an already-applied discount and are ignored.
 */
export function couponSavings(promos: string[], price: number | null): number {
  if (price == null || price <= 0) return 0;
  let best = 0;
  for (const raw of promos) {
    if (!COUPON_HINT.test(raw)) continue;
    const text = raw.replace(/,/g, '');
    const dollar = /(?:save|extra|get)?\s*\$\s?(\d+(?:\.\d{1,2})?)\s*(?:off|discount|coupon|instant\s+savings)?/i.exec(text);
    const pct = /(\d{1,2}(?:\.\d)?)\s*%\s*(?:off|discount|savings|coupon)?/i.exec(text);
    if (pct) best = Math.max(best, (price * Number(pct[1])) / 100);
    if (dollar && /(save|off|extra|coupon|discount)/i.test(text)) best = Math.max(best, Number(dollar[1]));
  }
  return round2(Math.min(best, price * 0.9));
}
