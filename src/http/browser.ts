import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

/**
 * Tier 2: real Chromium via patchright. Only reached when tier 1 gets a challenge page
 * back, so the 2-4s cost is paid rarely. patchright is already a devDependency; the browser
 * itself needs a one-time `npx patchright install chromium` (without it this tier fails and
 * the page is reported as blocked). Headless by default; DEAL_SCOUT_BROWSER_HEADED=1 (which
 * the --browser-headed CLI flag sets) shows the window so a challenge can be cleared by hand.
 * The persistent profile is what keeps cf_clearance alive across runs.
 */

export interface BrowserCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  secure: boolean;
  expires: number;
}

export interface BrowserResult {
  status: number;
  body: string;
  cookies: BrowserCookie[];
}

function profileDir(): string {
  return process.env.DEAL_SCOUT_BROWSER_PROFILE ?? join(homedir(), '.deal-scout', 'browser-profile');
}

async function loadChromium(): Promise<any> {
  try {
    const mod: any = await import('patchright');
    return mod.chromium;
  } catch {
    throw new Error('browser tier unavailable - npm i -D patchright && npx patchright install chromium');
  }
}

let contextPromise: Promise<any> | null = null;

function context(): Promise<any> {
  if (!contextPromise) {
    contextPromise = (async () => {
      const chromium = await loadChromium();
      const dir = profileDir();
      mkdirSync(dir, { recursive: true });
      return chromium.launchPersistentContext(dir, {
        headless: !process.env.DEAL_SCOUT_BROWSER_HEADED,
        viewport: { width: 1366, height: 900 },
        locale: 'en-US',
        timezoneId: 'America/New_York',
        args: ['--disable-blink-features=AutomationControlled'],
      });
    })().catch((err) => {
      contextPromise = null;
      throw err;
    });
  }
  return contextPromise;
}

// One shared context, so browser runs are queued.
let queue: Promise<unknown> = Promise.resolve();

function serialize<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.catch(() => undefined);
  return run;
}

export function browserFetch(url: string, opts: { timeoutMs: number }): Promise<BrowserResult> {
  return serialize(async () => {
    const ctx = await context();
    const page = await ctx.newPage();
    try {
      const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: opts.timeoutMs });
      // A wait timeout is not fatal - the caller re-checks the body.
      await page
        .waitForFunction(
          () => {
            const title = document.title || '';
            const text = document.body?.innerText ?? '';
            return !/Just a moment|Attention Required|Verifying|Please wait|Checking your browser/i.test(title) && text.length > 400;
          },
          { timeout: Math.min(opts.timeoutMs, 25_000) },
        )
        .catch(() => undefined);
      const body = await page.content();
      const cookies = (await ctx.cookies()) as BrowserCookie[];
      return { status: response?.status() ?? 200, body, cookies };
    } finally {
      await page.close().catch(() => undefined);
    }
  });
}