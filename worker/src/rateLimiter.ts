export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAtEpochSeconds: number;
  retryAfterSeconds: number;
}

interface Bucket {
  timestamps: number[];
}

export class SlidingWindowRateLimiter {
  private readonly buckets = new Map<string, Bucket>();
  private readonly maxBuckets: number;

  constructor(maxBuckets = 5000) {
    this.maxBuckets = maxBuckets;
  }

  check(
    clientKey: string,
    options: { maxRequests: number; windowMs: number; nowMs?: number }
  ): RateLimitResult {
    const now = options.nowMs ?? Date.now();
    const maxRequests = Math.max(1, options.maxRequests);
    const windowMs = Math.max(1000, options.windowMs);
    const cutoff = now - windowMs;

    if (this.buckets.size >= this.maxBuckets && !this.buckets.has(clientKey)) {
      this.pruneExpired(cutoff);
      if (this.buckets.size >= this.maxBuckets) {
        const oldestKey = this.buckets.keys().next().value;
        if (oldestKey !== undefined) {
          this.buckets.delete(oldestKey);
        }
      }
    }

    let bucket = this.buckets.get(clientKey);
    if (!bucket) {
      bucket = { timestamps: [] };
      this.buckets.set(clientKey, bucket);
    }

    bucket.timestamps = bucket.timestamps.filter((ts) => ts > cutoff);

    if (bucket.timestamps.length >= maxRequests) {
      const oldestInWindow = bucket.timestamps[0] ?? now;
      const retryAfterMs = Math.max(1000, oldestInWindow + windowMs - now);
      const retryAfterSeconds = Math.ceil(retryAfterMs / 1000);
      return {
        allowed: false,
        limit: maxRequests,
        remaining: 0,
        resetAtEpochSeconds: Math.ceil((oldestInWindow + windowMs) / 1000),
        retryAfterSeconds,
      };
    }

    bucket.timestamps.push(now);
    const remaining = Math.max(0, maxRequests - bucket.timestamps.length);
    const oldestInWindow = bucket.timestamps[0] ?? now;

    return {
      allowed: true,
      limit: maxRequests,
      remaining,
      resetAtEpochSeconds: Math.ceil((oldestInWindow + windowMs) / 1000),
      retryAfterSeconds: 0,
    };
  }

  private pruneExpired(cutoff: number): void {
    for (const [key, bucket] of this.buckets.entries()) {
      const active = bucket.timestamps.filter((ts) => ts > cutoff);
      if (active.length === 0) {
        this.buckets.delete(key);
      } else {
        bucket.timestamps = active;
      }
    }
  }
}

export function extractClientIdentifier(request: Request): string {
  const cfIp = request.headers.get('CF-Connecting-IP')?.trim();
  if (cfIp) return cfIp;

  const forwarded = request.headers.get('X-Forwarded-For');
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim();
    if (first) return first;
  }

  return 'anonymous';
}
