/** Public programmatic API. */
export * from './types.js';
export { DealScout, type DealScoutOptions, type SearchOptions } from './core/scout.js';
export { createScout, type RuntimeOptions } from './core/factory.js';
export { checkWatchlist, syncWatchFile, shouldNotifyPrice, type WatchCheckResult } from './core/watchlist.js';
export { sendNtfy, type NtfyMessage } from './core/notify.js';
export { DealScoutDB, type WatchItem } from './db/database.js';
export { HttpClient, type HttpClientOptions } from './http/client.js';
export { createFixtureFetch } from './http/fixtureFetch.js';
export { parseRobots, isAllowed, RobotsGuard } from './http/robots.js';
export { ALL_ADAPTERS, getAdapters, defineHtmlAdapter, type StoreAdapter } from './adapters/index.js';
export { ALL_DEAL_SOURCES, findDeals, extractPromoCodes } from './deals/index.js';
export * from './matcher/index.js';
export { startServer } from './web/server.js';
