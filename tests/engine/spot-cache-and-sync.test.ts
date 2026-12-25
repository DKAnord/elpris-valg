import { describe, expect, it, vi } from "vitest";
import { syncEloverblikMeteringPointFlow } from "../../src/hooks/eloverblikSyncFlow.ts";
import {
  buildSpotCacheKey,
  fetchSpotPricesWithCache,
  inclusiveCalendarDays,
  MAX_SPOT_PRICE_RANGE_DAYS,
  MIN_SPOT_PRICE_DATE,
  resolveSpotDateRange,
  shouldCacheSpotSeries,
} from "../../src/hooks/spotPriceRange.ts";
import { parseConsumptionText } from "../../src/lib/parsers/csv-xlsx.ts";
import type { SpotPriceSeries } from "../../src/types/domain.ts";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function makeSpotSeries(
  area: "DK1" | "DK2",
  fromUtcMs: number,
  degraded = false,
): SpotPriceSeries {
  return {
    area,
    fromUtcMs,
    toUtcMs: fromUtcMs + 3_600_000,
    resolution: "hour",
    points: [
      [fromUtcMs, 0.55],
      [fromUtcMs + 3_600_000, 0.65],
    ],
    sourceStats: {
      elspotPoints: 2,
      dayAheadPoints: 0,
      chunksCached: 0,
      chunksFetched: 1,
      fetchedAtIso: "2026-12-25T00:00:00Z",
    },
    ...(degraded ? { degraded: true } : {}),
  };
}

describe("spotCacheRef keying, degraded-skip, and historical CSV date-span resolution", () => {
  it("keys spot cache on (priceArea, fromDate, toDate) and refreshes on midnight rollover or CSV range change", async () => {
    const cache = new Map<string, SpotPriceSeries>();
    expect(buildSpotCacheKey("DK1", "2023-12-25", "2026-12-25")).toBe(
      "DK1|2023-12-25|2026-12-25",
    );

    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input), "https://example.com");
      const area = (url.searchParams.get("area") ?? "DK1") as "DK1" | "DK2";
      return jsonResponse(makeSpotSeries(area, Date.UTC(2024, 0, 1)));
    });

    const first = await fetchSpotPricesWithCache({
      cache,
      area: "DK1",
      fromDate: "2023-12-25",
      toDate: "2026-12-25",
      fetchFn: fetchMock,
    });
    expect(first.fromCache).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Same (area, fromDate, toDate) hits cache without calling fetch
    const hit = await fetchSpotPricesWithCache({
      cache,
      area: "DK1",
      fromDate: "2023-12-25",
      toDate: "2026-12-25",
      fetchFn: fetchMock,
    });
    expect(hit.fromCache).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Midnight todayIso rollover (2026-12-25 -> 2026-12-26) misses cache and fetches fresh tail
    const rollover = await fetchSpotPricesWithCache({
      cache,
      area: "DK1",
      fromDate: "2023-12-26",
      toDate: "2026-12-26",
      fetchFn: fetchMock,
    });
    expect(rollover.fromCache).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Historical CSV span in same area (2020-01-01..2023-12-31) fetches without colliding with 2023..2026
    const archive = await fetchSpotPricesWithCache({
      cache,
      area: "DK1",
      fromDate: "2020-01-01",
      toDate: "2023-12-31",
      fetchFn: fetchMock,
    });
    expect(archive.fromCache).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(cache.size).toBe(3);
  });

  it("never caches degraded: true responses so retries fetch live upstream prices", async () => {
    const cache = new Map<string, SpotPriceSeries>();
    let callCount = 0;
    const fetchMock = vi.fn<typeof fetch>(async () => {
      callCount += 1;
      return jsonResponse(makeSpotSeries("DK2", Date.UTC(2025, 0, 1), callCount === 1));
    });

    const degradedRun = await fetchSpotPricesWithCache({
      cache,
      area: "DK2",
      fromDate: "2023-12-25",
      toDate: "2026-12-25",
      fetchFn: fetchMock,
    });
    expect(degradedRun.series.degraded).toBe(true);
    expect(shouldCacheSpotSeries(degradedRun.series)).toBe(false);
    expect(cache.size).toBe(0);

    // Retry re-fetches immediately because degraded response was not cached
    const healthyRetry = await fetchSpotPricesWithCache({
      cache,
      area: "DK2",
      fromDate: "2023-12-25",
      toDate: "2026-12-25",
      fetchFn: fetchMock,
    });
    expect(healthyRetry.fromCache).toBe(false);
    expect(healthyRetry.series.degraded).toBeUndefined();
    expect(cache.size).toBe(1);
  });

  it("resolves multi-year uploaded CSV spans up to 4 years back to 2020-01-01 within /api/prices limits", () => {
    const todayIso = "2026-12-25";

    // 1. Default (no custom dataset) -> 3-year trailing window
    expect(resolveSpotDateRange(todayIso, null)).toEqual({
      fromDate: "2023-12-25",
      toDate: "2026-12-25",
    });

    // 2. 4-year historical CSV upload (2020-01-01 .. 2023-12-31) preserved by parser and matched by spot range
    const csv4y = [
      "Fra_dato;Mængde;Måleenhed",
      "01-01-2020 00:00;1,2;kWh",
      "15-06-2021 12:00;0,8;kWh",
      "31-12-2023 22:00;1,5;kWh",
    ].join("\n");
    const parsed4y = parseConsumptionText(csv4y, "archive_2020_2023.csv", "DK1");
    expect(parsed4y.ok).toBe(true);
    if (!parsed4y.ok) return;

    const range4y = resolveSpotDateRange(todayIso, parsed4y.dataset);
    expect(range4y).toEqual({ fromDate: "2020-01-01", toDate: "2023-12-31" });
    expect(inclusiveCalendarDays(range4y.fromDate, range4y.toDate)).toBeLessThanOrEqual(
      MAX_SPOT_PRICE_RANGE_DAYS,
    );

    // 3. 3.8-year recent CSV (2023-03-01 .. 2026-12-20) extends default window back to 2023-03-01
    const csvRecentWide = [
      "Fra_dato;Mængde;Måleenhed",
      "01-03-2023 00:00;1,0;kWh",
      "20-12-2026 12:00;1,4;kWh",
    ].join("\n");
    const parsedWide = parseConsumptionText(csvRecentWide, "wide_2023_2026.csv", "DK1");
    expect(parsedWide.ok).toBe(true);
    if (!parsedWide.ok) return;
    expect(resolveSpotDateRange(todayIso, parsedWide.dataset)).toEqual({
      fromDate: "2023-03-01",
      toDate: "2026-12-25",
    });

    // 4. Pre-2020 spanning CSV (2019-06-01 .. 2022-05-31) clamps fromDate to 2020-01-01
    const csvPre2020 = [
      "Fra_dato;Mængde;Måleenhed",
      "01-06-2019 00:00;0,9;kWh",
      "31-05-2022 20:00;1,1;kWh",
    ].join("\n");
    const parsedPre = parseConsumptionText(csvPre2020, "pre_2020.csv", "DK2");
    expect(parsedPre.ok).toBe(true);
    if (!parsedPre.ok) return;
    const rangePre = resolveSpotDateRange(todayIso, parsedPre.dataset);
    expect(rangePre.fromDate).toBe(MIN_SPOT_PRICE_DATE);
    expect(rangePre.toDate).toBe("2022-05-31");

    // 5. Short historical archive (3 months in 2022) expands back to 2020-01-01 for spot seasonality context
    const csvShort2022 = [
      "Fra_dato;Mængde;Måleenhed",
      "01-06-2022 00:00;0,7;kWh",
      "31-08-2022 20:00;0,9;kWh",
    ].join("\n");
    const parsedShort = parseConsumptionText(csvShort2022, "summer_2022.csv", "DK1");
    expect(parsedShort.ok).toBe(true);
    if (!parsedShort.ok) return;
    expect(resolveSpotDateRange(todayIso, parsedShort.dataset)).toEqual({
      fromDate: "2020-01-01",
      toDate: "2022-08-31",
    });
  });
});

describe("syncEloverblikMeteringPointFlow wiring & graceful fallback", () => {
  const sampleMp = {
    meteringPointId: "571313174000000002",
    priceArea: "DK2" as const,
    postcode: "2100",
    streetName: "Østerbrogade 10",
    cityName: "København Ø",
    gridOperatorName: "Radius Elnet A/S",
  };

  it("fetches timeseries and POST /api/eloverblik/charges concurrently and applies real DSO tariffs", async () => {
    const calledUrls: string[] = [];
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const path = String(input);
      calledUrls.push(path);
      if (path === "/api/eloverblik/timeseries") {
        return jsonResponse({
          meteringPointId: sampleMp.meteringPointId,
          resolution: "hour",
          chunksFetched: 1,
          fromDate: "2025-12-25",
          toDate: "2026-12-25",
          points: [
            { utcMs: Date.UTC(2026, 0, 1, 0, 0), kwh: 1.2 },
            { utcMs: Date.UTC(2026, 0, 1, 17, 0), kwh: 2.8 },
          ],
        });
      }
      if (path === "/api/eloverblik/charges") {
        return jsonResponse({
          charges: [
            {
              meteringPointId: sampleMp.meteringPointId,
              subscriptions: [
                {
                  priceId: "DA_C_F_01",
                  name: "Netabonnement C",
                  owner: "5790000705689",
                  periodType: "P1M",
                  price: 42.63,
                },
              ],
              tariffs: [
                {
                  priceId: "DT_C_01",
                  name: "Nettarif C",
                  owner: "5790000705689",
                  periodType: "HOUR",
                  prices: Array.from({ length: 24 }, (_, i) => ({
                    position: i + 1,
                    price: i < 6 ? 0.1159 : i >= 17 && i <= 20 ? 1.0434 : 0.3478,
                  })),
                },
              ],
              fees: [],
            },
          ],
        });
      }
      return jsonResponse({ error: "unexpected" }, 404);
    });

    const out = await syncEloverblikMeteringPointFlow({
      accessToken: "jwt-tok",
      mpId: sampleMp.meteringPointId,
      years: 1,
      todayIso: "2026-12-25",
      meteringPoints: [sampleMp],
      currentArea: "DK1",
      fetchFn: fetchMock,
    });

    expect(calledUrls.sort()).toEqual([
      "/api/eloverblik/charges",
      "/api/eloverblik/timeseries",
    ]);
    expect(out.targetArea).toBe("DK2");
    expect(out.chargesStatus).toBe("ok");
    expect(out.matchedOperatorId).toBe("radius");
    expect(out.resolvedCharges?.monthlySubscriptionDkkExMoms).toBeCloseTo(42.63, 2);
    expect(out.resolvedCharges?.summaryRatesExMoms?.peak).toBeCloseTo(1.0434, 4);
    expect(out.dataset.points).toHaveLength(2);
  });

  it("falls back cleanly to operator preset when POST /api/eloverblik/charges fails or returns empty", async () => {
    const fetchCharges502 = vi.fn<typeof fetch>(async (input) => {
      if (String(input) === "/api/eloverblik/charges") {
        return jsonResponse({ error: "Upstream timeout", code: "ELOVERBLIK_TIMEOUT", status: 504 }, 504);
      }
      return jsonResponse({
        meteringPointId: sampleMp.meteringPointId,
        resolution: "hour",
        chunksFetched: 1,
        fromDate: "2025-12-25",
        toDate: "2026-12-25",
        points: [{ utcMs: Date.UTC(2026, 0, 1, 0, 0), kwh: 1.5 }],
      });
    });

    const errFallback = await syncEloverblikMeteringPointFlow({
      accessToken: "jwt-tok",
      mpId: sampleMp.meteringPointId,
      years: 1,
      todayIso: "2026-12-25",
      meteringPoints: [sampleMp],
      currentArea: "DK1",
      fetchFn: fetchCharges502,
    });
    expect(errFallback.chargesStatus).toBe("error");
    expect(errFallback.resolvedCharges).toBeNull();
    // Still infers "radius" from mp.gridOperatorName!
    expect(errFallback.matchedOperatorId).toBe("radius");
    expect(errFallback.dataset.points).toHaveLength(1);

    const fetchChargesEmpty = vi.fn<typeof fetch>(async (input) => {
      if (String(input) === "/api/eloverblik/charges") {
        return jsonResponse({ charges: [] });
      }
      return jsonResponse({
        meteringPointId: sampleMp.meteringPointId,
        resolution: "hour",
        chunksFetched: 1,
        fromDate: "2025-12-25",
        toDate: "2026-12-25",
        points: [{ utcMs: Date.UTC(2026, 0, 1, 0, 0), kwh: 1.5 }],
      });
    });

    const emptyFallback = await syncEloverblikMeteringPointFlow({
      accessToken: "jwt-tok",
      mpId: sampleMp.meteringPointId,
      years: 1,
      todayIso: "2026-12-25",
      meteringPoints: [sampleMp],
      currentArea: "DK1",
      fetchFn: fetchChargesEmpty,
    });
    expect(emptyFallback.chargesStatus).toBe("empty");
    expect(emptyFallback.resolvedCharges).toBeNull();
    expect(emptyFallback.matchedOperatorId).toBe("radius");
  });
});
