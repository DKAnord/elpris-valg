import { describe, expect, it } from "vitest";
import { computeRegimeAwareAnchor } from "../../src/lib/engine/anchor";
import { generateDemoDataset } from "../../src/lib/engine/demo-profiles";
import { runForecast } from "../../src/lib/engine/forecast";
import { formatDkkDa, formatOreDa } from "../../src/lib/engine/forecast-helpers";
import type {
  FixedContractConfig,
  ForecastInput,
  SpotPriceSeries,
  VariableContractConfig,
  WhatIfModifiers,
} from "../../src/types/domain";

const HOUR_MS = 3_600_000;

const NO_MODIFIERS: WhatIfModifiers = {
  evSmartNight: false,
  evEveningUncontrolled: false,
  heatPump: false,
  solarBattery: false,
  elafgift2028: false,
};

const VAR_CONTRACT: VariableContractConfig = {
  mode: "custom",
  surchargeDkkExMoms: 0.04,
  subscriptionMonthlyDkkExMoms: 29,
  label: "Spot",
};

const FIX_CONTRACT: FixedContractConfig = {
  mode: "custom",
  fixedPriceDkkExMoms: 0.76,
  subscriptionMonthlyDkkExMoms: 39,
  label: "Fast",
  useHistoricalPeriods: false,
};

function makeSyntheticSpot(
  fromUtcMs: number,
  hours: number,
  area: "DK1" | "DK2" = "DK1",
): SpotPriceSeries {
  const points: Array<[number, number]> = [];
  for (let i = 0; i < hours; i++) {
    const ts = fromUtcMs + i * HOUR_MS;
    const d = new Date(ts);
    const month = d.getUTCMonth(); // 0..11
    const hour = d.getUTCHours();
    const winterBoost = month >= 9 || month <= 2 ? 1.2 : 0.85;
    const eveningPeak = hour >= 17 && hour <= 20 ? 1.45 : hour <= 5 ? 0.68 : 0.96;
    const wave = 1 + 0.25 * Math.sin(i / (24 * 45));
    const price = Math.max(0.05, 0.55 * winterBoost * eveningPeak * wave);
    points.push([ts, price]);
  }
  return {
    area,
    resolution: "hour",
    fromUtcMs,
    toUtcMs: fromUtcMs + (hours - 1) * HOUR_MS,
    points,
    sourceStats: {
      elspotPoints: hours,
      dayAheadPoints: 0,
      chunksCached: 0,
      chunksFetched: 1,
      fetchedAtIso: "2026-12-23T00:00:00Z",
    },
  };
}

function buildBaseInput(): ForecastInput {
  // End in Dec 2026 so 12-month forecast covers all of 2027 (0.008 elafgift vs 0.720 override).
  const fromUtcMs = Date.UTC(2025, 0, 1, 0, 0);
  const toUtcMs = Date.UTC(2026, 11, 31, 22, 0);
  const hours = Math.floor((toUtcMs - fromUtcMs) / HOUR_MS) + 1;
  return {
    dataset: generateDemoDataset("parcelhus", "DK1", fromUtcMs, toUtcMs),
    spotSeries: makeSyntheticSpot(fromUtcMs, hours, "DK1"),
    variableContract: VAR_CONTRACT,
    fixedContract: FIX_CONTRACT,
    gridOperatorId: "avg_dk1",
    horizonMonths: 12,
    expectedSpotAnchorDkkExMoms: 0.55,
    riskProfile: "balanced",
    modifiers: { ...NO_MODIFIERS },
  };
}

describe("runForecast", () => {
  it("is strictly deterministic across repeated invocations", () => {
    const input = buildBaseInput();
    const r1 = runForecast(input);
    const r2 = runForecast(input);
    expect(r1).toEqual(r2);
  });

  it("enforces P10 <= P50 <= P90 monotonicity and stress2022 > P90", () => {
    const result = runForecast(buildBaseInput());
    expect(result.scenarios.map((s) => s.id)).toEqual([
      "p10",
      "p50",
      "p90",
      "stress2022",
    ]);

    const [p10, p50, p90, stress] = result.scenarios;
    expect(p10.variableEnergyExMoms).toBeLessThanOrEqual(p50.variableEnergyExMoms);
    expect(p50.variableEnergyExMoms).toBeLessThanOrEqual(p90.variableEnergyExMoms);
    expect(stress.variableEnergyExMoms).toBeGreaterThan(p90.variableEnergyExMoms);
    expect(stress.variableFullExMoms).toBeGreaterThan(p90.variableFullExMoms);

    expect(result.monthlyBands).toHaveLength(12);
    for (const band of result.monthlyBands) {
      expect(band.p10VarExMoms).toBeLessThanOrEqual(band.p50VarExMoms);
      expect(band.p50VarExMoms).toBeLessThanOrEqual(band.p90VarExMoms);
    }
    // 2022 stress uses real 2022/2021 monthly multiples (not forced > P90 every month):
    // full-horizon total and peak crisis month (August) clearly exceed P90.
    expect(result.stress2022Basis).toBe("historical_2022_multiples");
    const augBand = result.monthlyBands.find((b) => b.monthKey.endsWith("-08"));
    expect(augBand?.stress2022VarExMoms).toBeGreaterThan(augBand?.p90VarExMoms ?? 0);

    // Apples-to-apples grid + tax equality across all 4 scenarios
    expect(p10.gridAndTaxExMoms).toBeCloseTo(p50.gridAndTaxExMoms, 6);
    expect(p50.gridAndTaxExMoms).toBeCloseTo(p90.gridAndTaxExMoms, 6);
    expect(p90.gridAndTaxExMoms).toBeCloseTo(stress.gridAndTaxExMoms, 6);
    expect(result.bullets.length).toBeGreaterThanOrEqual(3);
  });

  it("moves kWh and cost in the expected direction for each WhatIfModifier", () => {
    const baseInput = buildBaseInput();
    const base = runForecast(baseInput);

    const evNight = runForecast({
      ...baseInput,
      modifiers: { ...NO_MODIFIERS, evSmartNight: true },
    });
    const evEvening = runForecast({
      ...baseInput,
      modifiers: { ...NO_MODIFIERS, evEveningUncontrolled: true },
    });
    const heatPump = runForecast({
      ...baseInput,
      modifiers: { ...NO_MODIFIERS, heatPump: true },
    });
    const solar = runForecast({
      ...baseInput,
      modifiers: { ...NO_MODIFIERS, solarBattery: true },
    });
    const tax2028 = runForecast({
      ...baseInput,
      modifiers: { ...NO_MODIFIERS, elafgift2028: true },
    });

    // EVs add ~2,800 kWh/yr; smart night charging is markedly cheaper than evening peak
    expect(evNight.projectedAnnualKwh - base.projectedAnnualKwh).toBeCloseTo(2800, -1);
    expect(evEvening.projectedAnnualKwh - base.projectedAnnualKwh).toBeCloseTo(2800, -1);
    expect(evNight.scenarios[1].variableEnergyExMoms).toBeLessThan(
      evEvening.scenarios[1].variableEnergyExMoms,
    );
    expect(evNight.scenarios[1].gridAndTaxExMoms).toBeLessThan(
      evEvening.scenarios[1].gridAndTaxExMoms,
    );

    // Heat pump adds ~4,200 kWh/yr weighted strongly to winter (Oct-Mar > 75% of extra kWh)
    expect(heatPump.projectedAnnualKwh - base.projectedAnnualKwh).toBeCloseTo(4200, -1);
    const janDelta = heatPump.monthlyBands[0].kwh - base.monthlyBands[0].kwh;
    const julDelta = heatPump.monthlyBands[6].kwh - base.monthlyBands[6].kwh;
    expect(janDelta).toBeGreaterThan(julDelta * 8);

    // Solar + battery lowers annual imported kWh and full bill
    expect(solar.projectedAnnualKwh).toBeLessThan(base.projectedAnnualKwh - 1500);
    expect(solar.scenarios[1].variableFullExMoms).toBeLessThan(
      base.scenarios[1].variableFullExMoms,
    );

    // 2028 elafgift step (+0.712 DKK/kWh ex. moms across all 2027 months)
    const taxDeltaPerKwh =
      (tax2028.scenarios[1].gridAndTaxExMoms - base.scenarios[1].gridAndTaxExMoms) /
      base.projectedAnnualKwh;
    expect(taxDeltaPerKwh).toBeCloseTo(0.712, 3);
    // Energy-only cost untouched by tax toggle
    expect(tax2028.scenarios[1].variableEnergyExMoms).toBeCloseTo(
      base.scenarios[1].variableEnergyExMoms,
      6,
    );
  });

  it("tailors recommendation to riskProfile sensitivity without shifting spot bands", () => {
    const baseInput = buildBaseInput();
    // Set fixed price slightly above expected variable so cautious may prefer fixed while opportunistic prefers variable
    const tuned: ForecastInput = {
      ...baseInput,
      fixedContract: {
        ...FIX_CONTRACT,
        fixedPriceDkkExMoms: 0.72,
      },
    };
    const cautious = runForecast({ ...tuned, riskProfile: "cautious" });
    const opportunistic = runForecast({ ...tuned, riskProfile: "opportunistic" });

    // Underlying P10/P50/P90 variable scenarios stay identical across risk profiles
    expect(cautious.scenarios[1].variableEnergyExMoms).toBe(
      opportunistic.scenarios[1].variableEnergyExMoms,
    );
    expect(cautious.probVariableWinsPct).toBe(opportunistic.probVariableWinsPct);

    // Cautious favors fixed when forsikringspris is modest, opportunistic favors variable
    expect(cautious.recommendation).toBe("fixed");
    expect(opportunistic.recommendation).toBe("variable");
  });

  it("handles 24-month horizon cleanly", () => {
    const input: ForecastInput = {
      ...buildBaseInput(),
      horizonMonths: 24,
    };
    const result = runForecast(input);
    expect(result.horizonMonths).toBe(24);
    expect(result.monthlyBands).toHaveLength(24);
    expect(result.scenarios[3].variableEnergyExMoms).toBeGreaterThan(
      result.scenarios[2].variableEnergyExMoms,
    );
  });

  it("eliminates Jensen's inequality upward bias across 12 and 24 months", () => {
    const baseInput = buildBaseInput();
    for (const horizonMonths of [12, 24] as const) {
      const anchor = 0.78;
      const result = runForecast({
        ...baseInput,
        horizonMonths,
        expectedSpotAnchorDkkExMoms: anchor,
      });
      expect(result.meanSimulatedSpotExMoms).toBeDefined();
      const meanRelErr =
        Math.abs(result.meanSimulatedSpotExMoms! - anchor) / anchor;
      expect(meanRelErr).toBeLessThan(0.02);
      // Right-skewed simulated distribution median should stay at/below ~anchor * 1.03
      expect(result.scenarios[1].avgSpotExMoms).toBeLessThanOrEqual(anchor * 1.03);
      // P10 <= P50 <= P90 still holds
      expect(result.scenarios[0].avgSpotExMoms).toBeLessThanOrEqual(
        result.scenarios[1].avgSpotExMoms,
      );
      expect(result.scenarios[1].avgSpotExMoms).toBeLessThanOrEqual(
        result.scenarios[2].avgSpotExMoms,
      );
    }
  });

  it("captures empirical interday smart-charging selectivity vs identical calendar average", () => {
    const fromUtcMs = Date.UTC(2025, 0, 1, 0, 0);
    const toUtcMs = Date.UTC(2026, 11, 31, 22, 0);
    const hours = Math.floor((toUtcMs - fromUtcMs) / HOUR_MS) + 1;

    const spotPoints: Array<[number, number]> = [];
    const smartPoints: Array<{ utcMs: number; kwh: number }> = [];

    // Accumulate exact (month, isWeekend, hour) means so uniform dataset has an identical 12x2x24 matrix.
    const cellSum = Array.from({ length: 12 }, () => [
      new Float64Array(24),
      new Float64Array(24),
    ]);
    const cellCount = Array.from({ length: 12 }, () => [
      new Float64Array(24),
      new Float64Array(24),
    ]);

    for (let i = 0; i < hours; i++) {
      const ts = fromUtcMs + i * HOUR_MS;
      const d = new Date(ts);
      const dayIdx = Math.floor(i / 24);
      const hour = d.getUTCHours();
      const month = d.getUTCMonth();
      const isWknd = d.getUTCDay() === 0 || d.getUTCDay() === 6 ? 1 : 0;
      const isCheapNight = dayIdx % 2 === 0;

      let spot = 0.7;
      let kwh = 0.4;
      if (hour <= 5) {
        spot = isCheapNight ? 0.2 : 1.0;
        kwh = isCheapNight ? 10.0 : 0.2;
      } else if (hour >= 17 && hour <= 20) {
        spot = 1.15;
        kwh = 0.5;
      }

      spotPoints.push([ts, spot]);
      smartPoints.push({ utcMs: ts, kwh });
      cellSum[month][isWknd][hour] += kwh;
      cellCount[month][isWknd][hour] += 1;
    }

    const uniformPoints = smartPoints.map((pt) => {
      const d = new Date(pt.utcMs);
      const month = d.getUTCMonth();
      const isWknd = d.getUTCDay() === 0 || d.getUTCDay() === 6 ? 1 : 0;
      const hour = d.getUTCHours();
      return {
        utcMs: pt.utcMs,
        kwh: cellSum[month][isWknd][hour] / cellCount[month][isWknd][hour],
      };
    });

    const spotSeries: SpotPriceSeries = {
      area: "DK1",
      resolution: "hour",
      fromUtcMs,
      toUtcMs: fromUtcMs + (hours - 1) * HOUR_MS,
      points: spotPoints,
      sourceStats: {
        elspotPoints: hours,
        dayAheadPoints: 0,
        chunksCached: 0,
        chunksFetched: 1,
        fetchedAtIso: "2026-12-23T00:00:00Z",
      },
    };

    const baseDataset = generateDemoDataset("parcelhus", "DK1", fromUtcMs, toUtcMs);
    const smartResult = runForecast({
      dataset: {
        ...baseDataset,
        id: "interday-smart-test",
        points: smartPoints,
      },
      spotSeries,
      variableContract: VAR_CONTRACT,
      fixedContract: FIX_CONTRACT,
      gridOperatorId: "avg_dk1",
      horizonMonths: 12,
      expectedSpotAnchorDkkExMoms: 0.7,
      riskProfile: "balanced",
      modifiers: { ...NO_MODIFIERS },
    });
    const uniformResult = runForecast({
      dataset: {
        ...baseDataset,
        id: "interday-smart-test",
        points: uniformPoints,
      },
      spotSeries,
      variableContract: VAR_CONTRACT,
      fixedContract: FIX_CONTRACT,
      gridOperatorId: "avg_dk1",
      horizonMonths: 12,
      expectedSpotAnchorDkkExMoms: 0.7,
      riskProfile: "balanced",
      modifiers: { ...NO_MODIFIERS },
    });

    expect(smartResult.interdayFlexPct).toBeDefined();
    expect(uniformResult.interdayFlexPct).toBeDefined();
    expect(smartResult.interdayFlexPct!).toBeLessThan(-5);
    expect(Math.abs(uniformResult.interdayFlexPct!)).toBeLessThan(0.5);
    expect(smartResult.projectedCaptureRatioPct!).toBeLessThan(
      uniformResult.projectedCaptureRatioPct!,
    );
    expect(smartResult.scenarios[1].variableEnergyExMoms).toBeLessThan(
      uniformResult.scenarios[1].variableEnergyExMoms,
    );
    expect(smartResult.breakEvenFixedPriceExMoms).toBeLessThan(
      uniformResult.breakEvenFixedPriceExMoms,
    );
  });

  it("resists late-year spot level spikes when estimating within-year seasonality", () => {
    const fromUtcMs = Date.UTC(2024, 0, 1, 0, 0);
    const toUtcMs = Date.UTC(2026, 11, 31, 22, 0);
    const hours = Math.floor((toUtcMs - fromUtcMs) / HOUR_MS) + 1;
    const spotPoints: Array<[number, number]> = [];
    const flatPoints: Array<{ utcMs: number; kwh: number }> = [];

    for (let i = 0; i < hours; i++) {
      const ts = fromUtcMs + i * HOUR_MS;
      const d = new Date(ts);
      const year = d.getUTCFullYear();
      const month = d.getUTCMonth() + 1; // 1..12
      // Year 1 & 2 flat 0.60; Year 3 jumps 2x overall with a 2.5x spike in Nov-Dec (mimicking 2024->2026).
      let price = 0.6;
      if (year === 2025) {
        price = 0.7;
      } else if (year === 2026) {
        price = month >= 11 ? 2.1 : 1.05;
      }
      spotPoints.push([ts, price]);
      flatPoints.push({ utcMs: ts, kwh: 1.0 });
    }

    const baseDataset = generateDemoDataset("parcelhus", "DK1", fromUtcMs, toUtcMs);
    const anchor = 0.8;
    const result = runForecast({
      dataset: {
        ...baseDataset,
        id: "season-spike-test",
        points: flatPoints,
      },
      spotSeries: {
        area: "DK1",
        resolution: "hour",
        fromUtcMs,
        toUtcMs: fromUtcMs + (hours - 1) * HOUR_MS,
        points: spotPoints,
        sourceStats: {
          elspotPoints: hours,
          dayAheadPoints: 0,
          chunksCached: 0,
          chunksFetched: 1,
          fetchedAtIso: "2026-12-23T00:00:00Z",
        },
      },
      variableContract: {
        ...VAR_CONTRACT,
        surchargeDkkExMoms: 0,
        subscriptionMonthlyDkkExMoms: 0,
      },
      fixedContract: FIX_CONTRACT,
      gridOperatorId: "avg_dk1",
      horizonMonths: 12,
      expectedSpotAnchorDkkExMoms: anchor,
      riskProfile: "balanced",
      modifiers: { ...NO_MODIFIERS },
    });

    // Mean simulated spot remains tightly anchored even under dramatic 3-year level shift
    expect(
      Math.abs(result.meanSimulatedSpotExMoms! - anchor) / anchor,
    ).toBeLessThan(0.02);

    // Implied Nov/Dec seasonal weight stays cleanly bounded (well below old 1.85x inflation).
    // With flat 1 kWh/h, monthly P50 variable cost scales directly with spotSeasonFactors[m] * days.
    const monthP50PerDay = result.monthlyBands.map(
      (b) => b.p50VarExMoms / Math.max(1, b.kwh),
    );
    const avgRate =
      monthP50PerDay.reduce((a, b) => a + b, 0) / monthP50PerDay.length;
    const novFactor = monthP50PerDay[10] / avgRate;
    const decFactor = monthP50PerDay[11] / avgRate;
    expect(novFactor).toBeLessThan(1.55);
    expect(decFactor).toBeLessThan(1.55);
    expect(decFactor).toBeGreaterThan(0.95);
  });

  it("produces realistic YoY-wide P10-P90 bands while staying mean-calibrated", () => {
    const result = runForecast({ ...buildBaseInput(), horizonMonths: 12 });
    const q = result.avgSpotQuantilesExMoms!;
    expect(q.p10).toBeLessThan(q.p50);
    expect(q.p50).toBeLessThan(q.p90);
    expect(q.p90 / q.p50).toBeGreaterThanOrEqual(1.2);
    expect(q.p10 / q.p50).toBeLessThanOrEqual(0.85);
    expect(Math.abs(result.meanSimulatedSpotExMoms! - 0.55) / 0.55).toBeLessThan(0.02);

    const r24 = runForecast({ ...buildBaseInput(), horizonMonths: 24 });
    const spread12 = (q.p90 - q.p10) / q.p50;
    const spread24 =
      (r24.avgSpotQuantilesExMoms!.p90 - r24.avgSpotQuantilesExMoms!.p10) /
      r24.avgSpotQuantilesExMoms!.p50;
    expect(spread24).toBeGreaterThan(spread12 * 0.9);
  });

  it("de-seasonalizes partial-year summer-only datasets without understating winter months", () => {
    // Build summer-only data (Jun-Aug 2026) with flat 1 kWh/h = 24 kWh/day.
    const startUtc = Date.UTC(2026, 5, 1, 0, 0);
    const endUtc = Date.UTC(2026, 7, 31, 23, 0);
    const points = [];
    for (let ts = startUtc; ts <= endUtc; ts += HOUR_MS) {
      points.push({ utcMs: ts, kwh: 1 });
    }
    const baseInput = buildBaseInput();
    const res = runForecast({
      ...baseInput,
      dataset: {
        ...baseInput.dataset,
        id: "summer-only",
        fromUtcMs: startUtc,
        toUtcMs: endUtc,
        points,
      },
    });
    const jan = res.monthlyBands.find((b) => b.monthKey.endsWith("-01"))!;
    const jul = res.monthlyBands.find((b) => b.monthKey.endsWith("-07"))!;
    // Flat observed summer consumption normalized by summer season weights implies higher winter usage.
    expect(jan.kwh / 31).toBeGreaterThan(jul.kwh / 31);
  });

  it("treats zero consumption and close ties as 'close' instead of fixed win", () => {
    const baseInput = buildBaseInput();
    const zeroPoints = baseInput.dataset.points.map((p) => ({ ...p, kwh: 0 }));
    const resZero = runForecast({
      ...baseInput,
      variableContract: { ...VAR_CONTRACT, subscriptionMonthlyDkkExMoms: 0 },
      fixedContract: { ...FIX_CONTRACT, subscriptionMonthlyDkkExMoms: 0 },
      dataset: { ...baseInput.dataset, points: zeroPoints },
    });
    expect(resZero.verdictKind).toBe("close");
    expect(resZero.probVariableWinsPct).toBe(50);

    // Very high fixed rate -> huge gap & ~100% variable probability -> never "close" even on cautious
    const resClearVar = runForecast({
      ...buildBaseInput(),
      riskProfile: "cautious",
      fixedContract: { ...FIX_CONTRACT, fixedPriceDkkExMoms: 1.6 },
    });
    expect(resClearVar.verdictKind).toBe("variable");
  });

  it("emits horizon-aware elafgift bullet covering both 2027 and 2028 on 24m forecasts", () => {
    const r24 = runForecast({ ...buildBaseInput(), horizonMonths: 24 });
    const taxBullet = r24.bullets.find((b) => b.toLowerCase().includes("elafgift")) ?? "";
    expect(taxBullet).toContain("1");
    expect(taxBullet).toContain("90");
    expect(taxBullet.toLowerCase()).toContain("antagelse");
  });

  it("aligns verdictKind with recommendation across all 3 risk profiles", () => {
    const baseInput = buildBaseInput();
    const anchor = 0.79;
    const varContract: VariableContractConfig = {
      ...VAR_CONTRACT,
      surchargeDkkExMoms: 0.064,
      subscriptionMonthlyDkkExMoms: 23.2,
    };
    const fixSub = 12.0;

    // Sample a compact grid of fixed rates where cautious/balanced/opportunistic split cleanly.
    const testRates = [0.90, 0.92, 0.94, 0.96, 0.98, 1.00, 1.02, 1.04, 1.06, 1.10];
    let foundSplit = false;
    for (const r of testRates) {
      const common = {
        ...baseInput,
        expectedSpotAnchorDkkExMoms: anchor,
        variableContract: varContract,
        fixedContract: {
          ...FIX_CONTRACT,
          fixedPriceDkkExMoms: r,
          subscriptionMonthlyDkkExMoms: fixSub,
        },
      };
      const cautious = runForecast({ ...common, riskProfile: "cautious" });
      const balanced = runForecast({ ...common, riskProfile: "balanced" });
      const opportunistic = runForecast({ ...common, riskProfile: "opportunistic" });

      const mapRec = (rec: "variable" | "fixed" | "neutral") =>
        rec === "neutral" ? "close" : rec;
      expect(cautious.verdictKind).toBe(mapRec(cautious.recommendation));
      expect(balanced.verdictKind).toBe(mapRec(balanced.recommendation));
      expect(opportunistic.verdictKind).toBe(mapRec(opportunistic.recommendation));

      if (
        cautious.verdictKind === "fixed" &&
        balanced.verdictKind === "close" &&
        opportunistic.verdictKind === "variable"
      ) {
        foundSplit = true;
      }
    }
    expect(foundSplit).toBe(true);
  });

  it("handles zero-consumption forecast cleanly and formats Unicode minus and P50 median spot", () => {
    const baseInput = buildBaseInput();
    const zeroPoints = baseInput.dataset.points.map((p) => ({ ...p, kwh: 0 }));
    const resZero = runForecast({
      ...baseInput,
      variableContract: { ...VAR_CONTRACT, subscriptionMonthlyDkkExMoms: 23.2 },
      fixedContract: { ...FIX_CONTRACT, subscriptionMonthlyDkkExMoms: 50.0 },
      dataset: { ...baseInput.dataset, points: zeroPoints },
    });
    expect(resZero.verdictKind).toBe("close");
    expect(resZero.recommendation).toBe("neutral");
    expect(resZero.breakEvenFixedPriceExMoms).toBe(0);
    expect(resZero.warnings?.length ?? 0).toBeGreaterThan(0);
    expect(resZero.bullets[1]).toContain("±25\u00a0kr. ekskl. moms");
    expect(resZero.bullets[1]).not.toContain("break-even");

    const normal = runForecast({ ...baseInput, expectedSpotAnchorDkkExMoms: 1.5 });
    const expectedMedianSpot = formatOreDa(normal.avgSpotQuantilesExMoms!.p50);
    expect(normal.bullets[0]).toContain(`median/P50: ${expectedMedianSpot}`);

    expect(formatDkkDa(-25)).toBe("\u221225\u00a0kr.");
    expect(formatDkkDa(-0.2)).toBe("0\u00a0kr.");
    expect(formatOreDa(-0.05)).toBe("\u22125,0\u00a0øre/kWh");
    expect(formatOreDa(-0.0001)).toBe("0,0\u00a0øre/kWh");

    const anchorInfo = computeRegimeAwareAnchor(baseInput.spotSeries);
    expect(anchorInfo.explanationDa).toContain("3\u00a0mdr.");
    expect(anchorInfo.explanationDa).toContain("12\u00a0mdr.");
    expect(anchorInfo.explanationDa).toContain("36\u00a0mdr.");
  });
});
