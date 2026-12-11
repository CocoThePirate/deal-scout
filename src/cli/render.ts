/** Terminal output for search results, watchlist and history. */
import pc from 'picocolors';
import type { DailyBest, TrackedUrl, WatchItem } from '../db/database.js';
import type { WatchCheckResult } from '../core/watchlist.js';
import { VERDICT_LABEL } from '../matcher/score.js';
import type { Condition, RankedListing, SearchResult, SourceReport } from '../types.js';
import { formatPrice } from '../util/price.js';
import { truncate } from '../util/text.js';
import { renderTable, sparkline } from './table.js';

const CONDITION_LABEL: Record<Condition, string> = {
  new: 'New',
  'open-box': 'Open-Box',
  refurbished: 'Refurb',
  used: 'Used',
  unknown: '—',
};

function stockCell(l: RankedListing): string {
  if (l.inStock === true) return pc.green('In stock');
  if (l.inStock === false) return pc.red('Sold out');
  return pc.dim('?');
}

function verdictBadge(result: SearchResult): string {
  const label = ` ${VERDICT_LABEL[result.assessment.verdict].toUpperCase()} `;
  switch (result.assessment.verdict) {
    case 'great':
      return pc.bgGreen(pc.black(pc.bold(label)));
    case 'fair':
      return pc.bgYellow(pc.black(pc.bold(label)));
    case 'inflated':
      return pc.bgRed(pc.white(pc.bold(label)));
    default:
      return pc.bgWhite(pc.black(label));
  }
}

export function statusIcon(r: SourceReport): string {
  switch (r.status) {
    case 'ok':
      return pc.green('✓');
    case 'empty':
      return pc.yellow('○');
    case 'robots':
      return pc.blue('⊘');
    case 'blocked':
      return pc.red('✗');
    case 'skipped':
      return pc.dim('–');
    default:
      return pc.red('!');
  }
}

function reportLine(reports: SourceReport[]): string {
  return reports
    .map((r) => {
      const detail = (r.status === 'ok' || r.status === 'empty') && !r.message ? `${r.count}` : r.message ?? r.status;
      return `${statusIcon(r)} ${r.name} ${pc.dim(`(${detail})`)}`;
    })
    .join(pc.dim('  ·  '));
}

export function renderSearch(result: SearchResult, opts: { maxRows?: number; showRejected?: boolean; width?: number } = {}): string {
  const out: string[] = [];
  const width = opts.width ?? process.stdout.columns ?? 150;
  const titleWidth = Math.max(28, Math.min(60, width - 104));
  out.push('');
  out.push(`${pc.bold('deal-scout')} ${pc.dim('›')} ${pc.cyan(pc.bold(result.query))}`);
  out.push('');

  const rows = result.listings.slice(0, opts.maxRows ?? 15).map((l, i) => {
    const isBest = result.best != null && l.url === result.best.url;
    const mark = (s: string) => (isBest ? pc.green(pc.bold(s)) : l.inStock === false ? pc.dim(s) : s);
    const promo = [
      ...l.promoCodes.map((c) => pc.yellow(pc.bold(c))),
      ...l.promos.filter((p) => !l.promoCodes.some((c) => p.includes(c))).slice(0, 1).map((p) => pc.yellow(truncate(p, 24))),
    ].join(' ');
    return [
      mark(isBest ? '★' : String(i + 1)),
      mark(l.tracked ? `${l.storeName} ${pc.cyan('⌖')}` : l.storeName),
      mark(truncate(l.title, titleWidth)),
      l.couponSavings > 0 ? formatPrice(l.price) : pc.dim(formatPrice(l.price)),
      mark(formatPrice(l.effectivePrice)) + (l.couponSavings > 0 ? pc.yellow('*') : ' '),
      l.originalPrice ? pc.dim(formatPrice(l.originalPrice)) : pc.dim('—'),
      l.discountPct != null ? pc.green(`-${Math.round(l.discountPct)}%`) : pc.dim('—'),
      stockCell(l),
      CONDITION_LABEL[l.condition],
      promo || pc.dim('—'),
    ];
  });

  if (rows.length) {
    out.push(
      renderTable(
        [
          { header: '#' },
          { header: 'Store' },
          { header: 'Product' },
          { header: 'Price', align: 'right' },
          { header: 'Effective', align: 'right' },
          { header: 'List', align: 'right' },
          { header: 'Off', align: 'right' },
          { header: 'Stock' },
          { header: 'Cond.' },
          { header: 'Promo' },
        ],
        rows,
        { border: pc.dim },
      ),
    );
    if (result.listings.some((l) => l.couponSavings > 0)) {
      out.push(pc.dim(`  ${pc.yellow('*')} effective price after a coupon/promo code shown on the store page`));
    }
    if (result.listings.some((l) => l.tracked)) {
      out.push(pc.dim(`  ${pc.cyan('⌖')} from a product page you track (deal-scout track list)`));
    }
  } else {
    out.push(pc.yellow('  No matching listings with a price were found.'));
  }

  out.push('');
  const a = result.assessment;
  const bestLine = result.best
    ? `${pc.bold(formatPrice(result.best.effectivePrice))} at ${pc.bold(result.best.storeName)}`
    : pc.dim('no price');
  out.push(`${verdictBadge(result)} ${bestLine} ${pc.dim(`· score ${a.score}/100 · ${a.confidence} confidence`)}`);
  for (const reason of a.reasons) out.push(`  ${pc.dim('•')} ${reason}`);
  if (result.best) out.push(`  ${pc.dim('→')} ${pc.underline(truncate(result.best.url, 300))}`);

  if (result.promoCodes.length) {
    out.push('');
    out.push(pc.bold('Promo codes'));
    for (const c of result.promoCodes.slice(0, 8)) {
      const fresh = result.newPromoCodes.includes(c.code) ? pc.magenta(' NEW') : '';
      out.push(`  ${pc.yellow(pc.bold(c.code))}${fresh} ${pc.dim(`via ${c.source}`)}${c.context ? pc.dim(` — ${truncate(c.context, 70)}`) : ''}`);
    }
  }

  if (result.deals.length) {
    out.push('');
    out.push(pc.bold('Community deals'));
    for (const d of result.deals.slice(0, 5)) {
      const tags = [
        d.allTimeLow ? pc.green('ATL') : '',
        ...d.codes.map((c) => pc.yellow(c)),
        ...d.rebates.slice(0, 1).map((r) => pc.cyan(truncate(r, 30))),
      ].filter(Boolean);
      const when = d.postedAt.slice(0, 10);
      out.push(`  ${pc.dim(when)} ${pc.dim(d.community ?? d.sourceName)} ${truncate(d.title, 70)} ${tags.join(' ')}`);
      out.push(`    ${pc.dim(truncate(d.url, 300))}`);
    }
  }

  if (opts.showRejected && result.rejected.length) {
    out.push('');
    out.push(pc.bold(`Filtered out (${result.rejected.length})`));
    for (const r of result.rejected.slice(0, 20)) {
      out.push(`  ${pc.dim('✗')} ${r.listing.storeName}: ${truncate(r.listing.title, 60)} ${pc.dim(`${formatPrice(r.listing.price)} — ${r.reason}`)}`);
    }
  } else if (result.rejected.length) {
    out.push('');
    out.push(pc.dim(`${result.rejected.length} listing(s) filtered out as accessories, other models or outliers (--show-filtered to list).`));
  }

  out.push('');
  out.push(`${pc.dim('Stores:')} ${reportLine(result.stores)}`);
  if (result.dealSources.length) out.push(`${pc.dim('Deals: ')} ${reportLine(result.dealSources)}`);
  if (result.tracked?.length) out.push(`${pc.dim('Pages: ')} ${reportLine(result.tracked)}`);
  const robotsSkips = [...result.stores, ...result.dealSources].filter((s) => s.status === 'robots');
  if (robotsSkips.length && !result.tracked?.length) {
    out.push(pc.dim('Tip: robots.txt usually allows product pages — pin them with: deal-scout track add "<product>" <url>'));
  }
  if (result.stores.some((s) => s.status === 'robots') || result.dealSources.some((s) => s.status === 'robots')) {
    out.push(pc.dim('⊘ = skipped because the site\'s robots.txt disallows that page (see README → "Responsible use").'));
  }
  out.push('');
  return out.join('\n');
}

export function renderTracked(rows: TrackedUrl[]): string {
  if (!rows.length) return pc.dim('No tracked pages. Add one with: deal-scout track add "<product>" <product page url>');
  return renderTable(
    [{ header: 'ID', align: 'right' }, { header: 'Product' }, { header: 'URL' }, { header: 'Last price', align: 'right' }, { header: 'Status' }],
    rows.map((r) => [
      String(r.id),
      truncate(r.query, 30),
      truncate(r.url, 60),
      r.lastPrice == null ? pc.dim('—') : formatPrice(r.lastPrice),
      !r.lastStatus ? pc.dim('not checked') : r.lastStatus === 'ok' ? pc.green('ok') : pc.yellow(truncate(`${r.lastStatus}${r.lastMessage ? `: ${r.lastMessage}` : ''}`, 40)),
    ]),
    { border: pc.dim },
  );
}

export function renderWatchlist(items: WatchItem[], tracked: TrackedUrl[] = []): string {
  if (!items.length) return pc.dim('Watchlist is empty. Add one with: deal-scout watch "item" --target 250');
  return renderTable(
    [
      { header: 'ID', align: 'right' },
      { header: 'Item' },
      { header: 'Target', align: 'right' },
      { header: 'Last best', align: 'right' },
      { header: 'Store' },
      { header: 'Checked' },
      { header: 'Pages', align: 'right' },
      { header: 'ntfy' },
    ],
    items.map((w) => {
      const hit = w.lastBestPrice != null && w.lastBestPrice <= w.targetPrice;
      return [
        String(w.id),
        truncate(w.query, 40) + (w.condition === 'any' ? pc.dim(' (any cond.)') : ''),
        formatPrice(w.targetPrice),
        w.lastBestPrice == null ? pc.dim('—') : hit ? pc.green(pc.bold(formatPrice(w.lastBestPrice))) : formatPrice(w.lastBestPrice),
        w.lastBestStore ?? pc.dim('—'),
        w.lastCheckedAt ? w.lastCheckedAt.slice(0, 16).replace('T', ' ') : pc.dim('never'),
        String(tracked.filter((t) => t.queryKey === w.queryKey).length || pc.dim('—')),
        w.ntfyTopic ? 'on' : pc.dim('—'),
      ];
    }),
    { border: pc.dim },
  );
}

export function renderCheckResult(r: WatchCheckResult): string {
  const name = pc.bold(r.item.query);
  if (r.error && !r.best) return `${pc.red('!')} ${name}: ${r.error}`;
  const price = r.best ? `${formatPrice(r.best.effectivePrice)} at ${r.best.storeName}` : pc.dim('no price found');
  const status = r.hit ? pc.green(`≤ target ${formatPrice(r.item.targetPrice)}`) : pc.dim(`target ${formatPrice(r.item.targetPrice)}`);
  const codes = r.newCodes.length ? ` ${pc.magenta(`new code(s): ${r.newCodes.join(', ')}`)}` : '';
  const notify = r.notified
    ? pc.cyan(' → notified via ntfy') // never print the topic: CI logs can be public
    : r.message && !r.topic
      ? pc.yellow(' (would notify — no ntfy topic set)')
      : r.message
        ? pc.yellow(' (dry run: not sent)')
        : '';
  const err = r.error ? pc.red(` (${r.error})`) : '';
  return `${r.hit ? pc.green('●') : pc.dim('○')} ${name}: ${price} ${status}${codes}${notify}${err}`;
}

export function renderHistory(query: string, daily: DailyBest[], target?: number | null): string {
  if (!daily.length) return pc.dim(`No price history for "${query}" yet. Run: deal-scout search "${query}"`);
  const prices = daily.map((d) => d.price);
  const low = Math.min(...prices);
  const high = Math.max(...prices);
  const latest = daily[daily.length - 1];
  const out = [
    '',
    `${pc.bold('Price history')} ${pc.dim('›')} ${pc.cyan(query)} ${pc.dim(`(${daily.length} day(s), best new price per day)`)}`,
    '',
    `  ${pc.green(sparkline(prices))}`,
    `  ${pc.dim(daily[0].day)}${' '.repeat(Math.max(1, daily.length - 20))}${pc.dim(latest.day)}`,
    '',
    `  Low ${pc.green(formatPrice(low))}   High ${pc.red(formatPrice(high))}   Latest ${pc.bold(formatPrice(latest.price))} ${pc.dim(`(${latest.store})`)}${
      target ? `   Target ${pc.yellow(formatPrice(target))}` : ''
    }`,
    '',
  ];
  const recent = daily.slice(-10).reverse();
  out.push(
    renderTable(
      [{ header: 'Day' }, { header: 'Best', align: 'right' }, { header: 'Store' }],
      recent.map((d) => [d.day, d.price === low ? pc.green(formatPrice(d.price)) : formatPrice(d.price), d.store]),
      { border: pc.dim },
    ),
  );
  return out.join('\n');
}
