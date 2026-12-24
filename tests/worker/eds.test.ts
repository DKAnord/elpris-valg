import { describe, expect, it, vi } from "vitest";
import { parseDkDateStartUtcMs, parseUtcIsoTimestamp } from "../../worker/dk-date.ts";
import {
  EDS_DAYAHEAD_CUTOVER_UTC_MS,
  EdsUpstreamError,
  buildEdsBulkUrl,
  buildEdsQuarterChunks,
  fetchSpotPrices,
} from "../../worker/eds.ts";

function jsonResp(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...(headers ?? {}) },
  });
}

function createMemoryCache(): { cache: Cache; store: Map<string, { body: string; cacheControl: string | null }> } {
  const store = new Map<string, { body: string; cacheControl: string | null }>();
  const cache: Cache = {
    async match(request: RequestInfo | URL): Promise<Response | undefined> {
      const key = typeof request === "string" ? request : request instanceof URL ? request.href : request.url;
      const hit = store.get(key);
      if (!hit) return undefined;
      return new Response(hit.body, {
        headers: {
          "content-type": "application/json",
          ...(hit.cacheControl ? { "cache-control": hit.cacheControl } : {}),
        },
      });
    },
    async put(request: RequestInfo | URL, response: Response): Promise<void> {
      const key = typeof request === "string" ? request : request instanceof URL ? request.href : request.url;
      const body = await response.clone().text();
      store.set(key, { body, cacheControl: response.headers.get("cache-control") });
    },
    async delete(): Promise<boolean> {
      return false;
    },
  };
  return { cache, store };
}

describe("worker/eds", () => {
  it("serves 2024-01-01..2026-12-23 hourly requests from bundled snapshot with zero upstream calls", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => jsonResp({ records: [] }, 500));

    const result = await fetchSpotPrices(
      { area: "DK1", fromDate: "2024-01-01", toDate: "2026-12-23", resolution: "hour" },
      { fetchFn: fetchMock, cache: null, nowMs: Date.parse("2026-12-23T12:00:00Z") },
    );

    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.points).toHaveLength(26_112);
    expect(result.sourceStats.elspotPoints).toBe(15_335);
    expect(result.sourceStats.dayAheadPoints).toBe(10_777);
    expect(result.sourceStats.chunksFetched).toBe(0);
    expect(result.sourceStats.chunksCached).toBe(12);
  });

  it("fetches only the live tail past 2026-12-23 and stitches cleanly onto snapshot", async () => {
    const requestedUrls: string[] = [];
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      requestedUrls.push(url);
      return jsonResp({
        records: [
          { TimeUTC: "2026-12-23T23:00:00", PriceArea: "DK1", DayAheadPriceDKK: 400 },
          { TimeUTC: "2026-12-23T23:15:00", PriceArea: "DK1", DayAheadPriceDKK: 600 },
          { TimeUTC: "2026-12-23T23:30:00", PriceArea: "DK1", DayAheadPriceDKK: 800 },
          { TimeUTC: "2026-12-23T23:45:00", PriceArea: "DK1", DayAheadPriceDKK: 1000 },
        ],
      });
    });

    const result = await fetchSpotPrices(
      { area: "DK1", fromDate: "2026-12-23", toDate: "2026-12-24", resolution: "hour" },
      { fetchFn: fetchMock, cache: null, nowMs: Date.parse("2026-12-24T12:00:00Z") },
    );

    expect(requestedUrls).toHaveLength(1);
    const parsedUrl = new URL(requestedUrls[0]);
    expect(parsedUrl.pathname).toBe("/dataset/DayAheadPrices");
    expect(parsedUrl.searchParams.get("start")).toBe("2026-12-24T00:00");
    expect(parsedUrl.searchParams.get("end")).toBe("2026-12-25T00:00");
    expect(result.points).toHaveLength(25);
    expect(result.points[result.points.length - 1]).toEqual([
      Date.parse("2026-12-23T23:00:00Z"),
      0.7,
    ]);
  });

  it("degrades gracefully returning snapshot points when live tail returns HTTP 429", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResp({ statusCode: 429, message: "Try again in 60 seconds" }, 429, { "Retry-After": "60" }),
    );

    const result = await fetchSpotPrices(
      { area: "DK2", fromDate: "2026-12-20", toDate: "2026-12-25", resolution: "hour" },
      { fetchFn: fetchMock, cache: null, nowMs: Date.parse("2026-12-25T12:00:00Z") },
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.points).toHaveLength(96); // 4 full snapshot days (Dec 20–23)
    expect(result.degraded).toBe(true);
    expect(result.sourceStats.dayAheadPoints).toBe(96);
    expect(result.sourceStats.chunksFetched).toBe(0);
  });

  it("maps timeouts to 504, sanitizes raw network error messages, clamps Retry-After, and skips unknown PriceArea", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const timeoutFetch = vi.fn<typeof fetch>(async () => {
        const err = new Error("aborted");
        err.name = "TimeoutError";
        throw err;
      });
      await expect(
        fetchSpotPrices(
          { area: "DK1", fromDate: "2025-10-01", toDate: "2025-10-01", resolution: "quarter" },
          { fetchFn: timeoutFetch, cache: null, timeoutMs: 20, nowMs: Date.parse("2026-12-23T12:00:00Z") },
        ),
      ).rejects.toSatisfy((err: unknown) => err instanceof EdsUpstreamError && err.status === 504);

      const rawErrFetch = vi.fn<typeof fetch>(async () => {
        throw new Error("secret-internal-host.local ECONNREFUSED");
      });
      await expect(
        fetchSpotPrices(
          { area: "DK1", fromDate: "2025-10-01", toDate: "2025-10-01", resolution: "quarter" },
          { fetchFn: rawErrFetch, cache: null, nowMs: Date.parse("2026-12-23T12:00:00Z") },
        ),
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof EdsUpstreamError &&
          err.status === 502 &&
          !err.message.includes("secret-internal-host.local") &&
          !err.message.includes("ECONNREFUSED"),
      );

      const badJsonFetch = vi.fn<typeof fetch>(
        async () => new Response("<html>maintenance</html>", { status: 200 }),
      );
      await expect(
        fetchSpotPrices(
          { area: "DK1", fromDate: "2025-10-01", toDate: "2025-10-01", resolution: "quarter" },
          { fetchFn: badJsonFetch, cache: null, nowMs: Date.parse("2026-12-23T12:00:00Z") },
        ),
      ).rejects.toSatisfy((err: unknown) => err instanceof EdsUpstreamError && err.status === 502);

      const hugeRetryFetch = vi.fn<typeof fetch>(async () =>
        jsonResp({ error: "slow down" }, 429, { "Retry-After": "99999" }),
      );
      await expect(
        fetchSpotPrices(
          { area: "DK1", fromDate: "2025-10-01", toDate: "2025-10-01", resolution: "quarter" },
          { fetchFn: hugeRetryFetch, cache: null, nowMs: Date.parse("2026-12-23T12:00:00Z") },
        ),
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof EdsUpstreamError && err.status === 429 && err.retryAfterSeconds === 300,
      );

      const unknownAreaFetch = vi.fn<typeof fetch>(async () =>
        jsonResp({
          records: [
            { TimeUTC: "2025-10-01T00:00:00", PriceArea: "SE4", DayAheadPriceDKK: 999 },
            { TimeUTC: "2025-10-01T00:15:00", PriceArea: "DK1", DayAheadPriceDKK: 500 },
          ],
        }),
      );
      const filtered = await fetchSpotPrices(
        { area: "DK1", fromDate: "2025-10-01", toDate: "2025-10-01", resolution: "quarter" },
        { fetchFn: unknownAreaFetch, cache: null, nowMs: Date.parse("2026-12-23T12:00:00Z") },
      );
      expect(filtered.points).toEqual([[Date.parse("2025-10-01T00:15:00Z"), 0.5]]);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("parses EDS UTC timestamps without trailing Z as strict UTC", () => {
    expect(parseUtcIsoTimestamp("2025-12-31T23:00:00")).toBe(Date.parse("2025-12-31T23:00:00Z"));
    expect(parseUtcIsoTimestamp("2025-09-30T22:00:00")).toBe(EDS_DAYAHEAD_CUTOVER_UTC_MS);
    expect(parseDkDateStartUtcMs("2025-10-01")).toBe(Date.parse("2025-09-30T22:00:00Z"));
    expect(parseDkDateStartUtcMs("2025-01-01")).toBe(Date.parse("2024-12-31T23:00:00Z"));
  });

  it("splits across calendar quarters <= 92 days and switches datasets on 2025-10-01", () => {
    const chunks = buildEdsQuarterChunks("DK1", "2025-09-29", "2025-10-03", Date.parse("2026-12-23T12:00:00Z"));
    expect(chunks).toHaveLength(2);
    expect(chunks[0]).toMatchObject({
      dataset: "Elspotprices",
      startDkDate: "2025-07-01",
      endDkDate: "2025-10-01",
      isClosed: true,
    });
    expect(chunks[1]).toMatchObject({
      dataset: "DayAheadPrices",
      startDkDate: "2025-10-01",
      endDkDate: "2026-01-01",
      isClosed: true,
    });
  });

  it("uses one bulk limit=0 request per dataset requesting both DK1 and DK2", () => {
    const url = new URL(buildEdsBulkUrl("DayAheadPrices", "2025-10-01", "2026-12-24"));
    expect(url.pathname).toBe("/dataset/DayAheadPrices");
    expect(url.searchParams.get("limit")).toBe("0");
    expect(url.searchParams.get("filter")).toBe('{"PriceArea":["DK1","DK2"]}');
    expect(url.searchParams.get("columns")).toBe("TimeUTC,PriceArea,DayAheadPriceDKK");
  });

  it("stitches Elspotprices and DayAheadPrices seamlessly with 15m->1h averaging and DKK/kWh conversion", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/dataset/Elspotprices")) {
        return jsonResp({
          records: [
            { HourUTC: "2025-09-30T20:00:00", PriceArea: "DK1", SpotPriceDKK: 700 },
            { HourUTC: "2025-09-30T21:00:00", PriceArea: "DK1", SpotPriceDKK: 800 },
            { HourUTC: "2025-09-30T22:00:00", PriceArea: "DK1", SpotPriceDKK: 9999 },
            { HourUTC: "2025-09-30T21:00:00", PriceArea: "DK2", SpotPriceDKK: 1200 },
          ],
        });
      }
      if (url.includes("/dataset/DayAheadPrices")) {
        return jsonResp({
          records: [
            { TimeUTC: "2025-09-30T21:45:00", PriceArea: "DK1", DayAheadPriceDKK: 9999 },
            { TimeUTC: "2025-09-30T22:00:00", PriceArea: "DK1", DayAheadPriceDKK: 400 },
            { TimeUTC: "2025-09-30T22:15:00", PriceArea: "DK1", DayAheadPriceDKK: 600 },
            { TimeUTC: "2025-09-30T22:30:00", PriceArea: "DK1", DayAheadPriceDKK: 800 },
            { TimeUTC: "2025-09-30T22:45:00", PriceArea: "DK1", DayAheadPriceDKK: 1000 },
            { TimeUTC: "2025-09-30T23:00:00", PriceArea: "DK1", DayAheadPriceDKK: 500 },
            { TimeUTC: "2025-09-30T23:15:00", PriceArea: "DK1", DayAheadPriceDKK: 500 },
            { TimeUTC: "2025-09-30T23:30:00", PriceArea: "DK1", DayAheadPriceDKK: 500 },
            { TimeUTC: "2025-09-30T23:45:00", PriceArea: "DK1", DayAheadPriceDKK: 500 },
          ],
        });
      }
      return jsonResp({ records: [] }, 404);
    });

    const result = await fetchSpotPrices(
      { area: "DK1", fromDate: "2025-09-30", toDate: "2025-10-01", resolution: "hour" },
      { fetchFn: fetchMock, cache: null, useSnapshot: false, nowMs: Date.parse("2026-12-23T12:00:00Z") },
    );

    expect(result.points).toEqual([
      [Date.parse("2025-09-30T20:00:00Z"), 0.7],
      [Date.parse("2025-09-30T21:00:00Z"), 0.8],
      [Date.parse("2025-09-30T22:00:00Z"), 0.7],
      [Date.parse("2025-09-30T23:00:00Z"), 0.5],
    ]);
    expect(result.sourceStats.elspotPoints).toBe(2);
    expect(result.sourceStats.dayAheadPoints).toBe(2);
    expect(result.sourceStats.chunksFetched).toBe(2);
    expect(result.sourceStats.chunksCached).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("preserves 15-min DayAheadPrices buckets when resolution is quarter (bypasses snapshot)", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResp({
        records: [
          { TimeUTC: "2025-09-30T22:00:00", PriceArea: "DK2", DayAheadPriceDKK: 400 },
          { TimeUTC: "2025-09-30T22:15:00", PriceArea: "DK2", DayAheadPriceDKK: 600 },
        ],
      }),
    );

    const result = await fetchSpotPrices(
      { area: "DK2", fromDate: "2025-10-01", toDate: "2025-10-01", resolution: "quarter" },
      { fetchFn: fetchMock, cache: null, nowMs: Date.parse("2026-12-23T12:00:00Z") },
    );

    expect(result.points).toEqual([
      [Date.parse("2025-09-30T22:00:00Z"), 0.4],
      [Date.parse("2025-09-30T22:15:00Z"), 0.6],
    ]);
    expect(result.sourceStats.dayAheadPoints).toBe(2);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("caches both DK1 and DK2 closed quarters as immutable from a single live bulk fetch", async () => {
    const { cache, store } = createMemoryCache();
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResp({
        records: [
          { HourUTC: "2023-08-01T00:00:00", PriceArea: "DK1", SpotPriceDKK: 550 },
          { HourUTC: "2023-08-01T00:00:00", PriceArea: "DK2", SpotPriceDKK: 650 },
        ],
      }),
    );

    // Pre-snapshot range exercises live bulk fetch + immutable dual-area caching
    const first = await fetchSpotPrices(
      { area: "DK1", fromDate: "2023-08-01", toDate: "2023-08-02", resolution: "hour" },
      { fetchFn: fetchMock, cache, nowMs: Date.parse("2026-12-23T12:00:00Z") },
    );
    expect(first.sourceStats.chunksFetched).toBe(1);
    expect(first.sourceStats.chunksCached).toBe(0);
    expect(Array.from(store.values())[0]?.cacheControl).toContain("immutable");

    const second = await fetchSpotPrices(
      { area: "DK2", fromDate: "2023-08-01", toDate: "2023-08-02", resolution: "hour" },
      { fetchFn: fetchMock, cache, nowMs: Date.parse("2026-12-23T12:00:00Z") },
    );
    expect(second.sourceStats.chunksFetched).toBe(0);
    expect(second.sourceStats.chunksCached).toBe(1);
    expect(second.points).toEqual([[Date.parse("2023-08-01T00:00:00Z"), 0.65]]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("uses short max-age=1800 for the active current quarter on quarter resolution", async () => {
    const { cache, store } = createMemoryCache();
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResp({
        records: [{ TimeUTC: "2026-12-23T00:00:00", PriceArea: "DK1", DayAheadPriceDKK: 610 }],
      }),
    );

    await fetchSpotPrices(
      { area: "DK1", fromDate: "2026-12-23", toDate: "2026-12-23", resolution: "quarter" },
      { fetchFn: fetchMock, cache, nowMs: Date.parse("2026-12-23T12:00:00Z") },
    );

    expect(Array.from(store.values())[0]?.cacheControl).toBe("public, max-age=1800");
  });

  it("retries on short Retry-After 429 and throws on long cooldown when zero data exists", async () => {
    let calls = 0;
    const fetchShort = vi.fn<typeof fetch>(async () => {
      calls += 1;
      if (calls === 1) {
        return jsonResp({ error: "rate limited" }, 429, { "Retry-After": "0" });
      }
      return jsonResp({
        records: [{ TimeUTC: "2025-10-01T00:00:00", PriceArea: "DK1", DayAheadPriceDKK: 300 }],
      });
    });

    const result = await fetchSpotPrices(
      { area: "DK1", fromDate: "2025-10-01", toDate: "2025-10-01", resolution: "quarter" },
      { fetchFn: fetchShort, cache: null, nowMs: Date.parse("2026-12-23T12:00:00Z") },
    );
    expect(calls).toBe(2);
    expect(result.points).toHaveLength(1);

    const fetchLong = vi.fn<typeof fetch>(async () =>
      jsonResp({ statusCode: 429, message: "Try again in 90 seconds" }, 429, { "Retry-After": "90" }),
    );
    await expect(
      fetchSpotPrices(
        { area: "DK1", fromDate: "2025-10-01", toDate: "2025-10-01", resolution: "quarter" },
        { fetchFn: fetchLong, cache: null, nowMs: Date.parse("2026-12-23T12:00:00Z") },
      ),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof EdsUpstreamError &&
        err.status === 429 &&
        err.retryAfterSeconds === 90 &&
        err.message.includes("90 sek"),
    );
    expect(fetchLong).toHaveBeenCalledTimes(1);
  });
});
