/** Minimal levelled logger that writes to stderr so stdout stays clean for `--json`. */
export interface Logger {
  debug(msg: string): void;
  info(msg: string): void;
  warn(msg: string): void;
}

export const silentLogger: Logger = { debug() {}, info() {}, warn() {} };

export function createLogger(verbose: boolean): Logger {
  return {
    debug: (m) => {
      if (verbose) process.stderr.write(`[deal-scout] ${m}\n`);
    },
    info: (m) => {
      if (verbose) process.stderr.write(`[deal-scout] ${m}\n`);
    },
    warn: (m) => process.stderr.write(`[deal-scout] warning: ${m}\n`),
  };
}
