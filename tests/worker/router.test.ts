import { beforeEach, describe, expect, it, vi } from "vitest";
import worker, { eloverblikRateLimiter, pricesRateLimiter } from "../../worker/index.ts";
import { InMemoryRateLimiter, normalizeClientIp } from "../../worker/security.ts";

describe("worker/index router", () => {
  beforeEach(() => {
    eloverblikRateLimiter.reset();
    pricesRateLimiter.reset();
  });

  it("serves /api/health with full baseline security headers", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const res = await worker.fetch(new Request("https://example.com/api/health"));
      expect(res.status).toBe(200);
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("referrer-policy")).toBe("no-referrer");
      expect(res.headers.get("strict-transport-security")).toContain("max-age=31536000");
      expect(res.headers.get("cross-origin-resource-policy")).toBe("same-origin");
      const json = (await res.json()) as { ok: boolean; service: string };
      expect(json.ok).toBe(true);
      expect(json.service).toBe("elpris-valg");
    } finally {
      logSpy.mockRestore();
    }
  });

  it("rejects invalid /api/prices query params including trailing timestamp garbage", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const badArea = await worker.fetch(new Request("https://example.com/api/prices?area=DK3"));
      expect(badArea.status).toBe(400);
      expect(badArea.headers.get("referrer-policy")).toBe("no-referrer");

      const badDate = await worker.fetch(
        new Request("https://example.com/api/prices?area=DK1&from=2025-02-30&to=2025-03-01"),
      );
      expect(badDate.status).toBe(400);

      const trailingGarbage = await worker.fetch(
        new Request("https://example.com/api/prices?area=DK1&from=2024-01-01Tfoo&to=2024-01-03"),
      );
      expect(trailingGarbage.status).toBe(400);

      const tooWide = await worker.fetch(
        new Request("https://example.com/api/prices?area=DK1&from=2020-01-01&to=2026-12-23"),
      );
      expect(tooWide.status).toBe(400);
    } finally {
      logSpy.mockRestore();
    }
  });

  it("sets no-store and no-referrer headers, rejects >64KB payloads (declared and chunked), and never logs tokens", async () => {
    const logs: string[] = [];
    const logSpy = vi.spyOn(console, "log").mockImplementation((msg) => {
      logs.push(String(msg));
    });
    const secret = "my-ultra-secret-token-value-123456";
    try {
      const badTokenRes = await worker.fetch(
        new Request("https://example.com/api/eloverblik/timeseries", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://example.com",
          },
          body: JSON.stringify({
            accessToken: secret,
            meteringPointId: "12345",
            fromDate: "2025-01-01",
            toDate: "2025-02-01",
          }),
        }),
      );
      expect(badTokenRes.status).toBe(400);
      expect(badTokenRes.headers.get("cache-control")).toBe("no-store");
      expect(badTokenRes.headers.get("referrer-policy")).toBe("no-referrer");
      expect(badTokenRes.headers.get("x-content-type-options")).toBe("nosniff");
      const badBodyText = await badTokenRes.text();
      expect(badBodyText).not.toContain(secret);
      expect(logs.join("\n")).not.toContain(secret);

      const hugeRes = await worker.fetch(
        new Request("https://example.com/api/eloverblik/token", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://example.com",
          },
          body: JSON.stringify({ refreshToken: "a".repeat(70_000) }),
        }),
      );
      expect(hugeRes.status).toBe(413);

      // Streamed/chunked POST with no Content-Length exceeding 64 KB must abort and return 413.
      let chunksPulled = 0;
      const oversizedStream = new ReadableStream<Uint8Array>({
        pull(controller) {
          chunksPulled += 1;
          controller.enqueue(new Uint8Array(16_384).fill(0x61));
          if (chunksPulled >= 20) {
            controller.close();
          }
        },
      });
      const chunkedInit: RequestInit & { duplex: "half" } = {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "sec-fetch-site": "same-origin",
        },
        body: oversizedStream,
        duplex: "half",
      };
      const chunkedRes = await worker.fetch(
        new Request("https://example.com/api/eloverblik/token", chunkedInit),
      );
      expect(chunkedRes.status).toBe(413);
      expect(chunksPulled).toBeLessThan(20);

      const badContentLength = await worker.fetch(
        new Request("https://example.com/api/eloverblik/token", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://example.com",
            "content-length": "123abc",
          },
          body: JSON.stringify({}),
        }),
      );
      expect(badContentLength.status).toBe(400);
    } finally {
      logSpy.mockRestore();
    }
  });

  it("rejects tokens containing whitespace, CR/LF, or non-ASCII chars with 400", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      for (const badToken of ["tok with space", "tok\nline2", "tok\r\nX-Injected: 1", "tok ", "tøken"]) {
        const res = await worker.fetch(
          new Request("https://example.com/api/eloverblik/token", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              origin: "https://example.com",
            },
            body: JSON.stringify({ refreshToken: badToken }),
          }),
        );
        expect(res.status).toBe(400);
      }
    } finally {
      logSpy.mockRestore();
    }
  });

  it("enforces same-origin (rejects missing headers and Sec-Fetch-Site: none), JSON content-type, and rate limit", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const nonJson = await worker.fetch(
        new Request("https://example.com/api/eloverblik/token", {
          method: "POST",
          headers: {
            "content-type": "text/plain",
            origin: "https://example.com",
          },
          body: JSON.stringify({ refreshToken: "abc" }),
        }),
      );
      expect(nonJson.status).toBe(415);

      const missingBoth = await worker.fetch(
        new Request("https://example.com/api/eloverblik/token", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ refreshToken: "abc" }),
        }),
      );
      expect(missingBoth.status).toBe(403);

      const secFetchNone = await worker.fetch(
        new Request("https://example.com/api/eloverblik/token", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "sec-fetch-site": "none",
          },
          body: JSON.stringify({ refreshToken: "abc" }),
        }),
      );
      expect(secFetchNone.status).toBe(403);

      const badOrigin = await worker.fetch(
        new Request("https://example.com/api/eloverblik/token", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://evil.example",
            "sec-fetch-site": "same-origin",
          },
          body: JSON.stringify({ refreshToken: "" }),
        }),
      );
      expect(badOrigin.status).toBe(403);

      const crossSite = await worker.fetch(
        new Request("https://example.com/api/eloverblik/token", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "sec-fetch-site": "cross-site",
            origin: "https://example.com",
          },
          body: JSON.stringify({ refreshToken: "" }),
        }),
      );
      expect(crossSite.status).toBe(403);

      // Rate limiter on /api/eloverblik/token allows 6/min per IP; 7th returns 429 + Retry-After.
      let lastStatus = 0;
      let retryAfter: string | null = null;
      for (let i = 0; i < 7; i++) {
        const res = await worker.fetch(
          new Request("https://example.com/api/eloverblik/token", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              origin: "https://example.com",
              "cf-connecting-ip": "203.0.113.10",
            },
            body: JSON.stringify({}),
          }),
        );
        lastStatus = res.status;
        retryAfter = res.headers.get("retry-after");
      }
      expect(lastStatus).toBe(429);
      expect(Number(retryAfter)).toBeGreaterThanOrEqual(1);

      // IPv6 addresses in the same /64 share one rate-limit bucket.
      eloverblikRateLimiter.reset();
      let v6Last = 0;
      for (let i = 0; i < 7; i++) {
        const res = await worker.fetch(
          new Request("https://example.com/api/eloverblik/token", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "sec-fetch-site": "same-origin",
              "cf-connecting-ip": `2001:0db8:0000:0001::${(i + 1).toString(16)}`,
            },
            body: JSON.stringify({}),
          }),
        );
        v6Last = res.status;
      }
      expect(v6Last).toBe(429);
      expect(normalizeClientIp("2001:0DB8:0000:0001:aaaa::1")).toBe("2001:db8:0:1::/64");
      expect(normalizeClientIp("::ffff:203.0.113.5")).toBe("203.0.113.5");
    } finally {
      logSpy.mockRestore();
    }
  });

  it("evicts oldest keys in InMemoryRateLimiter without wiping active hot buckets", () => {
    const limiter = new InMemoryRateLimiter(10);
    const rule = { limit: 2, windowMs: 60_000 };
    const now = 1_000_000;

    // Seed oldest keys that will be evicted first.
    for (let i = 0; i < 8; i++) {
      expect(limiter.check(`old-${i}`, rule, now)).toBeNull();
    }
    // Hot key hits limit after the old keys.
    expect(limiter.check("hot", rule, now)).toBeNull();
    expect(limiter.check("hot", rule, now)).toBeNull();
    expect(limiter.check("hot", rule, now)?.status).toBe(429);

    // Fill past cap with fresh keys; hot key stays intact (map is pruned/LRU-evicted, NOT cleared).
    expect(limiter.check("new-1", rule, now)).toBeNull();
    expect(limiter.check("new-2", rule, now)).toBeNull();
    expect(limiter.size).toBeLessThanOrEqual(10);
    expect(limiter.check("hot", rule, now)?.status).toBe(429);
  });

  it("enforces /api/prices rate limit per IP", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      let status = 0;
      for (let i = 0; i < 121; i++) {
        const res = await worker.fetch(
          new Request("https://example.com/api/prices?area=DK3", {
            headers: { "cf-connecting-ip": "198.51.100.7" },
          }),
        );
        status = res.status;
      }
      expect(status).toBe(429);
    } finally {
      logSpy.mockRestore();
    }
  });

  it("normalizes /api/prices ISO timestamps to whole days, sets cache headers, and sanitizes 404 logs", async () => {
    const logs: string[] = [];
    const logSpy = vi.spyOn(console, "log").mockImplementation((msg) => {
      logs.push(String(msg));
    });
    try {
      const res = await worker.fetch(
        new Request(
          "https://example.com/api/prices?area=DK1&from=2024-01-01T12:34:56Z&to=2024-01-03T08:15:00Z&resolution=hour",
        ),
      );
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toContain("s-maxage=86400");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("referrer-policy")).toBe("no-referrer");
      const data = (await res.json()) as { area: string; points: unknown[] };
      expect(data.area).toBe("DK1");
      expect(data.points.length).toBeGreaterThanOrEqual(70);

      const notFound = await worker.fetch(new Request("https://example.com/api/secret-probe-xyz"));
      expect(notFound.status).toBe(404);
      expect(logs.join("\n")).not.toContain("secret-probe-xyz");
      expect(logs.join("\n")).toContain('"/api/*"');

      const elovRoot = await worker.fetch(new Request("https://example.com/api/eloverblik"));
      expect(elovRoot.status).toBe(404);
      expect(elovRoot.headers.get("referrer-policy")).toBe("no-referrer");
      expect(elovRoot.headers.get("cache-control")).toBe("no-store");
    } finally {
      logSpy.mockRestore();
    }
  });
});
