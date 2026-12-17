import { describe, expect, it } from 'vitest';
import { RateLimiter } from '../src/security/rateLimiter.js';

describe('RateLimiter', () => {
  it('allows bursts up to capacity, then refuses, then refills over time', () => {
    let t = 0;
    const l = new RateLimiter(() => t);
    const cfg = { capacity: 3, refillPerSec: 1 };
    expect([1, 2, 3, 4].map(() => l.take('a', 'x', cfg))).toEqual([true, true, true, false]);
    t += 1000;
    expect(l.take('a', 'x', cfg)).toBe(true);
    expect(l.take('a', 'x', cfg)).toBe(false);
    t += 60_000;
    expect([1, 2, 3, 4].map(() => l.take('a', 'x', cfg))).toEqual([true, true, true, false]); // capped at capacity
  });
  it('isolates owners and bucket names, and forgets owners', () => {
    const l = new RateLimiter(() => 0);
    const cfg = { capacity: 1, refillPerSec: 0 };
    expect(l.take('a', 'x', cfg)).toBe(true);
    expect(l.take('a', 'x', cfg)).toBe(false);
    expect(l.take('b', 'x', cfg)).toBe(true);
    expect(l.take('a', 'y', cfg)).toBe(true);
    l.forget('a');
    expect(l.take('a', 'x', cfg)).toBe(true);
  });
  it('prunes idle owners so memory stays bounded', () => {
    let t = 0;
    const l = new RateLimiter(() => t);
    l.take('old', 'x', { capacity: 1, refillPerSec: 1 });
    t = 10_000;
    l.take('new', 'x', { capacity: 1, refillPerSec: 1 });
    l.prune(5000);
    expect(l.size).toBe(1);
  });
});
