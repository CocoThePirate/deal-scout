import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { renderHistory, renderSearch, renderWatchlist } from '../src/cli/render.js';
import { renderTable, sparkline, stripAnsi, visibleWidth } from '../src/cli/table.js';
import { FIXED_NOW, makeScout, ROOT } from './helpers.js';

const run = promisify(execFile);
let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'deal-scout-cli-'));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function cli(args: string[]) {
  return run(process.execPath, ['--import', 'tsx', join(ROOT, 'src/cli.ts'), '--demo', '--db', join(dir, 'cli.db'), ...args], {
    cwd: ROOT,
    env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0', DEAL_SCOUT_DEMO_NOW: FIXED_NOW.toISOString() },
    timeout: 60_000,
  });
}

describe('table helpers', () => {
  it('measures visible width ignoring ANSI codes', () => {
    expect(visibleWidth('\u001b[32mhello\u001b[39m')).toBe(5);
    expect(stripAnsi('\u001b[1mx\u001b[22m')).toBe('x');
  });
  it('renders aligned boxes', () => {
    const t = renderTable([{ header: 'A' }, { header: 'Price', align: 'right' }], [['x', '$1.00'], ['longer', '$100.00']]);
    const lines = t.split('\n');
    expect(new Set(lines.map((l) => visibleWidth(l))).size).toBe(1);
    expect(lines[3]).toBe('│ x      │   $1.00 │');
  });
  it('draws sparklines', () => {
    expect(sparkline([1, 2, 3, 4, 5, 6, 7, 8])).toBe('▁▂▃▄▅▆▇█');
    expect(sparkline([])).toBe('');
  });
});

describe('render', () => {
  it('renders a search result table with verdict, codes and store status', async () => {
    const { scout } = makeScout();
    const result = await scout.search('Sony WH-1000XM5');
    const text = stripAnsi(renderSearch(result, { width: 160 }));
    expect(text).toContain('GREAT DEAL');
    expect(text).toContain('$284.99 at Newegg');
    expect(text).toContain('SONYXM5DEAL');
    expect(text).toMatch(/Stores: ✓ Best Buy \(5\)/);
    expect(text).toMatch(/filtered out as accessories/);
    expect(stripAnsi(renderSearch(result, { showRejected: true }))).toContain('Replacement Ear Pads for Sony WH-1000XM5');
  });

  it('renders the watchlist and history', () => {
    const { db } = makeScout();
    expect(stripAnsi(renderWatchlist([]))).toMatch(/empty/);
    const w = db.upsertWatch({ query: 'Sony WH-1000XM5', targetPrice: 300 });
    expect(stripAnsi(renderWatchlist([w]))).toContain('$300.00');
    const h = stripAnsi(renderHistory('Sony WH-1000XM5', [{ day: '2026-12-01', price: 320, store: 'amazon', url: '' }, { day: '2026-12-02', price: 300, store: 'newegg', url: '' }], 300));
    expect(h).toContain('Low $300.00');
    expect(h).toContain('Target $300.00');
  });
});

describe('deal-scout CLI (end-to-end, --demo)', () => {
  it('prints help and version', async () => {
    const { stdout } = await cli(['--help']);
    for (const cmd of ['search', 'watch', 'check-watchlist', 'history', 'stores', 'ui']) expect(stdout).toContain(cmd);
    const v = await cli(['--version']);
    expect(v.stdout.trim()).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('search --json returns the ranked result', async () => {
    const { stdout } = await cli(['search', 'Sony', 'WH-1000XM5', '--json']);
    const r = JSON.parse(stdout);
    expect(r.best).toMatchObject({ store: 'newegg', effectivePrice: 284.99 });
    expect(r.assessment.history.samples).toBeGreaterThan(10); // demo history was seeded
  });

  it('search renders a table', async () => {
    const { stdout } = await cli(['search', 'Sony WH-1000XM5', '--stores', 'newegg,amazon', '--no-deals']);
    expect(stdout).toContain('Newegg');
    expect(stdout).toContain('Effective');
  });

  it('watch → watchlist → check-watchlist --dry-run → history → unwatch', async () => {
    const add = await cli(['watch', 'Keychron Q1 Pro', '--target', '175', '--ntfy', 'demo-topic']);
    expect(add.stdout).toContain('Watching Keychron Q1 Pro');
    const list = await cli(['watchlist', '--json']);
    expect(JSON.parse(list.stdout).map((w: { query: string }) => w.query)).toContain('Keychron Q1 Pro');
    const check = await cli(['check-watchlist', '--dry-run']);
    expect(check.stdout).toMatch(/Keychron Q1 Pro: \$169\.99 at Newegg/);
    expect(check.stdout).toContain('dry run: not sent');
    const hist = await cli(['history', 'Sony WH-1000XM5', '--json']);
    expect(JSON.parse(hist.stdout).daily.length).toBeGreaterThan(10);
    const rm = await cli(['unwatch', 'Keychron Q1 Pro']);
    expect(rm.stdout).toContain('Removed');
  });

  it('track add / list / remove (checks the page right away)', async () => {
    const url = 'https://www.walmart.com/ip/Sony-WH-1000XM5-Wireless-Noise-Canceling-Headphones-Black/1755861939';
    const add = await cli(['track', 'add', 'Sony WH-1000XM5', url]);
    expect(add.stdout).toContain('Tracking');
    expect(add.stdout).toMatch(/Walmart: \$309\.00/);
    const list = await cli(['track', 'list', '--json']);
    const rows = JSON.parse(list.stdout) as Array<{ id: number; url: string; lastPrice: number }>;
    const row = rows.find((r) => r.url === url)!;
    expect(row.lastPrice).toBe(309);
    const search = await cli(['search', 'Sony WH-1000XM5', '--stores', 'walmart', '--no-deals']);
    expect(search.stdout).toContain('Pages:');
    expect(search.stdout).toContain('Walmart page');
    await expect(cli(['track', 'add', 'x', 'http://127.0.0.1/admin'])).rejects.toMatchObject({ stderr: expect.stringContaining('local/private') });
    expect((await cli(['track', 'remove', String(row.id)])).stdout).toContain('Removed 1');
  });

  it('exits non-zero with a helpful message on bad input', async () => {
    await expect(cli(['watch', 'x', '--target', 'abc'])).rejects.toMatchObject({ code: 1 });
    await expect(cli(['search', 'x', '--stores', 'nope'])).rejects.toMatchObject({ stderr: expect.stringContaining('Unknown store') });
  });
});
