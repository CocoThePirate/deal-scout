import { createHash } from 'node:crypto';
import { CookieJar } from 'tough-cookie';
import { Impit } from 'impit';
import { MemoryCache, type ResponseCache } from './cache.js';
import { BlockedError, HttpError, RobotsDisallowedError } from './errors.js';
import { RobotsGuard } from './robots.js';
import { HostThrottle, realSleep } from './throttle.js';
import { browserFetch, type BrowserResult } from './browser.js';
import { silentLogger, type Logger } from '../util/logger.js';

/**
 * `page`/`feed` requests are scraping-style and are gated by robots.txt.
 * `api` requests go to documented, authenticated APIs whose terms govern access instead.
 */
export type RequestKind = 'page' | 'feed' | 'api';

export interface RequestOptions {
  kind?: RequestKind;
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: string;
  cacheTtlMs?: number;
  fresh?: boolean;
}

export interface HttpResponse {
  url: string;
  status: number;
  body: string;
  fromCache: boolean;
}

export type BrowserTransport = (url: string, opts: { timeoutMs: number }) => Promise<BrowserResult>;

export interface HttpClientOptions {
  /** Tier 1 transport. Defaults to impit impersonating Chrome's TLS/HTTP2 fingerprint. */
  fetchImpl?: typeof fetch;
  /** Tier 2 transport. Defaults to patchright. */
  browserFetch?: BrowserTransport;
  /** Disable tier 2 (tier 1 only). Default true. */
  escalate?: boolean;
  browserTimeoutMs?: number;
  cache?: ResponseCache;
  cacheTtlMs?: number;
  minIntervalMs?: number;
  jitterMs?: number;
  throttle?: HostThrottle;
  maxRetries?: number;
  backoffMs?: number;
  maxRetryAfterMs?: number;
  timeoutMs?: number;
  maxBodyBytes?: number;
  respectRobots?: boolean;
  robotsToken?: string;
  /** Fixed UA. Overrides the impersonated one, which breaks UA/TLS consistency. */
  userAgent?: string;
  fresh?: boolean;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  logger?: Logger;
}

interface BlockSignature {
  re: RegExp;
  reason: string;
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

function hasProductData(body: string): boolean {
  return /"@type"\s*:\s*"(Product|Offer)"/i.test(body) || /itemprop="price"/i.test(body);
}

/** Returns a reason when the response is a bot-wall page. */
export function detectBlock(status: number, body: string): string | null {
  // A 200 with product markup is the page we wanted; a footer captcha widget is not a wall.
  const content = status === 200 && body.length > 2_000 && hasProductData(body);
  for (const sig of BLOCK_SIGNATURES) {
    if (sig.smallOnly && body.length > SMALL_BODY) continue;
    if (!sig.re.test(body)) continue;
    if (content && sig.reason === 'captcha') continue;
    return sig.reason;
  }
  if (status === 403) return 'HTTP 403 (access denied)';
  return null;
}

const SENSITIVE_PARAMS = /^(api[_-]?key|key|token|access_token|client_secret|secret)$/i;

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
 * Polite HTTP client: per-host throttling, retry with backoff (honouring Retry-After),
 * caching, robots.txt enforcement, and a two-tier transport.
 *
 * Tier 1 impersonates a Chrome TLS/HTTP2 handshake (impit) and keeps a cookie jar so
 * cf_clearance survives between requests. Tier 2 is a real browser, reached only when
 * tier 1 gets a challenge page. BlockedError is raised only after both fail.
 */
export class HttpClient {
  private readonly fetchImpl: typeof fetch;
  readonly cache: ResponseCache;
  private readonly throttle: HostThrottle;
  private readonly robots: RobotsGuard;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;
  private readonly logger: Logger;
  readonly respectRobots: boolean;
  private readonly escalate: boolean;
  private readonly browserFetch: BrowserTransport;
  private readonly userAgent?: string;
  private readonly jar = new CookieJar();
  private readonly impit: Impit;
  private readonly opts: Required<
    Pick<
      HttpClientOptions,
      'cacheTtlMs' | 'maxRetries' | 'backoffMs' | 'maxRetryAfterMs' | 'timeoutMs' | 'fresh' | 'maxBodyBytes' | 'browserTimeoutMs'
    >
  >;

  constructor(options: HttpClientOptions = {}) {
    this.sleep = options.sleep ?? realSleep;
    this.random = options.random ?? Math.random;
    this.opts = {
      cacheTtlMs: options.cacheTtlMs ?? 30 * 60 * 1000,
      maxRetries: options.maxRetries ?? 2,
      backoffMs: options.backoffMs ?? 1000,
      maxRetryAfterMs: options.maxRetryAfterMs ?? 30_000,
      timeoutMs: options.timeoutMs ?? 15_000,
      maxBodyBytes: options.maxBodyBytes ?? 10 * 1024 * 1024,
      fresh: options.fresh ?? false,
      browserTimeoutMs: options.browserTimeoutMs ?? 45_000,
    };
    this.impit = new Impit({
      browser: 'chrome142',
      cookieJar: this.jar as never,
      followRedirects: true,
      timeout: this.opts.timeoutMs,
    });
    this.fetchImpl =
      options.fetchImpl ?? ((input: any, init?: any) => this.impit.fetch(String(input), init) as unknown as Promise<Response>);
    this.cache = options.cache ?? new MemoryCache();
    this.throttle =
      options.throttle ??
      new HostThrottle({
        minIntervalMs: options.minIntervalMs ?? 2500,
        jitterMs: options.jitterMs ?? 750,
        sleep: this.sleep,
        random: this.random,
      });
    this.logger = options.logger ?? silentLogger;
    this.respectRobots = options.respectRobots ?? true;
    this.escalate = options.escalate ?? true;
    this.browserFetch = options.browserFetch ?? browserFetch;
    this.userAgent = options.userAgent;
    this.robots = new RobotsGuard(
      (url) => this.rawFetch(url, { kind: 'page' }).then((r) => ({ status: r.status, body: r.body })),
      options.robotsToken ?? 'deal-scout',
    );
  }

  async robotsCheck(url: string) {
    return this.robots.check(url);
  }

  private cacheKey(method: string, url: string, body?: string): string {
    return createHash('sha256').update(`${method} ${url} ${body ?? ''}`).digest('hex');
  }

  private headersFor(kind: RequestKind, extra?: Record<string, string>): Record<string, string> {
    const headers: Record<string, string> = {
      accept: ACCEPT[kind],
      'accept-language': 'en-US,en;q=0.9',
      ...lowerKeys(extra ?? {}),
    };
    // Only send a UA when fixed; otherwise impit supplies one matching its fingerprint.
    if (this.userAgent) headers['user-agent'] = this.userAgent;
    return headers;
  }

  private async rawFetch(url: string, opts: RequestOptions): Promise<{ status: number; body: string; headers: Headers }> {
    const kind = opts.kind ?? 'page';
    await this.throttle.acquire(new URL(url).host);
    const res = await this.fetchImpl(url, {
      method: opts.method ?? 'GET',
      headers: this.headersFor(kind, opts.headers),
      body: opts.body,
      redirect: 'follow',
      signal: AbortSignal.timeout(this.opts.timeoutMs),
    });
    const body = await readCapped(res, this.opts.maxBodyBytes, url);
    return { status: res.status, body, headers: res.headers };
  }

  /** Tier 2. Null when unavailable, errored, or still walled. Cookies go into the jar. */
  private async tryBrowser(url: string, safeUrl: string): Promise<{ status: number; body: string } | null> {
    if (!this.escalate) return null;
    await this.throttle.acquire(new URL(url).host);
    this.logger.debug(`escalating to browser ${safeUrl}`);
    try {
      const res = await this.browserFetch(url, { timeoutMs: this.opts.browserTimeoutMs });
      for (const c of res.cookies) {
        const cookie = `${c.name}=${c.value}; Domain=${c.domain}; Path=${c.path}${c.secure ? '; Secure' : ''}${
          c.expires > 0 ? `; Expires=${new Date(c.expires * 1000).toUTCString()}` : ''
        }`;
        await this.jar.setCookie(cookie, `https://${new URL(url).host}`).catch(() => undefined);
      }
      if (detectBlock(res.status, res.body)) {
        this.logger.debug(`browser tier still blocked ${safeUrl}`);
        return null;
      }
      return { status: res.status, body: res.body };
    } catch (err) {
      this.logger.debug(`browser tier failed ${safeUrl}: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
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
      if (blocked) {
        // Once per request, outside the retry loop: a browser attempt is expensive.
        const cleared = await this.tryBrowser(url, safeUrl);
        if (cleared) {
          if (ttl > 0) this.cache.set(key, { url: safeUrl, status: cleared.status, body: cleared.body, fetchedAt: Date.now() }, ttl);
          return { url: safeUrl, status: cleared.status, body: cleared.body, fromCache: false };
        }
        throw new BlockedError(safeUrl, blocked);
      }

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