import { createRequire } from 'node:module';

/**
 * Thin synchronous SQLite facade over Node's built-in `node:sqlite` (Node 22.13+),
 * falling back to the optional `better-sqlite3` package on older runtimes.
 * Loaded through createRequire so bundlers/test runners never try to transform it.
 */
export type SqlValue = string | number | bigint | null | Uint8Array;
export type SqlParam = SqlValue | boolean | undefined;

export interface SqlStatement {
  run(...params: SqlParam[]): { changes: number; lastInsertRowid: number };
  get<T = Record<string, unknown>>(...params: SqlParam[]): T | undefined;
  all<T = Record<string, unknown>>(...params: SqlParam[]): T[];
}

export interface SqlDatabase {
  readonly driver: 'node:sqlite' | 'better-sqlite3';
  exec(sql: string): void;
  prepare(sql: string): SqlStatement;
  transaction<T>(fn: () => T): T;
  close(): void;
}

interface RawStatement {
  run(...p: unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint };
  get(...p: unknown[]): unknown;
  all(...p: unknown[]): unknown[];
}
interface RawDb {
  exec(sql: string): void;
  prepare(sql: string): RawStatement;
  close(): void;
}

const require = createRequire(import.meta.url);

function normalize(params: SqlParam[]): SqlValue[] {
  return params.map((p) => (p === undefined ? null : typeof p === 'boolean' ? (p ? 1 : 0) : p));
}

function plain<T>(row: unknown): T {
  // node:sqlite returns null-prototype objects; spread into plain objects for ergonomics.
  return (row && typeof row === 'object' ? { ...(row as object) } : row) as T;
}

function wrap(raw: RawDb, driver: SqlDatabase['driver']): SqlDatabase {
  const cache = new Map<string, SqlStatement>();
  let depth = 0;
  const db: SqlDatabase = {
    driver,
    exec: (sql) => raw.exec(sql),
    prepare(sql) {
      let stmt = cache.get(sql);
      if (stmt) return stmt;
      const s = raw.prepare(sql);
      stmt = {
        run: (...p) => {
          const r = s.run(...normalize(p));
          return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) };
        },
        get: <T>(...p: SqlParam[]) => {
          const row = s.get(...normalize(p));
          return row === undefined ? undefined : plain<T>(row);
        },
        all: <T>(...p: SqlParam[]) => s.all(...normalize(p)).map((r) => plain<T>(r)),
      };
      cache.set(sql, stmt);
      return stmt;
    },
    transaction(fn) {
      const sp = `sp_${depth}`;
      raw.exec(depth === 0 ? 'BEGIN' : `SAVEPOINT ${sp}`);
      depth += 1;
      try {
        const out = fn();
        depth -= 1;
        raw.exec(depth === 0 ? 'COMMIT' : `RELEASE ${sp}`);
        return out;
      } catch (err) {
        depth -= 1;
        raw.exec(depth === 0 ? 'ROLLBACK' : `ROLLBACK TO ${sp}`);
        throw err;
      }
    },
    close: () => raw.close(),
  };
  return db;
}

export function openSqlite(path: string): SqlDatabase {
  try {
    const { DatabaseSync } = require('node:sqlite') as { DatabaseSync: new (p: string) => RawDb };
    return wrap(new DatabaseSync(path), 'node:sqlite');
  } catch (builtinErr) {
    try {
      const BetterSqlite = require('better-sqlite3') as new (p: string) => RawDb;
      return wrap(new BetterSqlite(path), 'better-sqlite3');
    } catch {
      const msg = builtinErr instanceof Error ? builtinErr.message : String(builtinErr);
      throw new Error(
        `No SQLite driver available (${msg}). Use Node.js 22.13+ (built-in node:sqlite) ` +
          'or run `npm install better-sqlite3`.',
      );
    }
  }
}
