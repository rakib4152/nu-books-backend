/**
 * In-Memory Sliding-Window Rate Limiter for Edge Worker API Gateway
 * Protects public reader endpoints and admin mutation routes against brute force.
 */

interface RateLimitRecord {
  count: number;
  resetAt: number;
}

const memoryRateLimitStore = new Map<string, RateLimitRecord>();

export interface RateLimitOptions {
  windowMs: number;
  maxRequests: number;
}

export function checkRateLimit(
  clientIp: string,
  options: RateLimitOptions = { windowMs: 60_000, maxRequests: 120 }
): { allowed: boolean; limit: number; remaining: number; resetAt: number } {
  const now = Date.now();
  const record = memoryRateLimitStore.get(clientIp);

  if (!record || now > record.resetAt) {
    const newRecord: RateLimitRecord = {
      count: 1,
      resetAt: now + options.windowMs,
    };
    memoryRateLimitStore.set(clientIp, newRecord);
    return {
      allowed: true,
      limit: options.maxRequests,
      remaining: options.maxRequests - 1,
      resetAt: newRecord.resetAt,
    };
  }

  record.count += 1;
  const remaining = Math.max(0, options.maxRequests - record.count);
  const allowed = record.count <= options.maxRequests;

  return {
    allowed,
    limit: options.maxRequests,
    remaining,
    resetAt: record.resetAt,
  };
}
