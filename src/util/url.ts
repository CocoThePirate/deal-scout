/** URL safety helpers for anything that makes requests to user- or page-supplied URLs. */

/** True when `url` is http(s) and on the same registrable site as `homepage` (e.g. www.newegg.com ↔ newegg.com). */
export function isSameSite(url: string, homepage: string): boolean {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    const site = new URL(homepage).hostname.replace(/^www\./, '');
    return u.hostname === site || u.hostname.endsWith(`.${site}`);
  } catch {
    return false;
  }
}

/** Loopback, private, link-local and local-only names — never valid targets for tracked pages. */
export function isPrivateHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || /\.(localhost|local|internal|lan|home\.arpa)$/.test(h)) return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  if (h.includes(':')) {
    return h === '::' || h === '::1' || /^f[cd]/.test(h) || /^fe[89ab]/.test(h) || h.startsWith('::ffff:');
  }
  return !h.includes('.'); // single-label names ("router", "nas") are local
}

/**
 * Validate and normalise a product-page URL a user wants to track: public http(s) only,
 * no credentials, fragment removed. Throws with a human readable message.
 */
export function normalizeTrackedUrl(input: string): string {
  let u: URL;
  try {
    u = new URL(input.trim());
  } catch {
    throw new Error(`Not a valid URL: ${input}`);
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('Only http(s) product pages can be tracked');
  if (u.username || u.password) throw new Error('URLs with embedded credentials are not allowed');
  if (isPrivateHost(u.hostname)) throw new Error(`Refusing to track a local/private address (${u.hostname})`);
  if (u.toString().length > 2000) throw new Error('URL is too long');
  u.hash = '';
  return u.toString();
}

/** Comparable form of a product URL: no query, fragment or trailing slash; Amazon reduced to /dp/ASIN. */
export function urlIdentity(url: string): string {
  try {
    const u = new URL(url);
    const asin = /\/dp\/([A-Z0-9]{10})/.exec(u.pathname)?.[1];
    if (asin) return `${u.hostname.replace(/^www\./, '')}/dp/${asin}`;
    return `${u.hostname.replace(/^www\./, '')}${u.pathname.replace(/\/+$/, '')}`;
  } catch {
    return url;
  }
}
