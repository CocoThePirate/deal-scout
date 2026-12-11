/**
 * A small, dependency-free robots.txt implementation following the semantics of
 * RFC 9309 (and Google's documented behaviour):
 *  - groups are selected by user-agent product token, falling back to `*`
 *  - `*` wildcards and `$` end anchors are supported
 *  - the most specific (longest) matching rule wins; ties go to Allow
 *  - 4xx robots.txt  => everything allowed; 5xx / unreachable => everything disallowed
 */

export interface RobotsRule {
  allow: boolean;
  pattern: string;
  regex: RegExp;
}

export interface RobotsGroup {
  agents: string[];
  rules: RobotsRule[];
}

export interface RobotsFile {
  groups: RobotsGroup[];
  /** When set, overrides parsed groups (used for 5xx / unreachable robots.txt). */
  disallowAll?: boolean;
}

function patternToRegex(pattern: string): RegExp {
  let p = pattern;
  const anchored = p.endsWith('$');
  if (anchored) p = p.slice(0, -1);
  const body = p
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${body}${anchored ? '$' : ''}`);
}

export function parseRobots(text: string): RobotsFile {
  const groups: RobotsGroup[] = [];
  let current: RobotsGroup | null = null;
  let lastWasAgent = false;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();

    if (key === 'user-agent') {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!current) continue;
    if (key === 'allow' || key === 'disallow') {
      if (!value) continue; // "Disallow:" (empty) means allow everything — no rule needed.
      current.rules.push({ allow: key === 'allow', pattern: value, regex: patternToRegex(value) });
    }
  }
  return { groups };
}

function rulesFor(file: RobotsFile, token: string): RobotsRule[] {
  const t = token.toLowerCase();
  const specific = file.groups.filter((g) => g.agents.some((a) => a !== '*' && (t === a || t.startsWith(a))));
  const chosen = specific.length > 0 ? specific : file.groups.filter((g) => g.agents.includes('*'));
  return chosen.flatMap((g) => g.rules);
}

/** Is `pathWithQuery` (e.g. `/s?k=foo`) allowed for `token`? */
export function isAllowed(file: RobotsFile, token: string, pathWithQuery: string): boolean {
  if (file.disallowAll) return false;
  if (pathWithQuery === '/robots.txt') return true;
  let best: RobotsRule | null = null;
  for (const rule of rulesFor(file, token)) {
    if (!rule.regex.test(pathWithQuery)) continue;
    if (
      !best ||
      rule.pattern.length > best.pattern.length ||
      (rule.pattern.length === best.pattern.length && rule.allow && !best.allow)
    ) {
      best = rule;
    }
  }
  return best ? best.allow : true;
}

export interface RobotsFetchResult {
  status: number;
  body: string;
}

export interface RobotsDecision {
  allowed: boolean;
  reason?: string;
}

/** Caches robots.txt per origin and answers allow/deny questions for full URLs. */
export class RobotsGuard {
  private readonly cache = new Map<string, { file: Promise<RobotsFile>; expiresAt: number }>();

  constructor(
    private readonly fetchRobots: (url: string) => Promise<RobotsFetchResult>,
    readonly token = 'deal-scout',
    private readonly ttlMs = 24 * 60 * 60 * 1000,
    private readonly now: () => number = Date.now,
  ) {}

  private load(origin: string): Promise<RobotsFile> {
    const hit = this.cache.get(origin);
    if (hit && hit.expiresAt > this.now()) return hit.file;
    const file = this.fetchRobots(`${origin}/robots.txt`).then(
      (res): RobotsFile => {
        if (res.status >= 200 && res.status < 300) return parseRobots(res.body);
        if (res.status >= 400 && res.status < 500 && res.status !== 429) return { groups: [] };
        return { groups: [], disallowAll: true };
      },
      (): RobotsFile => ({ groups: [], disallowAll: true }),
    );
    this.cache.set(origin, { file, expiresAt: this.now() + this.ttlMs });
    return file;
  }

  async check(url: string): Promise<RobotsDecision> {
    const u = new URL(url);
    const file = await this.load(u.origin);
    if (file.disallowAll) {
      return { allowed: false, reason: 'robots.txt unreachable (treated as disallow)' };
    }
    const allowed = isAllowed(file, this.token, `${u.pathname}${u.search}`);
    return allowed ? { allowed } : { allowed, reason: `robots.txt disallows ${u.pathname}` };
  }
}
