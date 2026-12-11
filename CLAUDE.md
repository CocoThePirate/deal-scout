# deal-scout — notes for coding assistants

TypeScript (ESM, Node 22.13+) CLI + local dashboard that compares retailer prices. See README.md for features.

## Commands

- `npm test` — vitest, fully offline (fixtures). Must stay green.
- `npm run typecheck` — `tsc --noEmit` over `src/` and `test/`.
- `npm run build` — compiles `src/` to `dist/` (also runs on `npm install` via `prepare`).
- `npm run dev -- <args>` — run the CLI from source with tsx, e.g. `npm run dev -- --demo search "Sony WH-1000XM5"`.

## Layout

- `src/adapters/` — one file per store; most use `defineHtmlAdapter` (JSON-LD → embedded JSON → selectors).
- `src/deals/` — Slickdeals/Reddit sources and promo-code/rebate extraction.
- `src/matcher/` — title matching, accessory/outlier filters, deal scoring.
- `src/http/` — `HttpClient` (robots.txt, throttle, retries, cache, two-tier transport), OAuth helper.
- `src/core/` — `DealScout` orchestration, tracked product pages, watchlist/ntfy, demo seeding.
- `src/db/` — SQLite via `node:sqlite` (better-sqlite3 fallback); schema migrations in `database.ts`.
- `web/` — dashboard frontend, vanilla JS, no build step. `fixtures/` — saved pages + `manifest.json`.

## Conventions

- Tests never touch the network: route requests through `createFixtureFetch` / `fixtures/manifest.json`.
  Any test that serves a bot-wall fixture should pass `escalate: false`; otherwise, on a machine with
  Patchright's Chromium installed, the client launches a real browser.
- New adapter = adapter file + entry in `ALL_ADAPTERS` + trimmed fixture + manifest route + test.
- Schema changes go in a new numbered migration in `src/db/database.ts`; never edit an old one.
- robots.txt stays enforced by default for `page`/`feed` requests.
- Keep secrets out of the cache, DB and logs: OAuth tokens live in memory (`src/http/oauth.ts`),
  `redactUrl` strips keys, and the CLI never prints ntfy topics.
- Dashboard code inserts external text with `textContent` only; links go through `safeUrl`.
- Imports use `.js` extensions (NodeNext).
