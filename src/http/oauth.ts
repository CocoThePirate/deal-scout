/**
 * OAuth 2.0 client-credentials tokens for official APIs (Reddit, eBay).
 *
 * Tokens are memoised in memory only — never written to the SQLite HTTP cache, which may be
 * persisted (e.g. to a GitHub Actions cache) where others could read it.
 */
import type { HttpClient } from './client.js';

export interface ClientCredentialsRequest {
  tokenUrl: string;
  clientId: string;
  clientSecret: string;
  /** Form body, e.g. `grant_type=client_credentials&scope=…`. */
  body: string;
  headers?: Record<string, string>;
  /** Used in error messages. */
  provider: string;
}

const memo = new Map<string, { token: string; expiresAt: number }>();

export async function clientCredentialsToken(http: HttpClient, req: ClientCredentialsRequest, now: () => number = Date.now): Promise<string> {
  const key = `${req.tokenUrl} ${req.clientId} ${req.body}`;
  const hit = memo.get(key);
  if (hit && hit.expiresAt > now()) return hit.token;
  const res = await http.request(req.tokenUrl, {
    kind: 'api',
    method: 'POST',
    body: req.body,
    cacheTtlMs: 0,
    headers: {
      authorization: `Basic ${Buffer.from(`${req.clientId}:${req.clientSecret}`).toString('base64')}`,
      'content-type': 'application/x-www-form-urlencoded',
      ...(req.headers ?? {}),
    },
  });
  let parsed: { access_token?: string; expires_in?: number };
  try {
    parsed = JSON.parse(res.body) as typeof parsed;
  } catch {
    throw new Error(`${req.provider} OAuth returned invalid JSON`);
  }
  if (!parsed.access_token) throw new Error(`${req.provider} OAuth did not return an access token`);
  // Refresh 5 minutes early.
  const ttlMs = Math.max(60, (parsed.expires_in ?? 3600) - 300) * 1000;
  memo.set(key, { token: parsed.access_token, expiresAt: now() + ttlMs });
  return parsed.access_token;
}

/** Testing helper. */
export function clearTokenMemo(): void {
  memo.clear();
}
