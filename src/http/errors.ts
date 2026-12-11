/** Typed errors so callers can report *why* a store was not checked. */

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly url: string,
    message = `HTTP ${status} for ${url}`,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

/** The site answered with a bot challenge / captcha. We never try to solve these. */
export class BlockedError extends Error {
  constructor(
    readonly url: string,
    readonly reason: string,
  ) {
    super(`Blocked by ${reason}`);
    this.name = 'BlockedError';
  }
}

/** robots.txt disallows the path for our user-agent token. */
export class RobotsDisallowedError extends Error {
  constructor(
    readonly url: string,
    readonly detail = 'disallowed by robots.txt',
  ) {
    super(detail);
    this.name = 'RobotsDisallowedError';
  }
}

/** An adapter found no products but knows why (e.g. a client-rendered page). */
export class NoResultsHint extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NoResultsHint';
  }
}

/** Map any thrown error to a SourceStatus + short human message. */
export function describeError(err: unknown): { status: 'blocked' | 'robots' | 'error'; message: string } {
  if (err instanceof RobotsDisallowedError) return { status: 'robots', message: err.detail };
  if (err instanceof BlockedError) return { status: 'blocked', message: err.reason };
  if (err instanceof HttpError) {
    return { status: 'error', message: err.status ? `HTTP ${err.status}` : err.message.replace(/ for https?:\/\/\S+/, '') };
  }
  if (err instanceof Error) return { status: 'error', message: err.message };
  return { status: 'error', message: String(err) };
}
