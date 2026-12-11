/**
 * Zero-dependency local dashboard server: JSON API + Server-Sent Events for live search
 * progress + static files from ./web.
 *
 * Hardening for a localhost tool: binds 127.0.0.1 by default, rejects unexpected Host
 * headers (DNS-rebinding), requires JSON + same-origin for mutating requests (CSRF), and
 * serves a strict Content-Security-Policy.
 */
import { readFile, stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, resolve, sep } from 'node:path';
import { VERSION, WEB_DIR } from '../config.js';
import { validateTopic } from '../core/notify.js';
import type { DealScout } from '../core/scout.js';
import { storeForUrl } from '../core/tracking.js';
import { checkWatchlist } from '../core/watchlist.js';
import { normalizeTrackedUrl } from '../util/url.js';
import type { ProgressEvent } from '../types.js';

export interface ServerOptions {
  scout: DealScout;
  port?: number;
  host?: string;
  webDir?: string;
  /** Shown in the UI so fixture data is never mistaken for live prices. */
  demo?: boolean;
}

export interface RunningServer {
  url: string;
  port: number;
  server: Server;
  close(): Promise<void>;
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};

const SECURITY_HEADERS: Record<string, string> = {
  'content-security-policy':
    "default-src 'self'; img-src 'self' https: data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
};

class HttpProblem extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...SECURITY_HEADERS });
  res.end(payload);
}

async function readJson(req: IncomingMessage, limit = 64 * 1024): Promise<Record<string, unknown>> {
  const type = req.headers['content-type'] ?? '';
  if (!type.toLowerCase().startsWith('application/json')) throw new HttpProblem(415, 'Content-Type must be application/json');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new HttpProblem(413, 'Request body too large');
    chunks.push(chunk as Buffer);
  }
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error();
    return parsed as Record<string, unknown>;
  } catch {
    throw new HttpProblem(400, 'Invalid JSON body');
  }
}

function trackedUrlFrom(value: unknown): string {
  try {
    return normalizeTrackedUrl(String(value ?? ''));
  } catch (err) {
    throw new HttpProblem(400, (err as Error).message);
  }
}

function searchOptsFrom(params: URLSearchParams) {
  const stores = params.get('stores');
  const condition = params.get('condition') === 'any' ? 'any' : 'new';
  return {
    stores: stores ? stores.split(',').filter(Boolean) : undefined,
    condition: condition as 'new' | 'any',
    deals: params.get('deals') !== '0',
    deep: params.get('deep') === '1',
  };
}

export async function startServer(opts: ServerOptions): Promise<RunningServer> {
  const { scout } = opts;
  const host = opts.host ?? '127.0.0.1';
  const webDir = resolve(opts.webDir ?? WEB_DIR);
  let port = opts.port ?? 3456;

  const allowedHosts = () => new Set([`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`, `${host}:${port}`]);
  const allowedOrigins = () => new Set([...allowedHosts()].map((h) => `http://${h}`));
  const openBind = host === '0.0.0.0' || host === '::';

  async function serveStatic(pathname: string, res: ServerResponse): Promise<void> {
    let decoded: string;
    try {
      decoded = decodeURIComponent(pathname);
    } catch {
      throw new HttpProblem(400, 'Malformed URL');
    }
    if (decoded.includes('\0')) throw new HttpProblem(400, 'Malformed URL');
    const rel = pathname === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
    const file = resolve(join(webDir, rel));
    if (!file.startsWith(webDir + sep) && file !== webDir) throw new HttpProblem(403, 'Forbidden');
    try {
      const info = await stat(file);
      if (!info.isFile()) throw new Error('not a file');
    } catch {
      throw new HttpProblem(404, 'Not found');
    }
    const body = await readFile(file);
    res.writeHead(200, {
      'content-type': MIME[extname(file).toLowerCase()] ?? 'application/octet-stream',
      'cache-control': 'no-cache',
      ...SECURITY_HEADERS,
    });
    res.end(body);
  }

  async function streamSearch(query: string, params: URLSearchParams, req: IncomingMessage, res: ServerResponse): Promise<void> {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
      ...SECURITY_HEADERS,
    });
    let open = true;
    req.on('close', () => {
      open = false;
    });
    const send = (event: string, data: unknown) => {
      if (open) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    const opts = searchOptsFrom(params);
    const wanted = opts.stores?.map((s) => s.trim().toLowerCase());
    const stores = scout.adapters.filter((a) => !wanted || wanted.includes(a.id));
    const tracked = scout.db
      .listTrackedUrls(query)
      .map((t) => ({ t, store: storeForUrl(t.url, scout.adapters) }))
      .filter(({ store }) => !wanted || wanted.includes(store.id))
      .map(({ t, store }) => ({ id: `tracked-${t.id}`, name: `${store.name} page` }));
    send('start', {
      query,
      stores: stores.map((a) => ({ id: a.id, name: a.name })),
      dealSources: scout.dealSources.map((s) => ({ id: s.id, name: s.name })),
      tracked,
    });
    try {
      const result = await scout.search(query, { ...opts, onProgress: (e: ProgressEvent) => send('progress', e) });
      send('result', result);
    } catch (err) {
      send('failure', { message: err instanceof Error ? err.message : String(err) });
    }
    if (open) res.end();
  }

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const hostHeader = (req.headers.host ?? '').toLowerCase();
    if (!openBind && !allowedHosts().has(hostHeader)) throw new HttpProblem(421, 'Unexpected Host header');

    const url = new URL(req.url ?? '/', `http://${hostHeader || 'localhost'}`);
    const { pathname, searchParams } = url;
    const method = req.method ?? 'GET';

    if (method !== 'GET' && method !== 'HEAD') {
      const origin = req.headers.origin;
      if (origin && !openBind && !allowedOrigins().has(origin.toLowerCase())) throw new HttpProblem(403, 'Cross-origin request rejected');
    }

    // Browsers label every request with Sec-Fetch-Site. Refuse API calls that another site (or
    // another localhost port) made on the user's behalf — e.g. <img src="http://localhost:3456/api/…">
    // trying to trigger searches or watchlist checks. Applies even when bound to 0.0.0.0.
    const fetchSite = String(req.headers['sec-fetch-site'] ?? '');
    if (pathname.startsWith('/api/') && fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
      throw new HttpProblem(403, 'Cross-site request rejected');
    }

    if (!pathname.startsWith('/api/')) {
      if (method !== 'GET' && method !== 'HEAD') throw new HttpProblem(405, 'Method not allowed');
      return serveStatic(pathname, res);
    }

    // ----- API
    if (method === 'GET' && pathname === '/api/meta') {
      return sendJson(res, 200, {
        version: VERSION,
        demo: Boolean(opts.demo),
        respectRobots: scout.http.respectRobots,
        stores: scout.adapters.map((a) => ({ id: a.id, name: a.name, kind: a.kind, notes: a.notes, homepage: a.homepage })),
        dealSources: scout.dealSources.map((s) => ({ id: s.id, name: s.name, notes: s.notes })),
      });
    }

    if (method === 'GET' && (pathname === '/api/search' || pathname === '/api/search/stream')) {
      const q = (searchParams.get('q') ?? '').trim();
      if (!q) throw new HttpProblem(400, 'Missing ?q=');
      if (q.length > 200) throw new HttpProblem(400, 'Query too long');
      const opts = searchOptsFrom(searchParams);
      const unknown = (opts.stores ?? []).filter((id) => !scout.adapters.some((a) => a.id === id.trim().toLowerCase()));
      if (unknown.length) throw new HttpProblem(400, `Unknown store(s): ${unknown.join(', ')}`);
      if (pathname.endsWith('/stream')) return streamSearch(q, searchParams, req, res);
      return sendJson(res, 200, await scout.search(q, opts));
    }

    if (method === 'GET' && pathname === '/api/watchlist') {
      const pages = scout.db.listTrackedUrls();
      return sendJson(
        res,
        200,
        scout.db.listWatch().map((w) => ({ ...w, trackedUrls: pages.filter((p) => p.queryKey === w.queryKey) })),
      );
    }

    // ----- tracked product pages
    if (method === 'GET' && pathname === '/api/tracked-urls') {
      const q = (searchParams.get('q') ?? '').trim();
      return sendJson(res, 200, scout.db.listTrackedUrls(q || undefined));
    }
    if (method === 'POST' && pathname === '/api/tracked-urls') {
      const body = await readJson(req);
      const query = String(body.query ?? '').trim();
      if (!query || query.length > 200) throw new HttpProblem(400, '"query" is required');
      const url = trackedUrlFrom(body.url);
      return sendJson(res, 201, scout.db.addTrackedUrl(query, url));
    }
    const delTracked = /^\/api\/tracked-urls\/(\d+)$/.exec(pathname);
    if (method === 'DELETE' && delTracked) {
      if (!scout.db.removeTrackedUrl(Number(delTracked[1]))) throw new HttpProblem(404, 'No such tracked page');
      return sendJson(res, 200, { ok: true });
    }

    if (method === 'POST' && pathname === '/api/watchlist') {
      const body = await readJson(req);
      const query = String(body.query ?? '').trim();
      const targetPrice = Number(body.targetPrice);
      if (!query || query.length > 200) throw new HttpProblem(400, '"query" is required');
      if (!(targetPrice > 0)) throw new HttpProblem(400, '"targetPrice" must be a positive number');
      let ntfyTopic: string | null = null;
      if (body.ntfyTopic) {
        try {
          ntfyTopic = validateTopic(String(body.ntfyTopic));
        } catch (err) {
          throw new HttpProblem(400, (err as Error).message);
        }
      }
      const rawUrls = body.urls == null ? [] : body.urls;
      if (!Array.isArray(rawUrls) || rawUrls.length > 20) throw new HttpProblem(400, '"urls" must be a list of up to 20 product page URLs');
      const urls = rawUrls.map(trackedUrlFrom); // validate all before saving anything
      const item = scout.db.upsertWatch({ query, targetPrice, ntfyTopic, condition: body.condition === 'any' ? 'any' : 'new' });
      for (const url of urls) scout.db.addTrackedUrl(item.query, url);
      return sendJson(res, 201, { ...item, trackedUrls: scout.db.listTrackedUrls(item.query) });
    }

    const del = /^\/api\/watchlist\/(\d+)$/.exec(pathname);
    if (method === 'DELETE' && del) {
      if (!scout.db.removeWatch(Number(del[1]))) throw new HttpProblem(404, 'No such watchlist item');
      return sendJson(res, 200, { ok: true });
    }

    if (method === 'POST' && pathname === '/api/watchlist/check') {
      const body = await readJson(req);
      const results = await checkWatchlist(scout, { dryRun: body.dryRun === true, ntfyTopic: process.env.NTFY_TOPIC || undefined });
      return sendJson(
        res,
        200,
        results.map(({ result, ...r }) => ({ ...r, verdict: result?.assessment.verdict ?? null })),
      );
    }

    if (method === 'GET' && pathname === '/api/history') {
      const q = (searchParams.get('q') ?? '').trim();
      if (!q) throw new HttpProblem(400, 'Missing ?q=');
      const days = Math.min(730, Math.max(1, Number(searchParams.get('days')) || 90));
      return sendJson(res, 200, {
        query: q,
        days,
        daily: scout.db.dailyBest(q, days),
        byStore: scout.db.storeHistory(q, days),
        stats: scout.db.historyStats(q, days),
        target: scout.db.getWatch(q)?.targetPrice ?? null,
        codes: scout.db.knownPromoCodes(q),
      });
    }

    if (method === 'GET' && pathname === '/api/tracked') {
      return sendJson(res, 200, { tracked: scout.db.trackedQueries(), watchlist: scout.db.listWatch(), recent: scout.db.listSearches(15) });
    }

    throw new HttpProblem(404, 'Unknown API route');
  }

  const server = createServer((req, res) => {
    route(req, res).catch((err: unknown) => {
      const status = err instanceof HttpProblem ? err.status : 500;
      const message = err instanceof Error ? err.message : 'Internal error';
      if (res.headersSent) {
        res.end();
        return;
      }
      sendJson(res, status, { error: status === 500 ? `Internal error: ${message}` : message });
    });
  });

  await new Promise<void>((resolvePromise, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolvePromise();
    });
  });
  port = (server.address() as AddressInfo).port;
  const displayHost = host === '127.0.0.1' || openBind ? 'localhost' : host.includes(':') ? `[${host}]` : host;

  return {
    url: `http://${displayHost}:${port}`,
    port,
    server,
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections?.();
        server.close(() => r());
      }),
  };
}
