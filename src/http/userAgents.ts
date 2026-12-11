/**
 * A small pool of current, mainstream desktop browser user-agents. Rotation spreads
 * requests the way normal traffic looks; it is *not* a tool for evading blocks — the
 * client stops (and reports "blocked") the moment a site serves a challenge page.
 *
 * Set `DEAL_SCOUT_USER_AGENT` to send one fixed, self-identifying UA instead.
 */
export const BROWSER_USER_AGENTS: readonly string[] = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Safari/605.1.15',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:145.0) Gecko/20100101 Firefox/145.0',
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 Edg/142.0.0.0',
];

export class UserAgentPool {
  private index = 0;
  constructor(
    private readonly agents: readonly string[] = BROWSER_USER_AGENTS,
    private readonly fixed?: string,
  ) {
    if (!fixed && agents.length === 0) throw new Error('UserAgentPool needs at least one agent');
  }

  next(): string {
    if (this.fixed) return this.fixed;
    const ua = this.agents[this.index % this.agents.length];
    this.index += 1;
    return ua;
  }
}
