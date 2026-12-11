/** Response cache abstraction (memory for tests/demo, SQLite for real use). */

export interface CachedResponse {
  url: string;
  status: number;
  body: string;
  fetchedAt: number;
}

export interface ResponseCache {
  get(key: string): CachedResponse | undefined;
  set(key: string, value: CachedResponse, ttlMs: number): void;
}

export class MemoryCache implements ResponseCache {
  private readonly map = new Map<string, { value: CachedResponse; expiresAt: number }>();
  constructor(private readonly now: () => number = Date.now) {}

  get(key: string): CachedResponse | undefined {
    const hit = this.map.get(key);
    if (!hit) return undefined;
    if (hit.expiresAt <= this.now()) {
      this.map.delete(key);
      return undefined;
    }
    return hit.value;
  }

  set(key: string, value: CachedResponse, ttlMs: number): void {
    this.map.set(key, { value, expiresAt: this.now() + ttlMs });
  }

  get size(): number {
    return this.map.size;
  }
}
