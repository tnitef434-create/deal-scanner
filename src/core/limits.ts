/** Allows a number of actions per key within a sliding window. */
export class Limiter {
  private seen = new Map<string, number[]>();
  private max: number;
  private windowMs: number;
  constructor(max: number, windowMs: number) { this.max = max; this.windowMs = windowMs; }
  take(key: string, now = Date.now()): boolean {
    if (this.seen.size > 5000) for (const [k, times] of this.seen) if (now - times.at(-1)! >= this.windowMs) this.seen.delete(k);
    const recent = (this.seen.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (recent.length >= this.max) return false;
    recent.push(now);
    this.seen.set(key, recent);
    return true;
  }
}
