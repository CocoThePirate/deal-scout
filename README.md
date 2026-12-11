# deal-scout

[![CI](https://github.com/CocoThePirate/deal-scout/actions/workflows/ci.yml/badge.svg)](https://github.com/CocoThePirate/deal-scout/actions/workflows/ci.yml)

**Find the real best price.** Give `deal-scout` a product name and it checks reputable retailers, throws out
accessories and look-alike models, surfaces promo codes and community deal posts, and tells you whether today's
price is actually good — compared with MSRP and with the price history it keeps in a local SQLite database.

Use it from the terminal, in a local web dashboard, or on a daily GitHub Actions schedule with push
notifications.

<p align="center">
  <img src="docs/dashboard.png" alt="deal-scout web dashboard comparing Sony WH-1000XM5 prices across nine stores and a tracked product page, with a Great Deal verdict, promo code and per-store offer cards" width="100%">
</p>
<p align="center"><sub>The local dashboard (<code>deal-scout --demo ui</code>, bundled demo data) — and the same search in the terminal:</sub></p>

```text
$ deal-scout search "Sony WH-1000XM5"

┌────┬──────────────┬────────────────────────────────────────────────┬─────────┬───────────┬─────────┬──────┬──────────┬───────┬──────────────────────────┐
│ #  │ Store        │ Product                                        │   Price │ Effective │    List │  Off │ Stock    │ Cond. │ Promo                    │
├────┼──────────────┼────────────────────────────────────────────────┼─────────┼───────────┼─────────┼──────┼──────────┼───────┼──────────────────────────┤
│ ★  │ Newegg       │ Sony WH-1000XM5/B Wireless Industry Leading N… │ $299.99 │  $284.99* │ $399.99 │ -29% │ ?        │ —     │ SONYXM5DEAL              │
│ 2  │ eBay         │ Sony WH-1000XM5 Wireless Noise Canceling Head… │ $294.99 │  $294.99  │ $399.99 │ -26% │ In stock │ New   │ Seller audio_outlet_usa… │
│ 3  │ Micro Center │ Sony WH-1000XM5 Wireless Noise Canceling Head… │ $299.99 │  $299.99  │ $399.99 │ -25% │ In stock │ —     │ Clearance: limited quan… │
│ 4  │ Amazon       │ Sony WH-1000XM5 The Best Wireless Noise Cance… │ $328.00 │  $308.00* │ $399.99 │ -23% │ ?        │ —     │ Limited time deal        │
│ …  │              │                                                │         │           │         │      │          │       │                          │
│ 6  │ Target ⌖     │ Sony WH-1000XM5 Bluetooth Wireless Noise-Canc… │ $324.99 │  $324.99  │ $399.99 │ -19% │ In stock │ New   │ —                        │
│ …  │              │                                                │         │           │         │      │          │       │                          │
└────┴──────────────┴────────────────────────────────────────────────┴─────────┴───────────┴─────────┴──────┴──────────┴───────┴──────────────────────────┘
  * effective price after a coupon/promo code shown on the store page
  ⌖ from a product page you track (deal-scout track list)

 GREAT DEAL  $284.99 at Newegg · score 100/100 · high confidence
  • 29% below MSRP ($399.99)
  • 13% below the typical $329.21
  → https://www.newegg.com/p/N82E16826R270001

Promo codes
  SONYXM5DEAL NEW via Newegg — Save $15 with promo code SONYXM5DEAL, limited offer

17 listing(s) filtered out as accessories, other models or outliers (--show-filtered to list).

Stores: ✓ Best Buy (5) · ✓ eBay (4) · ✓ Amazon (5) · ✓ Target (3) · ✓ Walmart (4) · ✓ Newegg (4) · ✓ B&H Photo (3) · ✓ Micro Center (2) · ✓ REI (3)
Deals:  ✓ Slickdeals (2) · ✓ Reddit (4)
Pages:  ✓ Target page (1)
```

<sub>Output from the offline demo (`deal-scout --demo search "Sony WH-1000XM5"`), which uses bundled fixture snapshots — prices are illustrative.</sub>

---

## Features

- **9 store adapters** — Best Buy (official Products API, with HTML fallback), **eBay (official Browse API)**,
  Amazon, Target, Walmart, Newegg, B&H Photo, Micro Center and REI — behind one small `StoreAdapter` interface.
  Extraction tries **schema.org JSON-LD** first, then site-specific embedded JSON (e.g. `__NEXT_DATA__`), then CSS
  selectors.
- **Tracked product pages** — pin the exact product URLs you care about (`deal-scout track add …`). Many stores
  disallow automated *search* in robots.txt but allow *product* pages, so this keeps Walmart, Target, B&H and REI in
  play without ignoring robots.txt — and a pinned page is never the wrong product.
- **Normalised listings**: title, price, list/MSRP price (for a real % discount), stock, condition
  (new / open-box / refurbished / used), direct URL, promo badges, **on-page promo codes** and clip-coupon savings
  (so "Save $20 with coupon" lowers the *effective* price; "Save $70" that's already applied doesn't).
- **Deal & promo finder**: Slickdeals RSS search and Reddit (`r/deals`, `r/buildapcsales`) — extracts promo codes,
  rebates ("$50 mail-in rebate") and "all-time low" mentions, and drops expired/irrelevant posts.
- **Smart matcher**: model-number-aware token matching (`WH-1000XM5` = `WH1000XM5/B`, but `Q1` ≠ `Q10` and
  `Q1 Pro` ≠ `Q1 Max`), accessory detection (ear pads, cases, keycaps, "… for Sony WH-1000XM5"), and price-outlier
  filtering. Every rejected listing comes with a reason (`--show-filtered`).
- **Verdicts**: **Great Deal / Fair Price / Inflated**, scored 0–100 against MSRP *and* stored price history
  (90-day low and median), with a confidence level and human-readable reasons.
- **Polite HTTP**: per-host throttling with jitter, retries with exponential backoff (honours `Retry-After`),
  SQLite response cache, **robots.txt enforcement on by default**, and bot-wall detection that stops immediately
  and reports "blocked" — it never tries to solve captchas or evade protection.
- **Watchlist + push notifications** via [ntfy](https://ntfy.sh) when an item hits your target price or a new promo
  code appears — run it locally, on cron, or with the included **GitHub Actions workflow**.
- **Local web dashboard** (`deal-scout ui`): live per-store progress, side-by-side store cards, one-click code
  copying, price-history charts and watchlist management. No build step, no CDN, strict CSP.
- **243 offline tests** over saved HTML/JSON fixtures — fast and deterministic.

## Quick start

Requires **Node.js 22.13+** (uses the built-in `node:sqlite`). Node 20.18+ also works if you add `better-sqlite3`.

```bash
git clone https://github.com/CocoThePirate/deal-scout.git
cd deal-scout
npm install          # also builds dist/
npm link             # puts `deal-scout` on your PATH (or use `npx deal-scout …` inside the repo)

deal-scout --demo search "Sony WH-1000XM5"   # offline demo, no network
deal-scout search "Sony WH-1000XM5"          # live
deal-scout ui                                # dashboard at http://localhost:3456
```

> **Tip:** get a free [Best Buy API key](https://developer.bestbuy.com) and an [eBay developer keyset](https://developer.ebay.com)
> (`BESTBUY_API_KEY`, `EBAY_CLIENT_ID`, `EBAY_CLIENT_SECRET`). Official APIs are far more reliable than scraping
> (see [Responsible use & reality check](#responsible-use--reality-check)). For stores without an API, pin product
> pages with `deal-scout track add` (see [Tracked product pages](#tracked-product-pages)).

## CLI

```text
deal-scout [global options] <command>

Global options
  --db <path>        SQLite database (default $DEAL_SCOUT_DB or ~/.deal-scout/deal-scout.db)
  --demo             offline demo: answer every request from bundled fixtures (uses a separate demo DB)
  --ignore-robots    do not enforce robots.txt (you are responsible for complying with site terms)
  --fresh            bypass the HTTP response cache (default TTL 30 min)
  -v, --verbose      log requests / cache hits to stderr
  --no-color
```

| Command | What it does |
| --- | --- |
| `search <query>` | Compare prices everywhere. `--stores amazon,newegg`, `--condition any`, `--no-deals`, `--no-tracked`, `--deep` (fetch product pages for missing MSRPs), `--show-filtered`, `--no-save`, `--json` |
| `watch <query> --target <price>` | Add/update a watchlist item. `--url <product page>` (repeatable), `--ntfy <topic>`, `--condition any`, `--check` (search right away) |
| `track add "<query>" <url…>` | Pin exact product pages to a product; each is fetched right away to show its price (`--no-check` to skip) |
| `track list [query]` / `track remove <id \| url>` | Show pinned pages with their last price/status, or unpin one |
| `watchlist` | Show the watchlist (`--json`) |
| `unwatch <id \| query>` | Remove an item |
| `check-watchlist` | Search every item; notify on target hits and new promo codes. `--ntfy <topic>` (or `$NTFY_TOPIC`), `--file watchlist.json`, `--dry-run`, `--json` |
| `history <query>` | Sparkline + table of the daily best price (`--days 90`, `--json`) |
| `stores` | List adapters/deal sources; `--check-robots` shows which ones robots.txt currently allows |
| `ui` | Start the dashboard (`--port 3456`, `--host 127.0.0.1`, `--no-open`) |

```bash
deal-scout search "Keychron Q1 Pro" --stores amazon,newegg --show-filtered
deal-scout search "Sony WH-1000XM5" --condition any --json | jq '.best'
deal-scout watch "Sony WH-1000XM5" --target 279 --ntfy my-secret-deals-topic
deal-scout check-watchlist --dry-run
deal-scout history "Sony WH-1000XM5" --days 30
```

### Tracked product pages

Search pages are often off-limits (robots.txt) or behind bot protection, but product pages usually aren't. Pin the
pages you care about once, and every `search` / `check-watchlist` for that product checks them too:

```bash
deal-scout track add "Sony WH-1000XM5" \
  https://www.walmart.com/ip/Sony-WH-1000XM5-The-Best-Wireless-Noise-Canceling-Headphones-Black/386006068
deal-scout watch "Sony WH-1000XM5" --target 279 --url https://www.example-shop.com/products/wh-1000xm5
deal-scout track list
```

- Pinned pages are trusted: they skip the accessory/model filters (you chose them) and replace the same product if
  it also shows up in search results. They're marked `⌖` in the CLI and "Tracked page" in the dashboard.
- Prices are read from JSON-LD, embedded Next.js data, or Open Graph `product:price` tags — so pages from shops
  without an adapter work too.
- robots.txt and bot-wall detection still apply, and only public `http(s)` addresses are accepted (no `localhost`,
  private IPs or embedded credentials).
- In `watchlist.json`, add `"urls": [...]` to an item (the GitHub Actions workflow picks them up).

What to expect (checked December 2026): Walmart product pages work; B&H's sit behind a Cloudflare challenge (reported
as blocked); Target's server-rendered HTML contains no price at all (it's loaded by JavaScript), so Target pages
report "no price in the page HTML".

### Push notifications (ntfy)

1. Install the [ntfy app](https://ntfy.sh) and subscribe to a hard-to-guess topic, e.g. `deals-3f9a1c`.
2. `deal-scout watch "Sony WH-1000XM5" --target 279 --ntfy deals-3f9a1c`
3. Schedule `deal-scout check-watchlist` (cron, Task Scheduler, or GitHub Actions below).

You'll get one alert when the price first reaches the target, another only if it drops further (or after 7 days),
plus an alert whenever a promo code shows up that hasn't been seen for that item before. Self-hosted ntfy:
set `NTFY_SERVER` (and `NTFY_TOKEN` for protected topics).

## Web dashboard

```bash
deal-scout ui            # → http://localhost:3456
deal-scout --demo ui     # try it offline with fixture data + seeded history
```

- **Search** — store chips update live over Server-Sent Events while each store responds; offers render as cards
  with stock/condition pills, promo badges, % off, and click-to-copy codes; plus a verdict banner, promo-code list,
  community deals and a "filtered out" drawer explaining every rejection.
- **Watchlist** — add items with target price, ntfy topic and optional product page URLs; expand **Pages** on any
  item to add/remove tracked pages and see each one's last price or status; "Check all now" (dry-run by default).
- **History** — daily-best price chart (SVG, hover tooltips, target line), 90-day low/median, promo codes seen.
- **Shareable links** — searches update the URL, so `http://localhost:3456/?q=Sony+WH-1000XM5` reruns that search
  (add `&condition=any` to include open-box/refurbished).

The server binds to `127.0.0.1`, rejects unexpected `Host` headers (DNS-rebinding), refuses API calls that other
sites trigger (`Sec-Fetch-Site`), requires same-origin JSON for writes (CSRF), serves a strict
Content-Security-Policy, and inserts all scraped text with `textContent`. There is no authentication, so don't
bind it to a public interface (`--host 0.0.0.0` prints a warning).

## Automated daily checks on GitHub Actions

`.github/workflows/price-watch.yml` runs `check-watchlist` every day for free:

1. Fork the repo and edit [`watchlist.json`](watchlist.json).
2. In **Settings → Secrets and variables → Actions**, add `NTFY_TOPIC` (and optionally `BESTBUY_API_KEY`,
   `EBAY_CLIENT_ID`, `EBAY_CLIENT_SECRET`, `REDDIT_CLIENT_ID`, `REDDIT_CLIENT_SECRET`).
3. Enable workflows on the **Actions** tab (scheduled workflows are off by default on forks) and use
   **Run workflow** once to test (there's a dry-run toggle).

Price history persists between runs via `actions/cache`, and each run writes a summary to the job page.
Keep your ntfy topic in the `NTFY_TOPIC` secret rather than in `watchlist.json`: anyone who knows a topic can
read it, and on a public repo the files, Actions logs and caches are visible to others (the CLI never prints the
topic, and API tokens are never written to the database).
Note that GitHub's datacenter IPs are blocked by more retailers than a home connection — the Best Buy and eBay API
keys matter most here.

## Configuration

| Variable | Purpose |
| --- | --- |
| `DEAL_SCOUT_DB` | Database path (default `~/.deal-scout/deal-scout.db`) |
| `BESTBUY_API_KEY` | Use Best Buy's official Products API ([free key](https://developer.bestbuy.com)) |
| `EBAY_CLIENT_ID` / `EBAY_CLIENT_SECRET` | Enable eBay via the official Browse API ([free keyset](https://developer.ebay.com)); Buy-It-Now only, sellers under 97% positive feedback skipped, shipping included in the price |
| `REDDIT_CLIENT_ID` / `REDDIT_CLIENT_SECRET` | Use Reddit's official OAuth API (create a "script" app) |
| `DEAL_SCOUT_SUBREDDITS` | Subreddits to search, `+`-separated (default `buildapcsales+deals`) |
| `NTFY_TOPIC` / `NTFY_SERVER` / `NTFY_TOKEN` | Default ntfy topic, server (default `https://ntfy.sh`) and token |
| `DEAL_SCOUT_USER_AGENT` | Send one fixed, self-identifying User-Agent instead of rotating browser UAs |
| `DEAL_SCOUT_MIN_INTERVAL_MS` | Minimum gap between requests to the same host (default 2500 ms + jitter) |

## Architecture

```mermaid
flowchart LR
  CLI[CLI<br/>commander] --> Scout
  UI[Web dashboard<br/>node:http + SSE] --> Scout
  GHA[GitHub Actions cron] --> CLI
  Scout[DealScout<br/>core/scout.ts] --> Adapters
  Scout --> Deals[Deal sources<br/>Slickdeals · Reddit]
  Scout --> Matcher[Matcher & scorer<br/>tokens · accessories · outliers · verdict]
  Scout --> DB[(SQLite<br/>searches · snapshots<br/>watchlist · codes · cache)]
  Adapters[Store adapters<br/>JSON-LD → embedded JSON → selectors] --> HTTP
  Deals --> HTTP
  HTTP[HttpClient<br/>robots.txt · throttle · retry/backoff<br/>cache · bot-wall detection] --> Web((Retailers & APIs))
  Watch[check-watchlist] --> Scout
  Watch --> Ntfy((ntfy.sh))
```

```
src/
├── adapters/      StoreAdapter interface, defineHtmlAdapter(), JSON-LD parser, 9 stores
├── deals/         Slickdeals + Reddit sources, promo-code / rebate / all-time-low extraction
├── matcher/       tokenizer, accessory detector, outlier filter, ranking, deal scoring
├── http/          HttpClient, robots.txt, throttle, cache, fixture fetch (tests/demo)
├── db/            node:sqlite / better-sqlite3 driver facade, schema + queries
├── core/          DealScout orchestration, tracked product pages, watchlist checks, ntfy, demo seeding
├── cli/           table renderer and terminal output
├── web/           dashboard server (JSON API + SSE + static files)
└── cli.ts         entry point
web/               dashboard frontend (vanilla JS/CSS, no build step)
fixtures/          saved HTML/JSON snapshots + manifest (tests and --demo)
test/              vitest suites
```

**Search pipeline.** Adapters run concurrently (bounded to 4; requests to the same host are still spaced out) while
deal sources run in parallel. Results go through:

1. **Title match** — model numbers are matched on token boundaries with separators ignored; variant words
   (`pro`, `max`, `mini`, `ultra`, …) must match exactly; brand/type words are soft-matched.
2. **Accessory filter** — "… for/compatible with *the model*", or accessory nouns *before* or *right after* the
   model ("WH-1000XM5 Replacement Ear Pads"). Text after "with/includes" ("Headphones with Carrying Case") and
   nouns deep in long titles ("…Aluminum Body, Gasket Mount") are treated as features.
3. **Condition filter** — new (and unknown) by default; `--condition any` adds open-box/refurb/used.
4. **Outliers** — below 40% of MSRP (or the peer median) or above 175% of MSRP is dropped.
5. **Ranking** — by effective price (after clip coupons/codes), in-stock first.
6. **Verdict** — score = 50 ± MSRP discount (above-MSRP penalised 2×) ± distance from the 90-day median, +15 at a
   90-day low. ≥ 70 Great Deal, < 40 Inflated. History counts once there are ≥ 3 days of data.

## Adding a store adapter in ~20 lines

Most stores can be described declaratively. JSON-LD is tried automatically; selectors are the fallback:

```ts
// src/adapters/acme.ts
import { encodeQuery } from './extract.js';
import { defineHtmlAdapter } from './define.js';

export const acme = defineHtmlAdapter({
  id: 'acme',
  name: 'Acme Electronics',
  homepage: 'https://www.acme.example',
  searchUrl: (q) => `https://www.acme.example/search?q=${encodeQuery(q)}`,
  selectors: {
    item: '.product-card',             // one element per result
    title: '.product-card__title',
    link: 'a.product-card__link',      // optional, defaults to the title's <a>
    price: '[itemprop="price"]',       // text, or content / data-price attribute
    originalPrice: '.price--was',      // strike-through / list price
    badge: '.promo-badge',             // promo blurbs; codes & coupon savings are parsed out
    stock: '.availability',            // "In stock", "Sold out", …
  },
});
```

Then register it in `src/adapters/index.ts` (`ALL_ADAPTERS`), save a trimmed search page to
`fixtures/stores/acme/`, add a route to `fixtures/manifest.json`, and write a test like those in
`test/adapters.test.ts`. Need embedded JSON instead? Pass `extractEmbedded: ($, html) => RawListing[]`
(see `walmart.ts`). Official API? Implement `StoreAdapter.search` directly (see `bestbuy.ts`).

## Responsible use & reality check

- **robots.txt is enforced by default** for every page and feed request. As of December 2026, Target, Walmart,
  B&H Photo and REI disallow their search pages, as do Slickdeals' RSS search and Reddit's public JSON. Those
  sources are skipped and reported with ⊘. `--ignore-robots` exists for cases where you have permission; using it
  is your responsibility.
- **Official APIs are preferred.** Best Buy (Products API), eBay (Browse API) and Reddit (OAuth) are used whenever
  credentials are set; their terms of service govern that access. API tokens are kept in memory only.
- **Product pages instead of search.** Where a store disallows search but allows product pages, pin the pages with
  `deal-scout track add` rather than reaching for `--ignore-robots`.
- **Rate limits**: at most one request every ~2.5 s per host (plus jitter), a handful of retries with exponential
  backoff, and a 30-minute response cache. A search makes roughly one request per store.
- **Bot protection is respected, never bypassed.** Many retailers (Cloudflare, Akamai, PerimeterX, Amazon's
  captcha) block automated clients — especially from cloud/CI IPs. deal-scout detects these pages, stops, and
  shows "blocked". It does not solve captchas, use headless browsers, or rotate proxies. Expect live results to
  vary by store, network and day; the per-store status line tells you exactly what happened.
- **Markup changes.** Retailers redesign often (Best Buy's search page is now client-rendered, for example).
  Adapters fail soft — one broken store never breaks a search — and fixtures make it quick to update selectors.
- **Defensive parsing.** Scraped text is stripped of control characters before it reaches your terminal,
  responses are capped at 10 MB, and `--deep` only follows product links on the store's own domain.
- Prices, stock and codes can be stale or wrong. Always confirm on the retailer's site before buying. This project
  is for personal, non-commercial price comparison; it is not affiliated with any retailer.

## Development

```bash
npm install
npm test              # vitest, fully offline (fixtures)
npm run typecheck
npm run dev -- search "Sony WH-1000XM5" --demo   # run from source with tsx
npm run build
```

Tests cover every adapter against fixtures, JSON-LD edge cases, robots.txt semantics, retry/backoff/caching/
bot-wall handling, code/rebate extraction, the matcher and scorer, the SQLite layer, the full search pipeline,
watchlist notifications, the web server's API and security checks, and the CLI end to end.

## License

[MIT](LICENSE)
