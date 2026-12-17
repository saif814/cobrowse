export interface BucketConfig {
  capacity: number;
  refillPerSec: number;
}
interface Bucket {
  tokens: number;
  last: number;
}

/** Token buckets keyed by (owner, bucket name). Owner is a socket id or an IP. */
export class RateLimiter {
  private owners = new Map<string, Map<string, Bucket>>();
  constructor(private now: () => number = Date.now) {}

  /** Returns true if the action is allowed. */
  take(owner: string, name: string, cfg: BucketConfig, cost = 1): boolean {
    const t = this.now();
    let buckets = this.owners.get(owner);
    if (!buckets) this.owners.set(owner, (buckets = new Map()));
    let b = buckets.get(name);
    if (!b) buckets.set(name, (b = { tokens: cfg.capacity, last: t }));
    b.tokens = Math.min(cfg.capacity, b.tokens + ((t - b.last) / 1000) * cfg.refillPerSec);
    b.last = t;
    if (b.tokens < cost) return false;
    b.tokens -= cost;
    return true;
  }

  forget(owner: string): void {
    this.owners.delete(owner);
  }

  /** Drops owners untouched for maxIdleMs (keeps IP-keyed state bounded). */
  prune(maxIdleMs: number): void {
    const cutoff = this.now() - maxIdleMs;
    for (const [owner, buckets] of this.owners) {
      let newest = 0;
      for (const b of buckets.values()) newest = Math.max(newest, b.last);
      if (newest < cutoff) this.owners.delete(owner);
    }
  }

  get size(): number {
    return this.owners.size;
  }
}
