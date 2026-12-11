import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * A `fetch` replacement that serves saved snapshots from disk. Powers the offline test
 * suite and `--demo` mode, so neither touches the network.
 *
 * `fixtures/manifest.json` maps URL regexes to files:
 *   [{ "match": "amazon\\.com/s\\?", "file": "stores/amazon/search.html", "status": 200 }]
 */
export interface FixtureRoute {
  match: string;
  file?: string;
  status?: number;
  contentType?: string;
  headers?: Record<string, string>;
}

export interface FixtureFetchOptions {
  /** Called with every requested URL (handy for assertions). */
  onRequest?: (url: string, init?: RequestInit) => void;
  /** Extra routes checked before the manifest. */
  routes?: FixtureRoute[];
}

export function loadManifest(root: string): FixtureRoute[] {
  return JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8')) as FixtureRoute[];
}

function guessType(file: string): string {
  if (file.endsWith('.json')) return 'application/json';
  if (file.endsWith('.xml')) return 'application/rss+xml';
  if (file.endsWith('.txt')) return 'text/plain';
  return 'text/html; charset=utf-8';
}

export function createFixtureFetch(root: string, options: FixtureFetchOptions = {}): typeof fetch {
  const routes = [...(options.routes ?? []), ...loadManifest(root)].map((r) => ({ ...r, re: new RegExp(r.match, 'i') }));
  const fixtureFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    options.onRequest?.(url, init);
    const route = routes.find((r) => r.re.test(url));
    if (!route) return new Response('Not found (no fixture)', { status: 404, headers: { 'content-type': 'text/plain' } });
    const body = route.file ? readFileSync(join(root, route.file), 'utf8') : '';
    return new Response(body, {
      status: route.status ?? 200,
      headers: { 'content-type': route.contentType ?? guessType(route.file ?? ''), ...(route.headers ?? {}) },
    });
  };
  return fixtureFetch as typeof fetch;
}
