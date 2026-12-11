import { createHash } from 'node:crypto';
import { MemoryCache, type ResponseCache } from './cache.js';
import { BlockedError, HttpError, RobotsDisallowedError } from './errors.js';
import { RobotsGuard } from './robots.js';
import { HostThrottle, realSleep } from './throttle.js';
import { UserAgentPool } from './userAgents.js';
import { silentLogger, type Logger } from '../util/logger.js';

/**
 * `page`/`feed` requests are scraping-style and are gated by robots.txt.
 * `api` requests go to documented, authenticated APIs (Best Buy, Reddit OAuth) whose
 * terms govern access instead.
 */
export type RequestKind = 'page' | 'feed' | 'api';

export interface RequestOptions {
  kind?: RequestKind;
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: string;
  /** Override cache TTL for this request. 0 disables caching of the response. */
  cacheTtlMs?: number;
  /** Skip reading from cache (still writes the fresh response). */
  fresh?: boolean;
}

export interface HttpResponse {
  url: string;
  status: number;
  body: string;
  fromCache: boolean;
}

export interface HttpClientOptions {
  fetchImpl?: typeof fetch;
  cache?: ResponseCache;
  /** Default 30 minutes. */
  cacheTtlMs?: number;
  /** Minimum spacing between requests to one host. Default 2500ms. */
  minIntervalMs?: number;
  jitterMs?: number;
  throttle?: HostThrottle;
  /** Retries for 429/5xx/network errors. Default 2. */
  maxRetries?: number;
  /** Base for exponential backoff. Default 1000ms. */
  backoffMs?: number;
  /** Never wait longer than this for a Retry-After. Default 30s. */
  maxRetryAfterMs?: number;
  timeoutMs?: number;
  /** Abort responses larger than this. Default 10 MB (big retail pages are ~2 MB). */
  maxBodyBytes?: number;
  respectRobots?: boolean;
  robotsToken?: string;
  /** Fixed user-agent (disables rotation). */
  userAgent?: string;
  /** Always bypass cache reads (e.g. `--fresh`). */
  fresh?: boolean;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  logger?: Logger;
}

interface BlockSignature {
  re: RegExp;
  reason: string;
  /** Only trust this signature on small bodies (real product pages are large). */
  smallOnly?: boolean;
}

const BLOCK_SIGNATURES: BlockSignature[] = [
  { re: /<title>\s*Just a moment\.\.\.\s*<\/title>|challenges\.cloudflare\.com|cf-chl-/i, reason: 'Cloudflare challenge' },
  { re: /bm-verify=|akam\/\d+\/pixel|sec-if-cpt-container/i, reason: 'Akamai bot manager', smallOnly: true },
  { re: /validateCaptcha|Enter the characters you see below|api-services-support@amazon\.com/i, reason: 'Amazon captcha' },
  { re: /px-captcha|Press &amp; Hold|Press & Hold to confirm/i, reason: 'PerimeterX challenge' },
  { re: /Robot or human\?/i, reason: 'bot check page' },
  { re: /<title>\s*Access Denied\s*<\/title>|errors\.edgesuite\.net/i, reason: 'Akamai access denied' },
  { re: /g-recaptcha|hcaptcha\.com\/1\/api|captcha-delivery\.com/i, reason: 'captcha', smallOnly: true },
];

const SMALL_BODY = 60_000;

/** Returns a human readable reason when the response is a bot-wall/challenge page. */
export function detectBlock(status: number, body: string): string | null {
  for (const sig of BLOCK_SIGNATURES) {
    if (sig.smallOnly && body.length > SMALL_BODY) continue;
    if (sig.re.test(body)) return sig.reason;
  }
  if (status === 403) return 'HTTP 403 (access denied)';
  return null;
}

const SENSITIVE_PARAMS = /^(api[_-]?key|key|token|access_token|client_secret|secret)$/i;

/** Remove credentials from URLs before they are logged or stored. */
export function redactUrl(url: string): string {
  try {
    const u = new URL(url);
    for (const k of [...u.searchParams.keys()]) {
      if (SENSITIVE_PARAMS.test(k)) u.searchParams.set(k, 'REDACTED');
    }
    return u.toString();
  } catch {
    return url;
  }
}

function retryAfterMs(header: string | null): number | null {
  if (!header) return null;
  const secs = Number(header);
  if (Number.isFinite(secs)) return Math.max(0, secs * 1000);
  const date = Date.parse(header);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : null;
}

const ACCEPT: Record<RequestKind, string> = {
  page: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  feed: 'application/rss+xml,application/xml,application/json;q=0.9,*/*;q=0.5',
  api: 'application/json',
};

/**
 * A polite HTTP client: per-host throttling, retry with exponential backoff (honouring
 * Retry-After), response caching, robots.txt enforcement and bot-wall detection.
 */
export class HttpClient {
  private readonly fetchImpl: typeof fetch;
  readonly cache: ResponseCache;
  private readonly throttle: HostThrottle;
  private readonly agents: UserAgentPool;
  private readonly robots: RobotsGuard;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;
  private readonly logger: Logger;
  readonly respectRobots: boolean;
  private readonly opts: Required<
    Pick<HttpClientOptions, 'cacheTtlMs' | 'maxRetries' | 'backoffMs' | 'maxRetryAfterMs' | 'timeoutMs' | 'fresh' | 'maxBodyBytes'>
  >;

  constructor(options: HttpClientOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.cache = options.cache ?? new MemoryCache();
    this.sleep = options.sleep ?? realSleep;
    this.random = options.random ?? Math.random;
    this.throttle =
      options.throttle ??
      new HostThrottle({
        minIntervalMs: options.minIntervalMs ?? 2500,
        jitterMs: options.jitterMs ?? 750,
        sleep: this.sleep,
        random: this.random,
      });
    this.agents = new UserAgentPool(undefined, options.userAgent);
    this.logger = options.logger ?? silentLogger;
    this.respectRobots = options.respectRobots ?? true;
    this.opts = {
      cacheTtlMs: options.cacheTtlMs ?? 30 * 60 * 1000,
      maxRetries: options.maxRetries ?? 2,
      backoffMs: options.backoffMs ?? 1000,
      maxRetryAfterMs: options.maxRetryAfterMs ?? 30_000,
      timeoutMs: options.timeoutMs ?? 15_000,
      maxBodyBytes: options.maxBodyBytes ?? 10 * 1024 * 1024,
      fresh: options.fresh ?? false,
    };
    this.robots = new RobotsGuard(
      (url) => this.rawFetch(url, { kind: 'page' }).then((r) => ({ status: r.status, body: r.body })),
      options.robotsToken ?? 'deal-scout',
    );
  }

  /** Whether a scraping request to `url` is permitted by robots.txt. */
  async robotsCheck(url: string) {
    return this.robots.check(url);
  }

  private cacheKey(method: string, url: string, body?: string): string {
    return createHash('sha256').update(`${method} ${url} ${body ?? ''}`).digest('hex');
  }

  private async rawFetch(url: string, opts: RequestOptions): Promise<{ status: number; body: string; headers: Headers }> {
    const kind = opts.kind ?? 'page';
    const host = new URL(url).host;
    await this.throttle.acquire(host);
    const headers: Record<string, string> = {
      'user-agent': this.agents.next(),
      accept: ACCEPT[kind],
      'accept-language': 'en-US,en;q=0.9',
      ...lowerKeys(opts.headers ?? {}),
    };
    const res = await this.fetchImpl(url, {
      method: opts.method ?? 'GET',
      headers,
      body: opts.body,
      redirect: 'follow',
      signal: AbortSignal.timeout(this.opts.timeoutMs),
    });
    const body = await readCapped(res, this.opts.maxBodyBytes, url);
    return { status: res.status, body, headers: res.headers };
  }

  async request(url: string, opts: RequestOptions = {}): Promise<HttpResponse> {
    const kind = opts.kind ?? 'page';
    const method = opts.method ?? 'GET';
    const ttl = opts.cacheTtlMs ?? this.opts.cacheTtlMs;
    const key = this.cacheKey(method, url, opts.body);
    const safeUrl = redactUrl(url);

    if (ttl > 0 && !opts.fresh && !this.opts.fresh) {
      const hit = this.cache.get(key);
      if (hit) {
        this.logger.debug(`cache hit ${safeUrl}`);
        return { url: hit.url, status: hit.status, body: hit.body, fromCache: true };
      }
    }

    if (kind !== 'api' && this.respectRobots) {
      const decision = await this.robots.check(url);
      if (!decision.allowed) throw new RobotsDisallowedError(safeUrl, decision.reason);
    }

    let attempt = 0;
    // eslint-disable-next-line no-constant-condition
    while (true) {
      let status: number;
      let body: string;
      let headers: Headers | undefined;
      try {
        this.logger.debug(`${method} ${safeUrl}${attempt ? ` (retry ${attempt})` : ''}`);
        ({ status, body, headers } = await this.rawFetch(url, opts));
      } catch (err) {
        if (attempt < this.opts.maxRetries) {
          await this.backoff(attempt, null);
          attempt += 1;
          continue;
        }
        const msg = err instanceof Error ? err.message : String(err);
        throw new HttpError(0, safeUrl, `Network error for ${safeUrl}: ${msg}`);
      }

      const blocked = kind === 'api' ? null : detectBlock(status, body);
      if (blocked) throw new BlockedError(safeUrl, blocked);

      const retryable = status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
      if (retryable && attempt < this.opts.maxRetries) {
        const ra = retryAfterMs(headers?.get('retry-after') ?? null);
        if (ra != null && ra > this.opts.maxRetryAfterMs) {
          throw new HttpError(status, safeUrl, `HTTP ${status}; Retry-After ${Math.round(ra / 1000)}s exceeds limit`);
        }
        await this.backoff(attempt, ra);
        attempt += 1;
        continue;
      }
      if (status < 200 || status >= 300) throw new HttpError(status, safeUrl);

      if (ttl > 0) this.cache.set(key, { url: safeUrl, status, body, fetchedAt: Date.now() }, ttl);
      return { url: safeUrl, status, body, fromCache: false };
    }
  }

  get(url: string, opts: RequestOptions = {}): Promise<HttpResponse> {
    return this.request(url, { ...opts, method: 'GET' });
  }

  async getJson<T = unknown>(url: string, opts: RequestOptions = {}): Promise<T> {
    const res = await this.get(url, { kind: 'api', ...opts });
    try {
      return JSON.parse(res.body) as T;
    } catch {
      throw new HttpError(res.status, res.url, `Invalid JSON from ${res.url}`);
    }
  }

  private async backoff(attempt: number, retryAfter: number | null): Promise<void> {
    const exp = this.opts.backoffMs * 2 ** attempt;
    const jitter = Math.floor(this.random() * this.opts.backoffMs);
    await this.sleep(retryAfter != null ? Math.max(retryAfter, exp) : exp + jitter);
  }
}

/** Read a response body as text, refusing to buffer more than `limit` bytes. */
async function readCapped(res: Response, limit: number, url: string): Promise<string> {
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > limit) {
    await res.body?.cancel().catch(() => {});
    throw new HttpError(res.status, redactUrl(url), `Response too large (${declared} bytes) from ${redactUrl(url)}`);
  }
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => {});
      throw new HttpError(res.status, redactUrl(url), `Response too large (>${limit} bytes) from ${redactUrl(url)}`);
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

function lowerKeys(h: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(h).map(([k, v]) => [k.toLowerCase(), v]));
}
