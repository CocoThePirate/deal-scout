#!/usr/bin/env node
/**
 * deal-scout CLI entry point.
 *   deal-scout search "Sony WH-1000XM5"
 *   deal-scout watch "Keychron Q1 Pro" --target 170 --ntfy my-topic
 *   deal-scout check-watchlist
 *   deal-scout ui
 */
import { spawn } from 'node:child_process';
import { Command, InvalidArgumentError, Option } from 'commander';
import pc from 'picocolors';
import { ALL_ADAPTERS } from './adapters/index.js';
import { renderCheckResult, renderHistory, renderSearch, renderTracked, renderWatchlist } from './cli/render.js';
import { DEFAULT_PORT, defaultDbPath, VERSION } from './config.js';
import { createScout, type RuntimeOptions } from './core/factory.js';
import { validateTopic } from './core/notify.js';
import { checkWatchlist, syncWatchFile } from './core/watchlist.js';
import type { DealScout } from './core/scout.js';
import { ALL_DEAL_SOURCES } from './deals/index.js';
import { HttpClient } from './http/client.js';
import { checkTrackedUrl } from './core/tracking.js';
import { normalizeTrackedUrl } from './util/url.js';
import { startServer } from './web/server.js';

interface GlobalOpts {
  browserHeaded?: boolean;
  db?: string;
  demo?: boolean;
  ignoreRobots?: boolean;
  fresh?: boolean;
  verbose?: boolean;
}

const program = new Command();

function parsePositive(value: string): number {
  const n = Number(value.replace(/^\$/, ''));
  if (!Number.isFinite(n) || n <= 0) throw new InvalidArgumentError('must be a positive number');
  return n;
}

function collectUrl(value: string, previous: string[] = []): string[] {
  try {
    return [...previous, normalizeTrackedUrl(value)];
  } catch (err) {
    throw new InvalidArgumentError((err as Error).message);
  }
}

function parseTopic(value: string): string {
  try {
    return validateTopic(value);
  } catch (err) {
    throw new InvalidArgumentError((err as Error).message);
  }
}

function runtime(cmd: Command): RuntimeOptions {
  const g = cmd.optsWithGlobals<GlobalOpts>();
  if (g.browserHeaded) process.env.DEAL_SCOUT_BROWSER_HEADED = '1';
  return { db: g.db, demo: g.demo, ignoreRobots: g.ignoreRobots, fresh: g.fresh, verbose: g.verbose };
}

async function withScout<T>(cmd: Command, fn: (scout: DealScout) => Promise<T>): Promise<T> {
  const scout = createScout(runtime(cmd));
  try {
    return await fn(scout);
  } finally {
    scout.db.close();
  }
}

function spinner(text: string): { update(t: string): void; stop(): void } {
  if (!process.stderr.isTTY) return { update() {}, stop() {} };
  const frames = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
  let i = 0;
  let label = text;
  const timer = setInterval(() => process.stderr.write(`\r${pc.cyan(frames[i++ % frames.length])} ${label}\u001b[K`), 90);
  return {
    update(t) {
      label = t;
    },
    stop() {
      clearInterval(timer);
      process.stderr.write('\r\u001b[K');
    },
  };
}

program
  .name('deal-scout')
  .description('Compare prices across reputable retailers, surface promo codes & community deals, and track price history.')
  .version(VERSION)
  .option('--db <path>', 'SQLite database path (default: $DEAL_SCOUT_DB or ~/.deal-scout/deal-scout.db)')
  .option('--demo', 'offline demo mode: answer every request from bundled fixture snapshots')
  .option('--ignore-robots', 'do not enforce robots.txt (you are responsible for complying with site terms)')
  .option('--browser-headed', 'show the Chrome window used for bot-walled pages so you can clear challenges')
  .option('--fresh', 'bypass the HTTP response cache')
  .option('-v, --verbose', 'log requests and cache hits to stderr')
  .option('--no-color', 'disable colours');

program
  .command('search')
  .description('search all stores (and deal communities) for a product')
  .argument('<query...>', 'product name, e.g. "Sony WH-1000XM5"')
  .option('-s, --stores <ids>', `comma-separated store ids (${ALL_ADAPTERS.map((a) => a.id).join(', ')})`)
  .addOption(new Option('-c, --condition <condition>', 'new = new only, any = include open-box/refurb/used').choices(['new', 'any']).default('new'))
  .option('--no-deals', 'skip Slickdeals/Reddit deal search')
  .option('--no-tracked', 'skip product pages pinned with "deal-scout track"')
  .option('--deep', 'fetch product pages for listings missing MSRP (slower, more requests)')
  .option('-n, --limit <n>', 'max listings per store', (v) => Math.round(parsePositive(v)), 12)
  .option('--show-filtered', 'list listings rejected as accessories/other models/outliers')
  .option('--no-save', 'do not record this search in price history')
  .option('--json', 'print machine-readable JSON')
  .action(async (queryParts: string[], opts, cmd: Command) => {
    const query = queryParts.join(' ');
    await withScout(cmd, async (scout) => {
      const spin = opts.json ? { update() {}, stop() {} } : spinner(`Searching ${scout.adapters.length} stores for "${query}"…`);
      let done = 0;
      try {
        const result = await scout.search(query, {
          stores: opts.stores ? String(opts.stores).split(',') : undefined,
          condition: opts.condition,
          deals: opts.deals,
          tracked: opts.tracked,
          deep: opts.deep,
          limitPerStore: opts.limit,
          persist: opts.save,
          onProgress: (e) => {
            if (e.type === 'store') spin.update(`Searching stores… ${++done} done (${e.report.name}: ${e.report.status})`);
          },
        });
        spin.stop();
        if (opts.json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        else process.stdout.write(renderSearch(result, { showRejected: opts.showFiltered }));
      } finally {
        spin.stop();
      }
    });
  });

program
  .command('watch')
  .description('add (or update) a watchlist item with a target price')
  .argument('<query...>', 'product name')
  .requiredOption('-t, --target <price>', 'notify when the best price is at or below this', parsePositive)
  .option('--ntfy <topic>', 'ntfy.sh topic to notify for this item', parseTopic)
  .addOption(new Option('-c, --condition <condition>', 'condition filter').choices(['new', 'any']).default('new'))
  .option('-u, --url <url>', 'also check this exact product page (repeatable)', collectUrl, [])
  .option('--check', 'run a check for this item right away')
  .action(async (queryParts: string[], opts, cmd: Command) => {
    await withScout(cmd, async (scout) => {
      const item = scout.db.upsertWatch({
        query: queryParts.join(' '),
        targetPrice: opts.target,
        ntfyTopic: opts.ntfy ?? null,
        condition: opts.condition,
      });
      for (const url of opts.url as string[]) scout.db.addTrackedUrl(item.query, url);
      const pages = scout.db.listTrackedUrls(item.query).length;
      process.stdout.write(
        `${pc.green('✓')} Watching ${pc.bold(item.query)} for ≤ $${item.targetPrice}${item.ntfyTopic ? ' (ntfy alerts on)' : ''}${
          pages ? `, ${pages} tracked page(s)` : ''
        } [id ${item.id}]\n`,
      );
      if (opts.check) {
        const result = await scout.search(item.query, { condition: item.condition });
        process.stdout.write(renderSearch(result));
      } else {
        process.stdout.write(pc.dim(`Run "deal-scout check-watchlist" (or schedule it) to check prices.\n`));
      }
    });
  });

const track = program
  .command('track')
  .description('pin exact product pages to a product (checked on every search / watchlist check)');

track
  .command('add')
  .description('track product page URL(s) for a product, e.g. track add "Sony WH-1000XM5" https://www.walmart.com/ip/…')
  .argument('<query>', 'product name (quote it)')
  .argument('<urls...>', 'product page URL(s)')
  .option('--no-check', 'do not fetch the page(s) right away')
  .action(async (query: string, urls: string[], opts, cmd: Command) => {
    await withScout(cmd, async (scout) => {
      const normalized = urls.map((u) => {
        try {
          return normalizeTrackedUrl(u);
        } catch (err) {
          throw new Error(`${(err as Error).message}`);
        }
      });
      for (const url of normalized) {
        const t = scout.db.addTrackedUrl(query, url);
        process.stdout.write(`${pc.green('✓')} Tracking ${pc.dim(url)} for ${pc.bold(t.query)} [id ${t.id}]\n`);
        if (opts.check) {
          const c = await checkTrackedUrl(scout.http, t, scout.adapters);
          const line =
            c.listing && c.listing.price != null
              ? pc.green(`  ✓ ${c.listing.storeName}: $${c.listing.price.toFixed(2)} — ${c.listing.title.slice(0, 70)}`)
              : c.report.status === 'robots' || c.report.status === 'blocked'
                ? pc.yellow(`  ! ${c.report.name}: ${c.report.message} — kept, will retry on each search`)
                : pc.yellow(`  ! ${c.report.name}: ${c.report.message ?? c.report.status}`);
          process.stdout.write(`${line}\n`);
          scout.db.updateTrackedStatus(t.id, {
            checkedAt: new Date().toISOString(),
            status: c.report.status,
            message: c.report.message ?? null,
            price: c.listing?.price ?? null,
          });
        }
      }
    });
  });

track
  .command('list')
  .description('list tracked product pages')
  .argument('[query...]', 'only for this product')
  .option('--json', 'print machine-readable JSON')
  .action(async (parts: string[], opts, cmd: Command) => {
    await withScout(cmd, async (scout) => {
      const rows = scout.db.listTrackedUrls(parts.length ? parts.join(' ') : undefined);
      if (opts.json) {
        process.stdout.write(`${JSON.stringify(rows, null, 2)}\n`);
        return;
      }
      process.stdout.write(`${renderTracked(rows)}\n`);
    });
  });

track
  .command('remove')
  .alias('rm')
  .description('stop tracking a page (by id or exact URL)')
  .argument('<idOrUrl>')
  .action(async (target: string, _opts, cmd: Command) => {
    await withScout(cmd, async (scout) => {
      const n = scout.db.removeTrackedUrl(target);
      if (n) process.stdout.write(`${pc.green('✓')} Removed ${n} tracked page(s)\n`);
      else {
        process.stderr.write(`${pc.red('✗')} No tracked page matches "${target}"\n`);
        process.exitCode = 1;
      }
    });
  });

program
  .command('unwatch')
  .description('remove a watchlist item by id or name')
  .argument('<idOrQuery...>')
  .action(async (parts: string[], _opts, cmd: Command) => {
    await withScout(cmd, async (scout) => {
      const target = parts.join(' ');
      if (scout.db.removeWatch(target)) process.stdout.write(`${pc.green('✓')} Removed "${target}" from the watchlist\n`);
      else {
        process.stderr.write(`${pc.red('✗')} No watchlist item matches "${target}"\n`);
        process.exitCode = 1;
      }
    });
  });

program
  .command('watchlist')
  .alias('list')
  .description('show the watchlist')
  .option('--json', 'print machine-readable JSON')
  .action(async (opts, cmd: Command) => {
    await withScout(cmd, async (scout) => {
      const items = scout.db.listWatch();
      const pages = scout.db.listTrackedUrls();
      const withPages = items.map((w) => ({ ...w, trackedUrls: pages.filter((p) => p.queryKey === w.queryKey).map((p) => p.url) }));
      process.stdout.write(opts.json ? `${JSON.stringify(withPages, null, 2)}\n` : `${renderWatchlist(items, pages)}\n`);
    });
  });

program
  .command('check-watchlist')
  .description('check every watchlist item; notify via ntfy on target hits or new promo codes')
  .option('--ntfy <topic>', 'default ntfy topic (or $NTFY_TOPIC)', parseTopic)
  .option('-f, --file <path>', 'sync items from a watchlist JSON file first (used by the GitHub Actions workflow)')
  .option('--dry-run', 'do not send notifications or update watchlist state')
  .option('--json', 'print machine-readable JSON')
  .action(async (opts, cmd: Command) => {
    await withScout(cmd, async (scout) => {
      let topic: string | undefined = opts.ntfy ?? (process.env.NTFY_TOPIC ? parseTopic(process.env.NTFY_TOPIC) : undefined);
      if (opts.file) {
        const synced = syncWatchFile(scout.db, opts.file);
        topic = topic ?? synced.ntfyTopic;
        if (!opts.json) {
          process.stdout.write(pc.dim(`Synced ${synced.synced} item(s)${synced.urls ? ` and ${synced.urls} tracked page(s)` : ''} from ${opts.file}\n`));
        }
      }
      const items = scout.db.listWatch();
      if (!items.length) {
        process.stdout.write(opts.json ? '[]\n' : `${renderWatchlist(items)}\n`);
        return;
      }
      const results = await checkWatchlist(scout, {
        ntfyTopic: topic,
        dryRun: opts.dryRun,
        onItem: (r) => {
          if (!opts.json) process.stdout.write(`${renderCheckResult(r)}\n`);
        },
      });
      if (opts.json) {
        process.stdout.write(
          `${JSON.stringify(
            results.map(({ result, ...r }) => ({ ...r, verdict: result?.assessment.verdict, stores: result?.stores })),
            null,
            2,
          )}\n`,
        );
      } else {
        const hits = results.filter((r) => r.hit).length;
        process.stdout.write(pc.dim(`\nChecked ${results.length} item(s): ${hits} at/below target.\n`));
      }
    });
  });

program
  .command('history')
  .description('show stored price history for a product')
  .argument('<query...>')
  .option('-d, --days <n>', 'window in days', (v) => Math.round(parsePositive(v)), 90)
  .option('--json', 'print machine-readable JSON')
  .action(async (parts: string[], opts, cmd: Command) => {
    await withScout(cmd, async (scout) => {
      const query = parts.join(' ');
      const daily = scout.db.dailyBest(query, opts.days);
      const watch = scout.db.getWatch(query);
      if (opts.json) {
        process.stdout.write(`${JSON.stringify({ query, daily, stats: scout.db.historyStats(query, opts.days), target: watch?.targetPrice ?? null }, null, 2)}\n`);
      } else {
        process.stdout.write(`${renderHistory(query, daily, watch?.targetPrice)}\n`);
      }
    });
  });

program
  .command('stores')
  .description('list store adapters and deal sources')
  .option('--check-robots', 'fetch each site\'s robots.txt and report whether search is allowed')
  .action(async (opts, cmd: Command) => {
    const env = process.env;
    const http = opts.checkRobots ? new HttpClient({ minIntervalMs: 500, jitterMs: 0 }) : null;
    const lines: string[] = [pc.bold('Stores')];
    for (const a of ALL_ADAPTERS) {
      let robots = '';
      if (http) {
        const url = a.searchUrl('example product', env);
        if (a.kind !== 'scrape' && url.includes('api.')) robots = pc.green('official API');
        else {
          const d = await http.robotsCheck(url).catch((e: Error) => ({ allowed: false, reason: e.message }));
          robots = d.allowed ? pc.green('robots: allowed') : pc.blue(`robots: ${d.reason}`);
        }
      }
      lines.push(`  ${pc.cyan(a.id.padEnd(12))} ${a.name.padEnd(12)} ${pc.dim(a.kind.padEnd(7))} ${robots}`);
      if (a.notes) lines.push(`  ${' '.repeat(13)}${pc.dim(a.notes)}`);
    }
    lines.push('', pc.bold('Deal sources'));
    for (const s of ALL_DEAL_SOURCES) {
      lines.push(`  ${pc.cyan(s.id.padEnd(12))} ${s.name}`);
      if (s.notes) lines.push(`  ${' '.repeat(13)}${pc.dim(s.notes)}`);
    }
    lines.push('', pc.dim(`Database: ${cmd.optsWithGlobals<GlobalOpts>().db ?? defaultDbPath()}`));
    process.stdout.write(`${lines.join('\n')}\n`);
  });

function openBrowser(url: string): void {
  // Only ever hand our own plain http://host:port URL to the OS (it passes through cmd.exe on Windows).
  if (!/^http:\/\/[A-Za-z0-9.\-[\]:]+\/?$/.test(url)) return;
  const [cmd, args] =
    process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try {
    // windowsVerbatimArguments: otherwise Node escapes the empty "" window title to \"\", which `start`
    // then tries to launch as a program ("Application not found").
    spawn(cmd, args as string[], { stdio: 'ignore', detached: true, windowsVerbatimArguments: true }).on('error', () => {}).unref();
  } catch {
    /* best effort */
  }
}

program
  .command('ui')
  .description('start the local web dashboard')
  .option('-p, --port <port>', 'port', (v) => Math.round(parsePositive(v)), Number(process.env.PORT) || DEFAULT_PORT)
  .option('--host <host>', 'interface to bind (keep it local!)', '127.0.0.1')
  .option('--no-open', 'do not open a browser')
  .action(async (opts, cmd: Command) => {
    const loopback = ['127.0.0.1', 'localhost', '::1'].includes(String(opts.host));
    if (!loopback) {
      process.stderr.write(
        pc.yellow(
          `warning: binding to ${opts.host} exposes the dashboard API (search, watchlist, notifications) to your network without authentication.\n`,
        ),
      );
    }
    const rt = runtime(cmd);
    const scout = createScout(rt);
    const { url, close } = await startServer({ scout, port: opts.port, host: opts.host, demo: rt.demo });
    const mode = rt.demo ? pc.yellow(' (demo mode: offline fixture data)') : scout.http.respectRobots ? '' : pc.yellow(' (robots.txt NOT enforced)');
    process.stdout.write(`${pc.green('●')} deal-scout dashboard running at ${pc.bold(pc.underline(url))}${mode}\n`);
    process.stdout.write(pc.dim('Press Ctrl+C to stop.\n'));
    if (opts.open) openBrowser(url);
    const shutdown = () => {
      void close().finally(() => {
        scout.db.close();
        // Let the event loop drain (abrupt process.exit() with open sockets can trip a libuv
        // assertion on Windows); force-exit only if something keeps it alive.
        setTimeout(() => process.exit(0), 2000).unref();
      });
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  });

program.parseAsync(process.argv).catch((err: unknown) => {
  process.stderr.write(`${pc.red('error:')} ${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
});
