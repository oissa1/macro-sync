import { jsonResponse } from "./http";
import { logWarn } from "./log";

interface RateLimitBucketSpec {
  bucket: string;
  limit: number;
  windowMs: number;
}

interface RateLimitCounter {
  count: number;
  resetAt: number;
}

const MAX_RATE_LIMIT_ENTRIES = 5_000;
const counters = new Map<string, RateLimitCounter>();

function resolveBucket(method: string, path: string): RateLimitBucketSpec | null {
  if (path === "/api/import/macrofactor-xlsx" && method === "POST") {
    return { bucket: "xlsx_import", limit: 10, windowMs: 10 * 60 * 1000 };
  }
  if (path === "/oauth/register" && method === "POST") {
    return { bucket: "oauth_register", limit: 20, windowMs: 10 * 60 * 1000 };
  }
  if (
    path === "/auth/google/login" ||
    path === "/auth/mobile/exchange" ||
    path === "/oauth/token"
  ) {
    return { bucket: "auth", limit: 30, windowMs: 5 * 60 * 1000 };
  }
  if (path === "/mcp" && method === "POST") {
    return { bucket: "mcp", limit: 120, windowMs: 60 * 1000 };
  }
  if (path.startsWith("/api/")) {
    return { bucket: "api", limit: 120, windowMs: 60 * 1000 };
  }
  return null;
}

function pruneExpiredOrOldest(now: number): void {
  if (counters.size < MAX_RATE_LIMIT_ENTRIES) {
    return;
  }
  for (const [key, entry] of counters) {
    if (entry.resetAt <= now) {
      counters.delete(key);
    }
  }
  while (counters.size >= MAX_RATE_LIMIT_ENTRIES) {
    const oldestKey = counters.keys().next().value;
    if (oldestKey === undefined) break;
    counters.delete(oldestKey);
  }
}

/**
 * Lightweight per-isolate IP rate limiter with zero D1 writes.
 * Returns null when allowed (including requests without CF-Connecting-IP), or a 429 Response.
 */
export function checkRateLimit(request: Request, path: string): Response | null {
  if (request.method === "OPTIONS") {
    return null;
  }

  const clientIp = request.headers.get("CF-Connecting-IP")?.trim();
  if (!clientIp) {
    return null;
  }

  const spec = resolveBucket(request.method, path);
  if (!spec) {
    return null;
  }

  const now = Date.now();
  const key = `${spec.bucket}:${clientIp}`;
  const existing = counters.get(key);

  if (!existing || existing.resetAt <= now) {
    if (!existing) {
      pruneExpiredOrOldest(now);
    }
    counters.set(key, { count: 1, resetAt: now + spec.windowMs });
    return null;
  }

  if (existing.count >= spec.limit) {
    const retryAfterSeconds = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
    logWarn("rate_limit_exceeded", { bucket: spec.bucket, path });
    return jsonResponse(
      { ok: false, error: "Too many requests. Please try again shortly." },
      429,
      { "Retry-After": String(retryAfterSeconds) },
    );
  }

  existing.count += 1;
  return null;
}

export function resetRateLimitStoreForTests(): void {
  counters.clear();
}
