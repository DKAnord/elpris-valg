import { describe, expect, it, vi } from "vitest";
import {
  EloverblikError,
  buildEloverblikDateChunks,
  exchangeRefreshToken,
  fetchEloverblikCharges,
  fetchEloverblikTimeSeries,
  fetchMeteringPoints,
  parseJwtExpiryIso,
} from "../../worker/eloverblik.ts";

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function makeFakeJwt(payload: Record<string, unknown>): string {
  const header = btoa(JSON.stringify({ alg: "HS256", typ: "JWT" })).replace(/=+$/, "");
  const body = btoa(JSON.stringify(payload)).replace(/=+$/, "");
  return `${header}.${body}.sig`;
}

describe("worker/eloverblik", () => {
  it("chunks 3-year ranges into half-open <= 700-day slices with zero overlap or equal endpoints", () => {
    const chunks = buildEloverblikDateChunks("2023-12-24", "2026-12-23");
    expect(chunks.length).toBe(2);
    expect(chunks[0]).toEqual({ dateFrom: "2023-12-24", dateTo: "2025-11-23" });
    expect(chunks[1]).toEqual({ dateFrom: "2025-11-23", dateTo: "2026-12-24" });

    // Single-day range uses next-day exclusive dateTo so Eloverblik never rejects equal dates.
    expect(buildEloverblikDateChunks("2026-06-01", "2026-06-01")).toEqual([
      { dateFrom: "2026-06-01", dateTo: "2026-06-02" },
    ]);
  });

  it("parses JWT exp claim safely and falls back to +23h when malformed", () => {
    const expSec = 1_800_000_000;
    const jwt = makeFakeJwt({ exp: expSec });
    expect(parseJwtExpiryIso(jwt)).toBe(new Date(expSec * 1000).toISOString());

    const nowMs = Date.parse("2026-12-23T10:00:00Z");
    expect(parseJwtExpiryIso("not-a-jwt", nowMs)).toBe(
      new Date(nowMs + 23 * 3_600_000).toISOString(),
    );

    const overflowJwt = makeFakeJwt({ exp: 1e15 });
    expect(parseJwtExpiryIso(overflowJwt, nowMs)).toBe(
      new Date(nowMs + 23 * 3_600_000).toISOString(),
    );
  });

  it("maps API 403 to 403 ELOVERBLIK_FORBIDDEN and sanitizes errorCode/secrets in item errors", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const fetch403 = vi.fn<typeof fetch>(async () => jsonResp({ error: "forbidden" }, 403));
      await expect(fetchMeteringPoints("tok", { fetchFn: fetch403 })).rejects.toMatchObject({
        status: 403,
        code: "ELOVERBLIK_FORBIDDEN",
      });

      const fetchItem = vi.fn<typeof fetch>(async () =>
        jsonResp({
          result: [
            {
              success: false,
              errorCode: "bad code\nwith spaces",
              errorText: "Denied Bearer superopaque123 for 571313174000000001",
            },
          ],
        }),
      );
      await expect(
        fetchEloverblikTimeSeries(
          {
            accessToken: "jwt-token",
            meteringPointId: "571313174000000001",
            fromDate: "2025-01-01",
            toDate: "2025-01-02",
            resolution: "hour",
          },
          { fetchFn: fetchItem },
        ),
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof EloverblikError &&
          err.status === 422 &&
          !err.message.includes("superopaque123") &&
          !err.message.includes("571313174000000001") &&
          !err.message.includes("kode bad"),
      );
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("exchanges refresh token and never leaks it in 401/429 error messages", async () => {
    const secret = "super-secret-refresh-token-xyz-999";
    const okJwt = makeFakeJwt({ exp: 1_900_000_000 });
    const fetchOk = vi.fn<typeof fetch>(async () => jsonResp({ result: okJwt }));
    const res = await exchangeRefreshToken(secret, { fetchFn: fetchOk });
    expect(res.accessToken).toBe(okJwt);
    expect(res.expiresAtIso).toBe(new Date(1_900_000_000 * 1000).toISOString());

    const fetch401 = vi.fn<typeof fetch>(async () => jsonResp({ error: secret }, 401));
    await expect(exchangeRefreshToken(secret, { fetchFn: fetch401 })).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof EloverblikError &&
        err.status === 401 &&
        !err.message.includes(secret),
    );

    const fetch429 = vi.fn<typeof fetch>(async () => jsonResp({ error: "too many" }, 429));
    await expect(exchangeRefreshToken(secret, { fetchFn: fetch429 })).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof EloverblikError &&
        err.status === 429 &&
        err.message.includes("2 gange pr. minut") &&
        !err.message.includes("/token") &&
        !err.message.includes(secret),
    );
  });

  it("calls /meteringpoints/meteringpoints?includeAll=false and maps postcode to DK1/DK2", async () => {
    let calledUrl = "";
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      calledUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      return jsonResp({
        result: [
          {
            meteringPointId: "571313174000000001",
            postcode: "8000",
            streetName: "Rådhuspladsen",
            buildingNumber: "1",
            cityName: "Aarhus C",
            gridOperatorName: "KONSTANT Net",
            typeOfMP: "E17",
            childMeteringPoints: [],
          },
          {
            meteringPointId: "571313174000000002",
            postcode: "2100",
            streetName: "Østerbrogade",
            cityName: "København Ø",
            gridAccessProvider: "Radius Elnet",
            typeOfMP: "E17",
            childMeteringPoints: [{ meteringPointId: "571313174000000003" }],
          },
        ],
      });
    });

    const mps = await fetchMeteringPoints("access-token", { fetchFn: fetchMock });
    expect(calledUrl).toContain("/meteringpoints/meteringpoints?includeAll=false");
    expect(calledUrl).not.toContain("GetMeteringPoints");
    expect(mps).toEqual([
      {
        meteringPointId: "571313174000000001",
        priceArea: "DK1",
        postcode: "8000",
        streetName: "Rådhuspladsen 1",
        cityName: "Aarhus C",
        gridOperatorName: "KONSTANT Net",
        typeOfMP: "E17",
        hasChildren: false,
      },
      {
        meteringPointId: "571313174000000002",
        priceArea: "DK2",
        postcode: "2100",
        streetName: "Østerbrogade",
        cityName: "København Ø",
        gridOperatorName: "Radius Elnet",
        typeOfMP: "E17",
        hasChildren: true,
      },
    ]);
  });

  it("parses chunked PT1H and PT15M time series, skips export series, and deduplicates points", async () => {
    const requestedPaths: string[] = [];
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      requestedPaths.push(url.pathname);

      if (requestedPaths.length === 1) {
        return jsonResp({
          result: [
            {
              MyEnergyData_MarketDocument: {
                TimeSeries: [
                  // Export/production series (A01) must be skipped
                  {
                    businessType: "A01",
                    product: "8716867000030",
                    Period: [
                      {
                        resolution: "PT1H",
                        timeInterval: { start: "2024-01-01T00:00:00Z" },
                        Point: [{ position: "1", "out_Quantity.quantity": "99.9" }],
                      },
                    ],
                  },
                  // Consumption series (A04) with 1-indexed position
                  {
                    businessType: "A04",
                    product: "8716867000030",
                    Period: [
                      {
                        resolution: "PT1H",
                        timeInterval: { start: "2024-01-01T00:00:00Z" },
                        Point: [
                          { position: "1", "out_Quantity.quantity": "1.25" },
                          { position: "2", "out_Quantity.quantity": "2.5" },
                        ],
                      },
                    ],
                  },
                ],
              },
            },
          ],
        });
      }

      return jsonResp({
        result: [
          {
            MyEnergyData_MarketDocument: {
              TimeSeries: [
                {
                  businessType: "A04",
                  product: "8716867000030",
                  Period: [
                    {
                      resolution: "PT15M",
                      timeInterval: { start: "2026-01-01T00:00:00Z" },
                      Point: [
                        { position: "1", "out_Quantity.quantity": "0.3" },
                        { position: "2", "out_Quantity.quantity": "0.4" },
                        // Duplicate of PT1H point above to verify dedup
                        { position: "3", "out_Quantity.quantity": "0.5" },
                      ],
                    },
                  ],
                },
              ],
            },
          },
        ],
      });
    });

    const result = await fetchEloverblikTimeSeries(
      {
        accessToken: "jwt-token",
        meteringPointId: "571313174000000001",
        fromDate: "2024-01-01",
        toDate: "2026-12-23",
        resolution: "quarter",
      },
      { fetchFn: fetchMock },
    );

    expect(requestedPaths).toEqual([
      "/customerapi/api/meterdata/gettimeseries/2024-01-01/2025-12-01/Quarter",
      "/customerapi/api/meterdata/gettimeseries/2025-12-01/2026-12-24/Quarter",
    ]);
    expect(result.chunksFetched).toBe(2);
    expect(result.resolution).toBe("quarter");
    expect(result.points).toEqual([
      { utcMs: Date.parse("2024-01-01T00:00:00Z"), kwh: 1.25 },
      { utcMs: Date.parse("2024-01-01T01:00:00Z"), kwh: 2.5 },
      { utcMs: Date.parse("2026-01-01T00:00:00Z"), kwh: 0.3 },
      { utcMs: Date.parse("2026-01-01T00:15:00Z"), kwh: 0.4 },
      { utcMs: Date.parse("2026-01-01T00:30:00Z"), kwh: 0.5 },
    ]);
  });

  it("parses charges response cleanly including hourly MeteringPointTariffDto prices and priceId", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResp({
        result: [
          {
            result: {
              meteringPointId: "571313174000000001",
              subscriptions: [
                { priceId: "DA_C_F_01", name: "Netabonnement", price: 110, periodType: "P1M" },
              ],
              tariffs: [
                {
                  priceId: "DT_C_01",
                  name: "Nettarif C",
                  periodType: "HOUR",
                  price: 0.12,
                  prices: [
                    { position: "1", price: 0.1159 },
                    { position: "18", price: 1.0434 },
                  ],
                },
              ],
              fees: [],
            },
          },
        ],
      }),
    );

    const charges = await fetchEloverblikCharges(
      { accessToken: "tok", meteringPointId: "571313174000000001" },
      { fetchFn: fetchMock },
    );
    expect(charges).toHaveLength(1);
    expect(charges[0].subscriptions[0].priceId).toBe("DA_C_F_01");
    expect(charges[0].subscriptions[0].price).toBe(110);
    expect(charges[0].tariffs[0].price).toBe(0.12);
    expect(charges[0].tariffs[0].prices).toEqual([
      { position: 1, price: 0.1159 },
      { position: 18, price: 1.0434 },
    ]);
  });

  it("maps HTTP-200 per-item success=false errors to 422 ELOVERBLIK_ITEM_ERROR", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const fetchMock = vi.fn<typeof fetch>(async () =>
        jsonResp({
          result: [
            {
              success: false,
              errorCode: "20001",
              errorText: "Metering point not found",
            },
          ],
        }),
      );
      await expect(
        fetchEloverblikTimeSeries(
          {
            accessToken: "jwt-token",
            meteringPointId: "571313174000000001",
            fromDate: "2025-01-01",
            toDate: "2025-01-10",
            resolution: "hour",
          },
          { fetchFn: fetchMock },
        ),
      ).rejects.toMatchObject({ status: 422, code: "ELOVERBLIK_ITEM_ERROR" });
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("maps upstream timeouts to 504 and hides raw network error messages", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const timeoutFetch = vi.fn<typeof fetch>(async () => {
        const err = new Error("aborted");
        err.name = "TimeoutError";
        throw err;
      });
      await expect(
        fetchMeteringPoints("tok", { fetchFn: timeoutFetch, timeoutMs: 50 }),
      ).rejects.toMatchObject({ status: 504, code: "ELOVERBLIK_TIMEOUT" });

      const rawErrFetch = vi.fn<typeof fetch>(async () => {
        throw new Error("internal-host.secret.local ECONNREFUSED");
      });
      let caught: unknown;
      try {
        await fetchMeteringPoints("tok", { fetchFn: rawErrFetch });
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeInstanceOf(EloverblikError);
      expect((caught as EloverblikError).message).not.toContain("internal-host.secret.local");
      expect((caught as EloverblikError).message).not.toContain("ECONNREFUSED");
    } finally {
      warnSpy.mockRestore();
    }
  });
});
