import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Package root — resolves identically from `src/` (tsx) and `dist/` (compiled). */
export const PACKAGE_ROOT = fileURLToPath(new URL('../', import.meta.url));
export const FIXTURES_DIR = join(PACKAGE_ROOT, 'fixtures');
export const WEB_DIR = join(PACKAGE_ROOT, 'web');

export const VERSION: string = (() => {
  try {
    return (JSON.parse(readFileSync(join(PACKAGE_ROOT, 'package.json'), 'utf8')) as { version: string }).version;
  } catch {
    return '0.0.0';
  }
})();

export const DEFAULT_PORT = 3456;

export function defaultDbPath(env: Record<string, string | undefined> = process.env, demo = false): string {
  if (env.DEAL_SCOUT_DB) return demo ? env.DEAL_SCOUT_DB.replace(/(\.db)?$/, '.demo.db') : env.DEAL_SCOUT_DB;
  return join(homedir(), '.deal-scout', demo ? 'demo.db' : 'deal-scout.db');
}
