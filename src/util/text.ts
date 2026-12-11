/** Text normalisation helpers. */

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/** Remove control/bidi characters so scraped text can't inject terminal escape sequences. */
export function stripControlChars(s: string): string {
  return s.replace(CONTROL_CHARS, '');
}

export function collapseWhitespace(s: string): string {
  return stripControlChars(s.replace(/\s+/g, ' ')).trim();
}

/** Stable key used to group searches/history for the "same" query. */
export function queryKey(query: string): string {
  return collapseWhitespace(query.toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, ' '));
}

export function truncate(input: string, max: number): string {
  const s = stripControlChars(input);
  if (s.length <= max) return s;
  return `${s.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

export function unique<T>(items: Iterable<T>): T[] {
  return [...new Set(items)];
}

/** Resolve a possibly-relative URL against a base, returning '' when invalid. */
export function absoluteUrl(href: string | undefined | null, base: string): string {
  if (!href) return '';
  try {
    const u = new URL(href.trim(), base);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : '';
  } catch {
    return '';
  }
}

/** Strip HTML tags & decode the handful of entities we see in RSS/JSON payloads. */
export function stripHtml(html: string): string {
  return collapseWhitespace(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&#x27;|&apos;/g, "'")
      .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d))),
  );
}
