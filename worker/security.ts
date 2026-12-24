/**
 * Request guards for the Worker API:
 * - same-origin only (`Sec-Fetch-Site` / `Origin`) on Eloverblik POST relays.
 *   Note: HTTP headers are enforced by browsers, not non-browser clients; pair with
 *   Cloudflare WAF rate limiting or Turnstile if automated relay abuse occurs.
 * - `content-type: application/json` required (blocks simple cross-site form/text POSTs);
 * - per-IP fixed-window rate limits (in-memory LRU-bounded map per isolate — best effort).
 */

export interface GuardRejection {
  status: number;
  code: string;
  message: string;
  retryAfterSeconds?: number;
}

const ALLOWED_SEC_FETCH_SITES = new Set(["same-origin"]);
const MAX_IP_KEY_LENGTH = 64;

function crossSiteRejection(): GuardRejection {
  return {
    status: 403,
    code: "CROSS_SITE_FORBIDDEN",
    message: "Forespørgsler fra andre websteder er ikke tilladt.",
  };
}

/**
 * Validates that a POST originates from our own page with a JSON body.
 * Requires explicit `Origin === url.origin` or `Sec-Fetch-Site: same-origin`
 * (and rejects whenever either header is present with a mismatched or `"null"` value).
 */
export function checkSameOriginJsonPost(request: Request, url: URL): GuardRejection | null {
  const contentType = (request.headers.get("content-type") ?? "").trim().toLowerCase();
  if (!/^application\/json(\s*;|$)/.test(contentType)) {
    return {
      status: 415,
      code: "UNSUPPORTED_MEDIA_TYPE",
      message: "Forespørgslen skal sendes som JSON (content-type: application/json).",
    };
  }
  const rawSecFetchSite = request.headers.get("sec-fetch-site");
  const secFetchSite = rawSecFetchSite !== null ? rawSecFetchSite.trim().toLowerCase() : null;
  if (secFetchSite !== null && !ALLOWED_SEC_FETCH_SITES.has(secFetchSite)) {
    return crossSiteRejection();
  }
  const rawOrigin = request.headers.get("origin");
  const origin = rawOrigin !== null ? rawOrigin.trim() : null;
  if (origin !== null && (origin === "null" || origin !== url.origin)) {
    return crossSiteRejection();
  }
  if (secFetchSite !== "same-origin" && origin !== url.origin) {
    return crossSiteRejection();
  }
  return null;
}

interface WindowState {
  count: number;
  resetAtMs: number;
}

export interface RateLimitRule {
  limit: number;
  windowMs: number;
}

const DEFAULT_MAX_TRACKED_KEYS = 5000;

/** Fixed-window in-memory rate limiter with expiry pruning and LRU eviction (per Worker isolate). */
export class InMemoryRateLimiter {
  private readonly windows = new Map<string, WindowState>();
  private readonly maxKeys: number;

  constructor(maxKeys = DEFAULT_MAX_TRACKED_KEYS) {
    this.maxKeys = Math.max(1, maxKeys);
  }

  get size(): number {
    return this.windows.size;
  }

  check(key: string, rule: RateLimitRule, nowMs = Date.now()): GuardRejection | null {
    const existing = this.windows.get(key);
    if (existing && existing.resetAtMs > nowMs) {
      existing.count += 1;
      // Refresh insertion order for LRU eviction.
      this.windows.delete(key);
      this.windows.set(key, existing);
      if (existing.count > rule.limit) {
        return {
          status: 429,
          code: "RATE_LIMITED",
          message: "For mange forespørgsler på kort tid. Vent et øjeblik, og prøv igen.",
          retryAfterSeconds: Math.max(1, Math.ceil((existing.resetAtMs - nowMs) / 1000)),
        };
      }
      return null;
    }

    if (existing) {
      this.windows.delete(key);
    }

    if (this.windows.size >= this.maxKeys) {
      for (const [k, state] of this.windows) {
        if (state.resetAtMs <= nowMs) {
          this.windows.delete(k);
        }
      }
      // Evict oldest active entries instead of wiping the whole map.
      if (this.windows.size >= this.maxKeys) {
        const targetSize = Math.max(0, Math.floor(this.maxKeys * 0.8));
        for (const k of this.windows.keys()) {
          if (this.windows.size <= targetSize) break;
          this.windows.delete(k);
        }
      }
    }

    this.windows.set(key, { count: 1, resetAtMs: nowMs + rule.windowMs });
    return null;
  }

  reset(): void {
    this.windows.clear();
  }
}

/** Eloverblik allows token renewal at most 2×/min per token; keep our own ceiling slightly above per IP. */
export const ELOVERBLIK_RATE_RULES: Record<string, RateLimitRule> = {
  token: { limit: 6, windowMs: 60_000 },
  default: { limit: 40, windowMs: 60_000 },
};

/** Generous per-IP cap for `/api/prices` to support interactive browsing while curbing enumeration. */
export const PRICES_RATE_RULE: RateLimitRule = {
  limit: 120,
  windowMs: 60_000,
};

function expandIpv6ToHextets(addr: string): string[] | null {
  const halves = addr.split("::");
  if (halves.length > 2) {
    return null;
  }
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - (left.length + right.length);
  if (halves.length === 2 ? missing < 1 : missing !== 0) {
    return null;
  }
  const full = halves.length === 2 ? [...left, ...new Array<string>(missing).fill("0"), ...right] : left;
  if (full.length !== 8) {
    return null;
  }
  const normalized: string[] = [];
  for (const part of full) {
    if (!/^[0-9a-f]{1,4}$/.test(part)) {
      return null;
    }
    normalized.push(Number.parseInt(part, 16).toString(16));
  }
  return normalized;
}

/** Normalizes IPv6 addresses to `/64` prefixes and IPv4-mapped IPv6 to plain IPv4. */
export function normalizeClientIp(raw: string): string {
  let addr = raw.trim().toLowerCase();
  if (!addr) {
    return "unknown";
  }
  if (addr.startsWith("[") && addr.endsWith("]")) {
    addr = addr.slice(1, -1);
  }
  const zoneIdx = addr.indexOf("%");
  if (zoneIdx !== -1) {
    addr = addr.slice(0, zoneIdx);
  }
  if (addr.length > 128) {
    return addr.slice(0, MAX_IP_KEY_LENGTH);
  }
  if (addr.includes(":")) {
    const mappedMatch = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(addr);
    if (mappedMatch) {
      return mappedMatch[1];
    }
    const hextets = expandIpv6ToHextets(addr);
    if (hextets) {
      return `${hextets[0]}:${hextets[1]}:${hextets[2]}:${hextets[3]}::/64`;
    }
  }
  return addr.slice(0, MAX_IP_KEY_LENGTH);
}

/**
 * Extracts the rate-limit client key from Cloudflare's edge-injected `cf-connecting-ip`.
 * Deliberately ignores spoofable proxy headers like `x-real-ip`; local dev without Cloudflare
 * falls back to a shared `"unknown"` bucket.
 */
export function clientIpKey(request: Request): string {
  const cfIp = request.headers.get("cf-connecting-ip");
  return cfIp ? normalizeClientIp(cfIp) : "unknown";
}

/** Baseline security headers for all JSON API responses. */
export const API_SECURITY_HEADERS: Record<string, string> = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "strict-transport-security": "max-age=31536000; includeSubDomains",
  "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
  "cross-origin-resource-policy": "same-origin",
};
