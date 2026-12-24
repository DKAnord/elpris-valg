import { describe, expect, it } from "vitest";
import { resolvePeriodRate, runBacktest } from "../../src/lib/engine/backtest";
import {
  formatDkk,
  formatOre,
  getDkMonthStartUtcMs,
  getDkTimeParts,
  getElafgiftExMoms,
  getEnerginetMonthlySubscriptionExMoms,
  getEnerginetTariffExMoms,
  getGridTariffExMoms,
  getGridTariffPreset,
  GRID_TARIFF_PRESETS,
  getHoursInDkMonth,
  isPeakHour,
  isWinterMonth,
  withVat,
} from "../../src/lib/engine/dk-rates";
import type {
  ConsumptionDataset,
  FixedContractConfig,
  PricePeriod,
  SpotPriceSeries,
  VariableContractConfig,
} from "../../src/types/domain";

const HOUR_MS = 3_600_000;

function makeHourlySeries(
  startUtcMs: number,
  hours: number,
  kwhFn: (idx: number, utcMs: number) => number,
  spotFn: (idx: number, utcMs: number) => number,
  area: "DK1" | "DK2" = "DK1",
): { dataset: ConsumptionDataset; spotSeries: SpotPriceSeries } {
  const points = [];
  const spotPoints: Array<[number, number]> = [];
  for (let i = 0; i < hours; i++) {
    const ts = startUtcMs + i * HOUR_MS;
    points.push({ utcMs: ts, kwh: kwhFn(i, ts) });
    spotPoints.push([ts, spotFn(i, ts)]);
  }
  const toUtcMs = startUtcMs + (hours - 1) * HOUR_MS;
  return {
    dataset: {
      id: "test-hourly",
      label: "Test hourly",
      source: "demo",
      priceArea: area,
      points,
      resolution: "hour",
      fromUtcMs: startUtcMs,
      toUtcMs,
      quality: {
        totalPoints: hours,
        coveredDays: Math.ceil(hours / 24),
        expectedHours: hours,
        coveragePct: 100,
        gapCount: 0,
        productionKwhExcluded: 0,
        resolution: "hour",
      },
    },
    spotSeries: {
      area,
      fromUtcMs: startUtcMs,
      toUtcMs,
      resolution: "hour",
      points: spotPoints,
      sourceStats: {
        elspotPoints: hours,
        dayAheadPoints: 0,
        chunksCached: 0,
        chunksFetched: 1,
        fetchedAtIso: "2026-12-23T00:00:00Z",
      },
    },
  };
}

describe("dk-rates", () => {
  it("exposes all 9 Danish grid tariff presets and resolves fallbacks", () => {
    expect(GRID_TARIFF_PRESETS).toHaveLength(9);
    const ids = GRID_TARIFF_PRESETS.map((p) => p.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        "avg_dk1",
        "avg_dk2",
        "radius",
        "n1",
        "konstant",
        "cerius",
        "trefor",
        "vores_elnet",
        "dinel",
      ]),
    );
    const radius = getGridTariffPreset("radius");
    expect(radius.area).toBe("DK2");
    expect(getGridTariffExMoms(radius, 1, 3)).toBe(radius.winter.low);
    expect(getGridTariffExMoms(radius, 1, 10)).toBe(radius.winter.high);
    expect(getGridTariffExMoms(radius, 1, 18)).toBe(radius.winter.peak);
    expect(getGridTariffExMoms(radius, 7, 18)).toBe(radius.summer.peak);
    expect(isPeakHour(16)).toBe(false);
    expect(isPeakHour(17)).toBe(true);
    expect(isPeakHour(20)).toBe(true);
    expect(isPeakHour(21)).toBe(false);
    expect(isWinterMonth(3)).toBe(true);
    expect(isWinterMonth(4)).toBe(false);
    expect(isWinterMonth(9)).toBe(false);
    expect(isWinterMonth(10)).toBe(true);
  });

  it("models Danish elafgift step-down 2024 -> 2025 -> 2026 -> 2028", () => {
    expect(getElafgiftExMoms(Date.UTC(2024, 5, 15, 12))).toBe(0.761);
    expect(getElafgiftExMoms(Date.UTC(2025, 5, 15, 12))).toBe(0.72);
    expect(getElafgiftExMoms(Date.UTC(2026, 0, 1, 0))).toBe(0.008);
    expect(getElafgiftExMoms(Date.UTC(2027, 6, 1, 12))).toBe(0.008);
    expect(getElafgiftExMoms(Date.UTC(2027, 6, 1, 12), true)).toBe(0.72);
    expect(getElafgiftExMoms(Date.UTC(2028, 0, 1, 0))).toBe(0.72);
    // Energinet tariff schedule per year (ex. moms): 2024=0.125, 2025=0.135, 2026=0.115, 2027+=0.105
    expect(getEnerginetTariffExMoms(Date.UTC(2024, 5, 15, 12))).toBe(0.125);
    expect(getEnerginetTariffExMoms(Date.UTC(2025, 5, 15, 12))).toBe(0.135);
    expect(getEnerginetTariffExMoms(Date.UTC(2026, 5, 15, 12))).toBe(0.115);
    expect(getEnerginetTariffExMoms(Date.UTC(2027, 5, 15, 12))).toBe(0.105);
  });

  it("handles Europe/Copenhagen spring-forward and fall-back DST transitions accurately", () => {
    // 2026 spring forward: last Sunday of March is 2026-03-29 at 01:00 UTC (02:00 CET -> 03:00 CEST)
    const beforeSpring = getDkTimeParts(Date.UTC(2026, 2, 29, 0, 0));
    const atSpring = getDkTimeParts(Date.UTC(2026, 2, 29, 1, 0));
    expect(beforeSpring.hour).toBe(1);
    expect(atSpring.hour).toBe(3);
    expect(atSpring.monthKey).toBe("2026-03");
    expect(atSpring.weekday).toBe(0); // Sunday

    // 2026 fall back: last Sunday of October is 2026-10-25 at 01:00 UTC (03:00 CEST -> 02:00 CET)
    const beforeFall = getDkTimeParts(Date.UTC(2026, 9, 25, 0, 0));
    const atFall = getDkTimeParts(Date.UTC(2026, 9, 25, 1, 0));
    const afterFall = getDkTimeParts(Date.UTC(2026, 9, 25, 2, 0));
    expect(beforeFall.hour).toBe(2);
    expect(atFall.hour).toBe(2);
    expect(afterFall.hour).toBe(3);

    // Midnight quirk check (00:00 DK time, never 24)
    const midnightWinter = getDkTimeParts(Date.UTC(2026, 0, 14, 23, 0));
    expect(midnightWinter.hour).toBe(0);
    expect(midnightWinter.day).toBe(15);

    // New Year boundary in DK time (23:00 UTC on Dec 31 2025 = 00:00 CET Jan 1 2026!)
    const nyBoundary = Date.UTC(2025, 11, 31, 23, 0);
    expect(getDkTimeParts(nyBoundary).monthKey).toBe("2026-01");
    expect(getElafgiftExMoms(nyBoundary)).toBe(0.008);

    // Real DST month hour counts
    expect(getHoursInDkMonth(2026, 3)).toBe(743); // 31*24 - 1
    expect(getHoursInDkMonth(2026, 10)).toBe(745); // 31*24 + 1
    expect(getHoursInDkMonth(2024, 2)).toBe(696); // leap year 29*24
  });

  it("formats Danish DKK, øre/kWh, and VAT conversions", () => {
    expect(withVat(0.72, "excl")).toBe(0.72);
    expect(withVat(0.72, "incl")).toBeCloseTo(0.9, 6);
    expect(formatDkk(1000, "excl")).toBe("1.000\u00a0kr.");
    expect(formatDkk(1000, "incl")).toBe("1.250\u00a0kr.");
    expect(formatDkk(-0, "excl")).toBe("0\u00a0kr.");
    expect(formatDkk(-0.001, "excl", 2)).toBe("0,00\u00a0kr.");
    expect(formatDkk(-25, "excl")).toBe("\u221225\u00a0kr.");
    expect(formatDkk(-25, "incl", 2)).toBe("\u221231,25\u00a0kr.");
    expect(formatOre(0.72, "incl")).toBe("90,0\u00a0øre/kWh");
    expect(formatOre(0.008, "incl")).toBe("1,0\u00a0øre/kWh");
    expect(formatOre(-0.05, "excl", 1)).toBe("\u22125,0\u00a0øre/kWh");
    expect(formatOre(-0.00001, "excl", 1)).toBe("0,0\u00a0øre/kWh");
    // Energinet TSO - System Abonnement (charge code 41004, ex. moms)
    expect(getEnerginetMonthlySubscriptionExMoms(Date.UTC(2025, 5, 15, 12))).toBe(15.17);
    expect(getEnerginetMonthlySubscriptionExMoms(Date.UTC(2026, 5, 15, 12))).toBe(15.58);
    expect(getEnerginetMonthlySubscriptionExMoms(Date.UTC(2027, 5, 15, 12))).toBe(15.83);
  });
});

describe("resolvePeriodRate", () => {
  const periods: PricePeriod[] = [
    {
      amountDkkExMoms: 0.9,
      fromUtcMs: Date.UTC(2025, 0, 1),
      toUtcMs: Date.UTC(2026, 0, 1),
    },
    {
      amountDkkExMoms: 0.85,
      region: "DK1",
      fromUtcMs: Date.UTC(2025, 0, 1),
      toUtcMs: Date.UTC(2026, 0, 1),
    },
    {
      amountDkkExMoms: 0.95,
      region: "DK2",
      fromUtcMs: Date.UTC(2025, 6, 1),
      toUtcMs: Date.UTC(2026, 0, 1),
    },
  ];

  it("prefers exact region over global and falls back outside bounds", () => {
    expect(resolvePeriodRate(periods, Date.UTC(2025, 2, 1), "DK1", 1.2)).toBe(0.85);
    expect(resolvePeriodRate(periods, Date.UTC(2025, 2, 1), "DK2", 1.2)).toBe(0.9);
    expect(resolvePeriodRate(periods, Date.UTC(2025, 8, 1), "DK2", 1.2)).toBe(0.95);
    expect(resolvePeriodRate(periods, Date.UTC(2024, 5, 1), "DK1", 1.2)).toBe(1.2);
    expect(resolvePeriodRate(periods, Date.UTC(2026, 0, 1), "DK1", 1.2)).toBe(1.2);
  });
});

describe("runBacktest", () => {
  const baseVar: VariableContractConfig = {
    mode: "custom",
    surchargeDkkExMoms: 0.05,
    subscriptionMonthlyDkkExMoms: 29,
    label: "Variabel",
  };
  const baseFix: FixedContractConfig = {
    mode: "custom",
    fixedPriceDkkExMoms: 0.75,
    subscriptionMonthlyDkkExMoms: 39,
    label: "Fast",
    useHistoricalPeriods: false,
  };

  it("keeps grid, energinet, and elafgift strictly equal on both sides (apples-to-apples)", () => {
    // Full year 2025 (8760 hours) starting 2024-12-31T23:00Z (2025-01-01 00:00 CET)
    const startUtc = Date.UTC(2024, 11, 31, 23, 0);
    const { dataset, spotSeries } = makeHourlySeries(
      startUtc,
      8760,
      (i) => 0.4 + (i % 24 >= 17 && i % 24 <= 20 ? 0.5 : 0.1),
      (i) => 0.45 + 0.25 * Math.sin((i % 24) / 24 * Math.PI * 2),
      "DK1",
    );

    const result = runBacktest({
      dataset,
      spotSeries,
      variableContract: baseVar,
      fixedContract: baseFix,
      gridOperatorId: "n1",
    });

    const nonEnergy = result.gridExMoms + result.energinetExMoms + result.elafgiftExMoms;
    expect(result.variableFullExMoms - result.variableEnergyExMoms).toBeCloseTo(nonEnergy, 8);
    expect(result.fixedFullExMoms - result.fixedEnergyExMoms).toBeCloseTo(nonEnergy, 8);
    expect(result.fixedFullExMoms - result.variableFullExMoms).toBeCloseTo(result.diffExMoms, 8);
    expect(result.monthsCount).toBeCloseTo(12, 6);
    expect(result.monthly).toHaveLength(12);
    expect(result.diurnal).toHaveLength(24);
    expect(result.seasons).toHaveLength(2);
    expect(result.lockIn6m).toHaveLength(7);
    expect(result.lockIn12m).toHaveLength(1);
    expect(result.monthly[11].cumulativeDiffExMoms).toBeCloseTo(result.diffExMoms, 6);
    expect(
      result.diurnal.reduce((s, d) => s + d.variableCostExMoms, 0),
    ).toBeCloseTo(result.variableEnergyExMoms, 6);
    expect(
      result.diurnal.reduce((s, d) => s + d.fixedCostExMoms, 0),
    ).toBeCloseTo(result.fixedEnergyExMoms, 6);
  });

  it("satisfies break-even fixed price zero-delta identity even with different subscriptions", () => {
    const startUtc = Date.UTC(2025, 0, 1, 0, 0);
    const { dataset, spotSeries } = makeHourlySeries(
      startUtc,
      744,
      (i) => 0.3 + (i % 6) * 0.1,
      (i) => 0.4 + (i % 12) * 0.05,
    );

    const firstPass = runBacktest({
      dataset,
      spotSeries,
      variableContract: { ...baseVar, surchargeDkkExMoms: 0.08, subscriptionMonthlyDkkExMoms: 19 },
      fixedContract: { ...baseFix, fixedPriceDkkExMoms: 0.99, subscriptionMonthlyDkkExMoms: 49 },
      gridOperatorId: "avg_dk1",
    });

    const breakEvenPass = runBacktest({
      dataset,
      spotSeries,
      variableContract: { ...baseVar, surchargeDkkExMoms: 0.08, subscriptionMonthlyDkkExMoms: 19 },
      fixedContract: {
        ...baseFix,
        fixedPriceDkkExMoms: firstPass.breakEvenFixedPriceExMoms,
        subscriptionMonthlyDkkExMoms: 49,
      },
      gridOperatorId: "avg_dk1",
    });

    expect(Math.abs(breakEvenPass.diffExMoms)).toBeLessThan(0.01);
    expect(breakEvenPass.winner).toBe("tie");
  });

  it("matches hourly consumption to 15-minute spot averages and quarter consumption to hourly spot", () => {
    const startUtc = Date.UTC(2025, 9, 1, 0, 0); // Oct 1 2025
    const hourlyDataset: ConsumptionDataset = {
      id: "h1",
      label: "Hourly",
      source: "upload",
      priceArea: "DK1",
      resolution: "hour",
      fromUtcMs: startUtc,
      toUtcMs: startUtc + HOUR_MS,
      points: [
        { utcMs: startUtc, kwh: 2 },
        { utcMs: startUtc + HOUR_MS, kwh: 4 },
      ],
      quality: {
        totalPoints: 2,
        coveredDays: 1,
        expectedHours: 2,
        coveragePct: 100,
        gapCount: 0,
        productionKwhExcluded: 0,
        resolution: "hour",
      },
    };
    const quarterSpot: SpotPriceSeries = {
      area: "DK1",
      resolution: "quarter",
      fromUtcMs: startUtc,
      toUtcMs: startUtc + 2 * HOUR_MS - 900_000,
      points: [
        [startUtc, 0.2],
        [startUtc + 900_000, 0.4],
        [startUtc + 1_800_000, 0.6],
        [startUtc + 2_700_000, 0.8], // avg = 0.50
        [startUtc + HOUR_MS, 1.0],
        [startUtc + HOUR_MS + 900_000, 1.0],
        [startUtc + HOUR_MS + 1_800_000, 1.0],
        [startUtc + HOUR_MS + 2_700_000, 1.0], // avg = 1.00
      ],
      sourceStats: {
        elspotPoints: 0,
        dayAheadPoints: 8,
        chunksCached: 0,
        chunksFetched: 1,
        fetchedAtIso: "2026-12-23T00:00:00Z",
      },
    };

    const resHourly = runBacktest({
      dataset: hourlyDataset,
      spotSeries: quarterSpot,
      variableContract: { ...baseVar, surchargeDkkExMoms: 0, subscriptionMonthlyDkkExMoms: 0 },
      fixedContract: { ...baseFix, fixedPriceDkkExMoms: 1.0, subscriptionMonthlyDkkExMoms: 0 },
      gridOperatorId: "avg_dk1",
    });

    expect(resHourly.matchedPoints).toBe(2);
    // unweighted = (0.5 + 1.0) / 2 = 0.75
    expect(resHourly.unweightedAvgSpotExMoms).toBeCloseTo(0.75, 6);
    // weighted = (2*0.5 + 4*1.0) / 6 = 5/6 = 0.833333
    expect(resHourly.weightedAvgSpotExMoms).toBeCloseTo(5 / 6, 6);
    expect(resHourly.captureRatioPct).toBeCloseTo(((5 / 6) / 0.75) * 100, 5);
    expect(resHourly.variableEnergyExMoms).toBeCloseTo(5, 6);

    // Reverse: quarter consumption against hourly spot
    const quarterDataset: ConsumptionDataset = {
      ...hourlyDataset,
      resolution: "quarter",
      points: [
        { utcMs: startUtc, kwh: 0.5 },
        { utcMs: startUtc + 900_000, kwh: 0.5 },
        { utcMs: startUtc + 1_800_000, kwh: 0.5 },
        { utcMs: startUtc + 2_700_000, kwh: 0.5 },
      ],
      toUtcMs: startUtc + 2_700_000,
    };
    const hourlySpot: SpotPriceSeries = {
      ...quarterSpot,
      resolution: "hour",
      points: [[startUtc, 0.6]],
    };
    const resQuarter = runBacktest({
      dataset: quarterDataset,
      spotSeries: hourlySpot,
      variableContract: { ...baseVar, surchargeDkkExMoms: 0, subscriptionMonthlyDkkExMoms: 0 },
      fixedContract: { ...baseFix, fixedPriceDkkExMoms: 1.0, subscriptionMonthlyDkkExMoms: 0 },
      gridOperatorId: "avg_dk1",
    });
    expect(resQuarter.matchedPoints).toBe(4);
    expect(resQuarter.totalKwh).toBeCloseTo(2, 6);
    expect(resQuarter.variableEnergyExMoms).toBeCloseTo(1.2, 6);
    expect(resQuarter.captureRatioPct).toBeCloseTo(100, 6);
  });

  it("warns when rolling historical fixed product periods fall back to current fixed price", () => {
    const startUtc = Date.UTC(2025, 0, 1, 0, 0);
    const { dataset, spotSeries } = makeHourlySeries(
      startUtc,
      48,
      () => 1,
      () => 0.5,
    );
    const result = runBacktest({
      dataset,
      spotSeries,
      variableContract: baseVar,
      fixedContract: {
        ...baseFix,
        mode: "product",
        useHistoricalPeriods: true,
        fixedPriceDkkExMoms: 0.88,
        product: {
          id: "fix-rolling",
          company: "Test",
          name: "Kvartals Fast Test",
          productType: "fixed",
          rateLockType: "quarterly",
          fixedPriceKind: "period",
          subscriptionMonthlyDkkExMoms: 39,
          surchargePeriods: [],
          fixedPricePeriods: [
            {
              amountDkkExMoms: 0.7,
              fromUtcMs: startUtc,
              toUtcMs: startUtc + 24 * HOUR_MS,
            },
          ],
          bindingMonths: 0,
          source: "curated",
        },
      },
      gridOperatorId: "avg_dk1",
    });

    expect(result.fixedPriceSource).toBe("periods");
    expect(result.fixedLockMonths).toBeNull();
    const fallbackWarning = result.warnings.find((w) => w.includes("50\u00a0%")) ?? "";
    expect(fallbackWarning).toContain("50\u00a0%");
    expect(fallbackWarning).not.toContain("ekskl. moms");
    expect(result.fixedEnergyExMoms - 39 * (48 / 744)).toBeCloseTo(
      24 * 0.7 + 24 * 0.88,
      4,
    );
  });

  it("locks window-start fixed rate across period changes for signup-locked products and lockIn windows", () => {
    const points: Array<{ utcMs: number; kwh: number }> = [];
    const spotPoints: Array<[number, number]> = [];
    // 12 months in 2025 (hourly, 1 kWh/h), Q1-Q4 fixed period prices rising every quarter.
    const startUtc = Date.UTC(2024, 11, 31, 23, 0); // 2025-01-01 00:00 CET
    const endUtc = Date.UTC(2025, 11, 31, 22, 0); // 2025-12-31 23:00 CET
    for (let ts = startUtc; ts <= endUtc; ts += HOUR_MS) {
      points.push({ utcMs: ts, kwh: 1 });
      spotPoints.push([ts, 0.5]);
    }
    const dataset: ConsumptionDataset = {
      id: "lock-test",
      label: "Lock test",
      source: "demo",
      priceArea: "DK1",
      resolution: "hour",
      fromUtcMs: startUtc,
      toUtcMs: endUtc,
      points,
      quality: {
        totalPoints: points.length,
        coveredDays: 365,
        expectedHours: points.length,
        coveragePct: 100,
        gapCount: 0,
        productionKwhExcluded: 0,
        resolution: "hour",
      },
    };
    const spotSeries: SpotPriceSeries = {
      area: "DK1",
      resolution: "hour",
      fromUtcMs: startUtc,
      toUtcMs: endUtc,
      points: spotPoints,
      sourceStats: {
        elspotPoints: points.length,
        dayAheadPoints: 0,
        chunksCached: 0,
        chunksFetched: 1,
        fetchedAtIso: "2026-12-23T00:00:00Z",
      },
    };

    const result = runBacktest({
      dataset,
      spotSeries,
      variableContract: { ...baseVar, subscriptionMonthlyDkkExMoms: 0 },
      fixedContract: {
        ...baseFix,
        mode: "product",
        useHistoricalPeriods: true,
        subscriptionMonthlyDkkExMoms: 0,
        fixedPriceDkkExMoms: 1.5,
        product: {
          id: "fix-locked-12",
          company: "Test",
          name: "Fastpris 12 mdr.",
          productType: "fixed",
          rateLockType: "fixed_term",
          fixedPriceKind: "signup",
          fixedTermMonths: 12,
          subscriptionMonthlyDkkExMoms: 0,
          surchargePeriods: [],
          fixedPricePeriods: [
            { amountDkkExMoms: 0.8, fromUtcMs: startUtc, toUtcMs: Date.UTC(2025, 2, 31, 22, 0) },
            { amountDkkExMoms: 1.0, fromUtcMs: Date.UTC(2025, 2, 31, 22, 0), toUtcMs: Date.UTC(2025, 5, 30, 22, 0) },
            { amountDkkExMoms: 1.2, fromUtcMs: Date.UTC(2025, 5, 30, 22, 0), toUtcMs: Date.UTC(2025, 8, 30, 22, 0) },
            { amountDkkExMoms: 1.4, fromUtcMs: Date.UTC(2025, 8, 30, 22, 0), toUtcMs: endUtc + HOUR_MS },
          ],
          bindingMonths: 6,
          source: "curated",
        },
      },
      gridOperatorId: "avg_dk1",
    });

    expect(result.fixedPriceSource).toBe("periods");
    expect(result.fixedLockMonths).toBe(12);
    // Entire 12m window uses the signup rate 0.80 (not quarterly 0.8/1.0/1.2/1.4).
    expect(result.fixedEffectiveAvgRateExMoms).toBeCloseTo(0.8, 6);
    expect(result.fixedEnergyExMoms).toBeCloseTo(points.length * 0.8, 4);
    expect(result.lockIn12m).toHaveLength(1);
    expect(result.lockIn12m[0].lockedFixedRateExMoms).toBe(0.8);
    expect(result.lockIn12m[0].fixedEnergyExMoms).toBeCloseTo(points.length * 0.8, 4);
    // 6-month window starting July pays Q3 rate (1.2) for all 6 months (not Q3+Q4 blend).
    const jul6m = result.lockIn6m.find((w) => w.startMonth === "2025-07");
    expect(jul6m?.lockedFixedRateExMoms).toBe(1.2);
    expect(jul6m?.fixedEnergyExMoms).toBeCloseTo(jul6m!.kwh * 1.2, 4);
  });

  it("uses verified 2026 ex-moms grid tariff presets without double VAT and exposes tie threshold", async () => {
    const { getGridTariffPreset, getTieThresholdDkk, TIE_THRESHOLD_DKK_EX_MOMS } =
      await import("../../src/lib/engine/dk-rates");
    const radius = getGridTariffPreset("radius");
    const n1 = getGridTariffPreset("n1");
    expect(radius.winter.low).toBeCloseTo(0.1062, 4);
    expect(radius.winter.high).toBeCloseTo(0.3185, 4);
    expect(radius.winter.peak).toBeCloseTo(0.9556, 4);
    expect(n1.winter.low).toBeCloseTo(0.0879, 4);
    expect(n1.winter.high).toBeCloseTo(0.2636, 4);
    expect(n1.winter.peak).toBeCloseTo(0.7907, 4);
    expect(getTieThresholdDkk("excl")).toBe(TIE_THRESHOLD_DKK_EX_MOMS);
    expect(getTieThresholdDkk("incl")).toBeCloseTo(TIE_THRESHOLD_DKK_EX_MOMS * 1.25, 6);
  });

  it("reflects 2024 -> 2025 -> 2026 elafgift drop across multi-year monthly rows", () => {
    const startUtc = Date.UTC(2024, 11, 31, 0, 0); // 2024-12-31 01:00 CET
    const points = [];
    const spotPoints: Array<[number, number]> = [];
    // Include Dec 2024, Jan 2025, and Jan 2026 samples
    const stamps = [
      Date.UTC(2024, 11, 15, 12, 0),
      Date.UTC(2025, 0, 15, 12, 0),
      Date.UTC(2026, 0, 15, 12, 0),
    ];
    for (const ts of stamps) {
      points.push({ utcMs: ts, kwh: 10 });
      spotPoints.push([ts, 0.5]);
    }
    const dataset: ConsumptionDataset = {
      id: "tax-test",
      label: "Tax test",
      source: "demo",
      priceArea: "DK1",
      resolution: "hour",
      fromUtcMs: Math.min(startUtc, stamps[0]),
      toUtcMs: stamps[2],
      points,
      quality: {
        totalPoints: 3,
        coveredDays: 3,
        expectedHours: 3,
        coveragePct: 100,
        gapCount: 0,
        productionKwhExcluded: 0,
        resolution: "hour",
      },
    };
    const spotSeries: SpotPriceSeries = {
      area: "DK1",
      resolution: "hour",
      fromUtcMs: stamps[0],
      toUtcMs: stamps[2],
      points: spotPoints,
      sourceStats: {
        elspotPoints: 2,
        dayAheadPoints: 1,
        chunksCached: 0,
        chunksFetched: 1,
        fetchedAtIso: "2026-12-23T00:00:00Z",
      },
    };
    const result = runBacktest({
      dataset,
      spotSeries,
      variableContract: baseVar,
      fixedContract: baseFix,
      gridOperatorId: "avg_dk1",
    });

    expect(result.monthly.map((m) => m.elafgiftExMoms)).toEqual([
      0.761,
      0.72,
      0.008,
    ]);
    expect(result.elafgiftExMoms).toBeCloseTo(10 * (0.761 + 0.72 + 0.008), 6);
  });

  it("re-signs shorter fixedLockMonths segments inside longer lockIn12m windows", () => {
    const startUtc = getDkMonthStartUtcMs(2025, 1);
    const h2StartUtc = getDkMonthStartUtcMs(2025, 7);
    const endExclUtc = getDkMonthStartUtcMs(2026, 7);
    const points: Array<{ utcMs: number; kwh: number }> = [];
    const spotPoints: Array<[number, number]> = [];
    let h1Kwh = 0;
    let h2Kwh = 0;
    for (let ts = startUtc; ts < endExclUtc; ts += HOUR_MS) {
      points.push({ utcMs: ts, kwh: 1 });
      spotPoints.push([ts, 0.5]);
      if (ts < h2StartUtc) {
        h1Kwh += 1;
      } else if (ts < getDkMonthStartUtcMs(2026, 1)) {
        h2Kwh += 1;
      }
    }
    const endUtc = endExclUtc - HOUR_MS;
    const dataset: ConsumptionDataset = {
      id: "lock-6m-test",
      label: "6m lock test",
      source: "demo",
      priceArea: "DK1",
      resolution: "hour",
      fromUtcMs: startUtc,
      toUtcMs: endUtc,
      points,
      quality: {
        totalPoints: points.length,
        coveredDays: Math.round(points.length / 24),
        expectedHours: points.length,
        coveragePct: 100,
        gapCount: 0,
        productionKwhExcluded: 0,
        resolution: "hour",
      },
    };
    const spotSeries: SpotPriceSeries = {
      area: "DK1",
      resolution: "hour",
      fromUtcMs: startUtc,
      toUtcMs: endUtc,
      points: spotPoints,
      sourceStats: {
        elspotPoints: points.length,
        dayAheadPoints: 0,
        chunksCached: 0,
        chunksFetched: 1,
        fetchedAtIso: "2026-12-23T00:00:00Z",
      },
    };

    const result = runBacktest({
      dataset,
      spotSeries,
      variableContract: { ...baseVar, subscriptionMonthlyDkkExMoms: 0 },
      fixedContract: {
        ...baseFix,
        mode: "product",
        useHistoricalPeriods: true,
        subscriptionMonthlyDkkExMoms: 0,
        fixedPriceDkkExMoms: 1.5,
        product: {
          id: "prod-6m-lock",
          company: "Test",
          name: "Fastpris 6 mdr.",
          productType: "fixed",
          rateLockType: "fixed_term",
          fixedPriceKind: "signup",
          fixedTermMonths: 6,
          bindingMonths: 24,
          subscriptionMonthlyDkkExMoms: 0,
          surchargePeriods: [],
          fixedPricePeriods: [
            { amountDkkExMoms: 1.0, fromUtcMs: startUtc, toUtcMs: h2StartUtc },
            { amountDkkExMoms: 2.0, fromUtcMs: h2StartUtc, toUtcMs: getDkMonthStartUtcMs(2026, 1) },
            { amountDkkExMoms: 1.5, fromUtcMs: getDkMonthStartUtcMs(2026, 1), toUtcMs: endExclUtc },
          ],
          source: "curated",
        },
      },
      gridOperatorId: "avg_dk1",
    });

    expect(result.fixedLockMonths).toBe(6);
    const w2025 = result.lockIn12m.find((w) => w.startMonth === "2025-01");
    expect(w2025).toBeDefined();
    expect(w2025!.lockedFixedRateExMoms).toBe(1.0);
    // Months 1-6 at 1.00 kr/kWh, re-signed at month 7 (2025-07) at 2.00 kr/kWh.
    expect(w2025!.fixedEnergyExMoms).toBeCloseTo(h1Kwh * 1.0 + h2Kwh * 2.0, 4);
  });

  it("marks captureRatioValid false on negative, near-zero, or zero-kWh backtests", () => {
    const startUtc = Date.UTC(2025, 4, 1, 0, 0);
    const { dataset, spotSeries } = makeHourlySeries(
      startUtc,
      24 * 30,
      (_i, ts) => {
        const h = getDkTimeParts(ts).hour;
        return h >= 10 && h <= 15 ? 5.0 : 0.2;
      },
      (_i, ts) => {
        const h = getDkTimeParts(ts).hour;
        return h >= 10 && h <= 15 ? -0.4 : -0.1;
      },
    );

    const negRes = runBacktest({
      dataset,
      spotSeries,
      variableContract: { ...baseVar, surchargeDkkExMoms: 0, subscriptionMonthlyDkkExMoms: 0 },
      fixedContract: { ...baseFix, subscriptionMonthlyDkkExMoms: 0 },
      gridOperatorId: "avg_dk1",
    });
    expect(negRes.unweightedAvgSpotExMoms).toBeLessThan(0);
    expect(negRes.weightedAvgSpotExMoms).toBeLessThan(negRes.unweightedAvgSpotExMoms);
    expect(negRes.captureRatioValid).toBe(false);
    expect(negRes.captureRatioPct).toBe(100);

    const nearZeroSpot: SpotPriceSeries = {
      ...spotSeries,
      points: spotSeries.points.map(([ts]) => [ts, 0.005]),
    };
    const nearZeroRes = runBacktest({
      dataset,
      spotSeries: nearZeroSpot,
      variableContract: baseVar,
      fixedContract: baseFix,
      gridOperatorId: "avg_dk1",
    });
    expect(nearZeroRes.captureRatioValid).toBe(false);

    const zeroKwhDataset: ConsumptionDataset = {
      ...dataset,
      points: dataset.points.map((pt) => ({ ...pt, kwh: 0 })),
    };
    const posSpot: SpotPriceSeries = {
      ...spotSeries,
      points: spotSeries.points.map(([ts]) => [ts, 0.6]),
    };
    const zeroKwhRes = runBacktest({
      dataset: zeroKwhDataset,
      spotSeries: posSpot,
      variableContract: baseVar,
      fixedContract: baseFix,
      gridOperatorId: "avg_dk1",
    });
    expect(zeroKwhRes.captureRatioValid).toBe(false);
    expect(zeroKwhRes.breakEvenFixedPriceExMoms).toBe(0);
  });

  it("never rounds partial spot coverage up to 100 %", () => {
    const total = 26_328;
    const matched = 26_304;
    const startUtc = Date.UTC(2023, 0, 1, 0, 0);
    const { dataset, spotSeries } = makeHourlySeries(
      startUtc,
      total,
      () => 0.5,
      () => 0.6,
    );
    const partialSpot: SpotPriceSeries = {
      ...spotSeries,
      points: spotSeries.points.slice(0, matched),
    };
    const result = runBacktest({
      dataset,
      spotSeries: partialSpot,
      variableContract: baseVar,
      fixedContract: baseFix,
      gridOperatorId: "avg_dk1",
    });
    expect(result.matchedPoints).toBe(matched);
    expect(result.totalConsumptionPoints).toBe(total);
    const partialWarning = result.warnings.find((w) => w.startsWith("Delvis dækning:")) ?? "";
    expect(partialWarning).toContain("99,9\u00a0%");
    expect(partialWarning).not.toContain("(100\u00a0%)");
  });
});
