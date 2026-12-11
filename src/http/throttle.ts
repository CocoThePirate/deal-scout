/**
 * Per-host request spacing. Reservations are made synchronously, so concurrent callers
 * for the same host queue up correctly instead of all firing at once.
 */
export interface ThrottleOptions {
  /** Minimum gap between two requests to the same host. */
  minIntervalMs: number;
  /** Random extra delay (0..jitterMs) added to each gap. */
  jitterMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

export const realSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

export class HostThrottle {
  private readonly nextSlot = new Map<string, number>();
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;

  constructor(private readonly opts: ThrottleOptions) {
    this.now = opts.now ?? Date.now;
    this.sleep = opts.sleep ?? realSleep;
    this.random = opts.random ?? Math.random;
  }

  /** Resolves when it is this caller's turn to hit `host`. Returns the wait in ms. */
  async acquire(host: string): Promise<number> {
    const now = this.now();
    const slot = Math.max(now, this.nextSlot.get(host) ?? 0);
    const jitter = this.opts.jitterMs ? Math.floor(this.random() * this.opts.jitterMs) : 0;
    this.nextSlot.set(host, slot + this.opts.minIntervalMs + jitter);
    const wait = slot - now;
    if (wait > 0) await this.sleep(wait);
    return Math.max(0, wait);
  }
}
