import { describe, expect, it } from "vitest";
import { runBacktest } from "../../src/lib/engine/backtest.ts";
import {
  getDkMonthStartUtcMs,
  getEnerginetMonthlySubscriptionForYearExMoms,
  getEnerginetTariffForYearExMoms,
  getGridMonthlySubscriptionExMoms,
  getGridTariffExMoms,
  getGridTariffPreset,
  getGridTariffPresetsForYear,
  GRID_TARIFF_PRESETS,
  GRID_TARIFF_PRESETS_2027,
} from "../../src/lib/engine/dk-rates.ts";
import {
  ENERGINET_GLN,
  formatEloverblikChargesNoticeDa,
  resolveEloverblikCharges,
} from "../../src/lib/engine/eloverblik-charges.ts";
import { runForecast } from "../../src/lib/engine/forecast.ts";
import type {
  ConsumptionDataset,
  FixedContractConfig,
  SpotPriceSeries,
  VariableContractConfig,
} from "../../src/types/domain.ts";

const HOUR_MS = 3_600_000;

const BASE_VAR: VariableContractConfig = {
  mode: "custom",
  surchargeDkkExMoms: 0.05,
  subscriptionMonthlyDkkExMoms: 23.2,
  label: "Variabel",
};

const BASE_FIX: FixedContractConfig = {
  mode: "custom",
  fixedPriceDkkExMoms: 0.85,
  subscriptionMonthlyDkkExMoms: 23.2,
  label: "Fast",
  useHistoricalPeriods: false,
};

function buildDatasetAndSpot(points: Array<{ utcMs: number; kwh: number; spot: number }>): {
  dataset: ConsumptionDataset;
  spotSeries: SpotPriceSeries;
} {
  const fromUtcMs = points[0].utcMs;
  const toUtcMs = points[points.length - 1].utcMs;
  return {
    dataset: {
      id: "tariff-year-test",
      label: "Tariff year test",
      source: "upload",
      priceArea: "DK1",
      resolution: "hour",
      fromUtcMs,
      toUtcMs,
      points: points.map((p) => ({ utcMs: p.utcMs, kwh: p.kwh })),
      quality: {
        totalPoints: points.length,
        coveredDays: Math.max(1, Math.ceil(points.length / 24)),
        expectedHours: points.length,
        coveragePct: 100,
        gapCount: 0,
        productionKwhExcluded: 0,
        resolution: "hour",
      },
    },
    spotSeries: {
      area: "DK1",
      resolution: "hour",
      fromUtcMs,
      toUtcMs,
      points: points.map((p) => [p.utcMs, p.spot]),
      sourceStats: {
        elspotPoints: 0,
        dayAheadPoints: points.length,
        chunksCached: 0,
        chunksFetched: 1,
        fetchedAtIso: "2026-12-25T00:00:00Z",
      },
    },
  };
}

describe("2027-ready effective-date grid tariff presets", () => {
  it("keeps 2026 presets as default while exposing verified 2027 DatahubPricelist schedules", () => {
    expect(GRID_TARIFF_PRESETS).toHaveLength(9);
    expect(GRID_TARIFF_PRESETS_2027).toHaveLength(9);
    expect(getGridTariffPresetsForYear(2026)).toBe(GRID_TARIFF_PRESETS);
    expect(getGridTariffPresetsForYear(2027)).toBe(GRID_TARIFF_PRESETS_2027);

    // Default (no year or <= 2026) preserves 2026 values
    const radius2026 = getGridTariffPreset("radius");
    expect(radius2026.winter.peak).toBeCloseTo(0.9556, 4);
    expect(radius2026.monthlySubscriptionDkkExMoms).toBeCloseTo(40.84, 2);

    // 2027 schedules reflect verified 2027-01-01 DatahubPricelist changes
    const radius2027 = getGridTariffPreset("radius", 2027);
    expect(radius2027.winter).toEqual({ low: 0.1159, high: 0.3478, peak: 1.0434 });
    expect(radius2027.monthlySubscriptionDkkExMoms).toBeCloseTo(42.63, 2);

    const n1_2027 = getGridTariffPreset("n1", 2027);
    expect(n1_2027.winter.peak).toBeCloseTo(0.8849, 4);
    expect(n1_2027.monthlySubscriptionDkkExMoms).toBeCloseTo(27.74, 2);

    const cerius2027 = getGridTariffPreset("cerius", 2027);
    expect(cerius2027.winter.peak).toBeCloseTo(1.1099, 4);
    expect(cerius2027.monthlySubscriptionDkkExMoms).toBeCloseTo(48.87, 2);

    const dinel2027 = getGridTariffPreset("dinel", 2027);
    expect(dinel2027.winter.peak).toBeCloseTo(0.6188, 4);
    expect(dinel2027.monthlySubscriptionDkkExMoms).toBe(50);

    const vores2027 = getGridTariffPreset("vores_elnet", 2027);
    expect(vores2027.winter.peak).toBeCloseTo(0.7203, 4);
    expect(vores2027.monthlySubscriptionDkkExMoms).toBe(51);

    const konstant2027 = getGridTariffPreset("konstant", 2027);
    expect(konstant2027.winter).toEqual({ low: 0.0506, high: 0.1519, peak: 0.4559 });
    expect(konstant2027.monthlySubscriptionDkkExMoms).toBeCloseTo(30.89, 2);
  });

  it("models TREFOR 2027 +55.2% winter hike and 03:00-06:00 winter low-load window shift without affecting 2026", () => {
    const treforBase = getGridTariffPreset("trefor");
    // 2026 winter: hours 00..05 are all low (0.0429)
    expect(getGridTariffExMoms(treforBase, 1, 1, 2026)).toBeCloseTo(0.0429, 4);
    expect(getGridTariffExMoms(treforBase, 1, 4, 2026)).toBeCloseTo(0.0429, 4);
    expect(getGridTariffExMoms(treforBase, 1, 18, 2026)).toBeCloseTo(0.3863, 4);
    expect(getGridMonthlySubscriptionExMoms(treforBase, 2026)).toBe(44);

    // 2027 winter: hours 00..02 become high (0.1998), only 03..05 stay low (0.0666), peak jumps to 0.5994
    expect(getGridTariffExMoms(treforBase, 1, 0, 2027)).toBeCloseTo(0.1998, 4);
    expect(getGridTariffExMoms(treforBase, 1, 2, 2027)).toBeCloseTo(0.1998, 4);
    expect(getGridTariffExMoms(treforBase, 1, 3, 2027)).toBeCloseTo(0.0666, 4);
    expect(getGridTariffExMoms(treforBase, 1, 5, 2027)).toBeCloseTo(0.0666, 4);
    expect(getGridTariffExMoms(treforBase, 1, 6, 2027)).toBeCloseTo(0.1998, 4);
    expect(getGridTariffExMoms(treforBase, 1, 18, 2027)).toBeCloseTo(0.5994, 4);
    expect(getGridMonthlySubscriptionExMoms(treforBase, 2027)).toBe(45);

    // 2027 summer (DatahubPricelist 2027-04-01): hours 00..05 remain low (0.0666)
    expect(getGridTariffExMoms(treforBase, 7, 1, 2027)).toBeCloseTo(0.0666, 4);
    expect(getGridTariffExMoms(treforBase, 7, 18, 2027)).toBeCloseTo(0.2597, 4);
  });

  it("verifies Energinet 41004 subscription & tariff step changes and preserves 2026 backtests across New Year 2027", () => {
    expect(getEnerginetMonthlySubscriptionForYearExMoms(2023)).toBe(0);
    expect(getEnerginetMonthlySubscriptionForYearExMoms(2024)).toBe(15);
    expect(getEnerginetMonthlySubscriptionForYearExMoms(2025)).toBe(15.17);
    expect(getEnerginetMonthlySubscriptionForYearExMoms(2026)).toBe(15.58);
    expect(getEnerginetMonthlySubscriptionForYearExMoms(2027)).toBe(15.83);
    expect(getEnerginetTariffForYearExMoms(2026)).toBe(0.115);
    expect(getEnerginetTariffForYearExMoms(2027)).toBe(0.105);

    // 1 hour at 2026-12-15 01:00 CET (00:00 UTC) vs 1 hour at 2027-01-15 01:00 CET (00:00 UTC) on TREFOR
    const dec2026 = Date.UTC(2026, 11, 15, 0, 0);
    const jan2027 = Date.UTC(2027, 0, 15, 0, 0);
    const ds2026 = buildDatasetAndSpot([{ utcMs: dec2026, kwh: 10, spot: 0.6 }]);
    const ds2027 = buildDatasetAndSpot([{ utcMs: jan2027, kwh: 10, spot: 0.6 }]);

    const bt2026 = runBacktest({
      ...ds2026,
      variableContract: BASE_VAR,
      fixedContract: BASE_FIX,
      gridOperatorId: "trefor",
    });
    const bt2027 = runBacktest({
      ...ds2027,
      variableContract: BASE_VAR,
      fixedContract: BASE_FIX,
      gridOperatorId: "trefor",
    });

    // At 01:00 CET: Dec 2026 pays TREFOR 2026 low (0.0429), Jan 2027 pays TREFOR 2027 high (0.1998)!
    expect(bt2026.diurnal[1].avgGridTariffExMoms).toBeCloseTo(0.0429, 4);
    expect(bt2027.diurnal[1].avgGridTariffExMoms).toBeCloseTo(0.1998, 4);
    // Variable vs fixed energy difference is identical in both years (10 * (0.85 - (0.60 + 0.05)) = 2.00 kr.)
    expect(bt2026.diffExMoms).toBeCloseTo(2.0, 6);
    expect(bt2027.diffExMoms).toBeCloseTo(2.0, 6);

    // Forecast for 2027 uses 2027 tariffs by default vs pinned 2026 customGridPreset
    const full2026Start = getDkMonthStartUtcMs(2026, 1);
    const pts = Array.from({ length: 24 * 60 }, (_, i) => ({
      utcMs: full2026Start + i * HOUR_MS,
      kwh: 1.0,
      spot: 0.55,
    }));
    const fInput = buildDatasetAndSpot(pts);
    const forecastAuto2027 = runForecast({
      ...fInput,
      variableContract: BASE_VAR,
      fixedContract: BASE_FIX,
      gridOperatorId: "trefor",
      horizonMonths: 12,
      expectedSpotAnchorDkkExMoms: 0.6,
      riskProfile: "balanced",
      modifiers: {
        evSmartNight: true,
        evEveningUncontrolled: false,
        heatPump: false,
        solarBattery: false,
        elafgift2028: false,
      },
    });
    const forecastPinned2026 = runForecast({
      ...fInput,
      variableContract: BASE_VAR,
      fixedContract: BASE_FIX,
      gridOperatorId: "trefor",
      customGridPreset: getGridTariffPreset("trefor", 2026),
      horizonMonths: 12,
      expectedSpotAnchorDkkExMoms: 0.6,
      riskProfile: "balanced",
      modifiers: {
        evSmartNight: true,
        evEveningUncontrolled: false,
        heatPump: false,
        solarBattery: false,
        elafgift2028: false,
      },
    });
    expect(forecastAuto2027.scenarios[1].gridAndTaxExMoms).toBeGreaterThan(
      forecastPinned2026.scenarios[1].gridAndTaxExMoms,
    );
  });
});

describe("resolveEloverblikCharges", () => {
  it("extracts 24h DSO tariffs, nets rebates, converts daily/yearly subscriptions, and excludes Energinet & elafgift", () => {
    const basePrices = Array.from({ length: 24 }, (_, i) => ({
      position: i + 1,
      price: i < 6 ? 0.0605 : i >= 17 && i <= 20 ? 0.5449 : 0.1816,
    }));
    const rebatePrices = Array.from({ length: 24 }, (_, i) => ({
      position: i + 1,
      price: i < 6 ? -0.0099 : i >= 17 && i <= 20 ? -0.089 : -0.0297,
    }));

    const resolved = resolveEloverblikCharges({
      meteringPointId: "571313174000000001",
      priceArea: "DK1",
      gridOperatorName: "KONSTANT Net A/S",
      referenceDateIso: "2027-01-15",
      charges: [
        {
          meteringPointId: "571313174000000001",
          subscriptions: [
            {
              priceId: "C_FBAHM__B",
              name: "Netabonnement C",
              owner: "5790000704842",
              periodType: "P1M",
              price: 36.9167,
              validFromDate: "2026-03-01",
            },
            {
              priceId: "C_FBAHM__R",
              name: "Rabat på Netabonnement C",
              owner: "5790000704842",
              periodType: "P1M",
              price: -6.0285,
              validFromDate: "2027-01-01",
            },
            // Energinet 41004 must be excluded from DSO subscription to avoid double-counting
            {
              priceId: "41004",
              name: "TSO - System Abonnement",
              owner: ENERGINET_GLN,
              periodType: "P1M",
              price: 15.8333,
            },
          ],
          tariffs: [
            {
              priceId: "C_FBTNTR_B",
              name: "Nettarif C",
              owner: "5790000704842",
              periodType: "HOUR",
              prices: basePrices,
              validFromDate: "2026-10-01",
            },
            {
              priceId: "C_FBTNTR_R",
              name: "Rabat på Nettarif C",
              owner: "5790000704842",
              periodType: "HOUR",
              prices: rebatePrices,
              validFromDate: "2027-01-01",
            },
            // Energinet & Elafgift must be excluded
            {
              priceId: "40000",
              name: "Transmissionsnettarif",
              owner: ENERGINET_GLN,
              price: 0.056,
            },
            {
              priceId: "EA_001",
              name: "Elafgift",
              owner: ENERGINET_GLN,
              price: 0.008,
            },
          ],
          fees: [],
        },
      ],
    });

    expect(resolved).not.toBeNull();
    expect(resolved!.matchedOperatorId).toBe("konstant");
    expect(resolved!.monthlySubscriptionDkkExMoms).toBeCloseTo(30.89, 2);
    expect(resolved!.summaryRatesExMoms).toEqual({
      low: 0.0506,
      high: 0.1519,
      peak: 0.4559,
    });
    expect(resolved!.customPreset?.isCustomCharges).toBe(true);
    expect(getGridTariffExMoms(resolved!.customPreset!, 1, 18, 2027)).toBeCloseTo(0.4559, 4);

    const notice = formatEloverblikChargesNoticeDa(
      resolved,
      getGridTariffPreset("avg_dk1"),
      "incl",
    );
    expect(notice).toContain("Konstant Net");
    expect(notice).toContain("spidslast");
  });

  it("returns null on empty or Energinet-only charges and converts daily DSO subscriptions", () => {
    const empty = resolveEloverblikCharges({
      meteringPointId: "571313174000000001",
      priceArea: "DK2",
      charges: [
        {
          meteringPointId: "571313174000000001",
          subscriptions: [{ priceId: "41004", owner: ENERGINET_GLN, price: 15.58 }],
          tariffs: [{ priceId: "41000", owner: ENERGINET_GLN, price: 0.072 }],
          fees: [],
        },
      ],
    });
    expect(empty).toBeNull();

    const dailyLocal = resolveEloverblikCharges({
      meteringPointId: "571313174000000009",
      priceArea: "DK1",
      gridOperatorName: "Ikast El Net A/S",
      referenceDateIso: "2026-12-25",
      charges: [
        {
          meteringPointId: "571313174000000009",
          subscriptions: [{ name: "Netabonnement C", periodType: "DAY", price: 1.2 }],
          tariffs: [{ name: "Nettarif C", price: 0.18 }],
          fees: [],
        },
      ],
    });
    expect(dailyLocal).not.toBeNull();
    expect(dailyLocal!.matchedOperatorId).toBeNull();
    expect(dailyLocal!.operatorLabel).toBe("Ikast El Net A/S");
    expect(dailyLocal!.monthlySubscriptionDkkExMoms).toBeCloseTo(1.2 * (365 / 12), 2);
  });

  it("normalizes UTC-midnight DataHub timestamps to Europe/Copenhagen dates", () => {
    const winterPrices = Array.from({ length: 24 }, (_, i) => ({
      position: i + 1,
      price: i < 6 ? 0.0605 : i >= 17 && i <= 20 ? 0.5449 : 0.1816,
    }));
    const summerPrices = Array.from({ length: 24 }, (_, i) => ({
      position: i + 1,
      price: i < 6 ? 0.0605 : i >= 17 && i <= 20 ? 0.2361 : 0.0908,
    }));
    const rebatePrices = Array.from({ length: 24 }, (_, i) => ({
      position: i + 1,
      price: i < 6 ? -0.0099 : i >= 17 && i <= 20 ? -0.089 : -0.0297,
    }));

    const resolved = resolveEloverblikCharges({
      meteringPointId: "571313174000000001",
      priceArea: "DK1",
      gridOperatorName: "KONSTANT Net A/S",
      referenceDateIso: "2026-12-31",
      charges: [
        {
          meteringPointId: "571313174000000001",
          subscriptions: [{ name: "Netabonnement C", periodType: "P1M", price: 30.89 }],
          tariffs: [
            {
              priceId: "C_WINTER",
              name: "Nettarif C",
              owner: "5790000704842",
              prices: winterPrices,
              validFromDate: "2026-09-30T22:00:00Z", // 2026-10-01 00:00 CEST
              validToDate: "2027-03-31T22:00:00Z", // 2027-04-01 00:00 CEST
            },
            {
              priceId: "C_SUMMER",
              name: "Nettarif C",
              owner: "5790000704842",
              prices: summerPrices,
              validFromDate: "2027-03-31T22:00:00Z", // 2027-04-01 00:00 CEST (summer!)
              validToDate: "2027-09-30T22:00:00Z", // 2027-10-01 00:00 CEST
            },
            {
              priceId: "C_REBATE_2027",
              name: "Rabat på Nettarif C",
              owner: "5790000704842",
              prices: rebatePrices,
              validFromDate: "2026-12-31T23:00:00Z", // 2027-01-01 00:00 CET
            },
          ],
          fees: [],
        },
      ],
    });

    expect(resolved).not.toBeNull();
    // On 2026-12-31, the 2027-01-01 CET rebate must NOT be applied yet.
    expect(resolved!.summaryRatesExMoms).toEqual({
      low: 0.0605,
      high: 0.1816,
      peak: 0.5449,
    });
    // Upcoming 2027-04-01 CEST summer schedule is recognized and nets the co-active 2027-01-01 rebate.
    expect(resolved!.customPreset?.summerHourlyRates).toBeDefined();
    expect(getGridTariffExMoms(resolved!.customPreset!, 7, 18, 2027)).toBeCloseTo(0.2361 - 0.089, 4);
  });

  it("picks a single opposite-season batch instead of stacking multi-year summer tariffs", () => {
    const makeFlat24 = (rate: number) =>
      Array.from({ length: 24 }, (_, i) => ({ position: i + 1, price: rate }));

    const baseWinter = {
      priceId: "W_2026",
      name: "Nettarif C",
      owner: "5790000704842",
      prices: makeFlat24(0.5),
      validFromDate: "2026-10-01",
      validToDate: "2027-04-01",
    };
    const summer2025 = {
      priceId: "S_2025",
      name: "Nettarif C",
      owner: "5790000704842",
      prices: makeFlat24(0.18),
      validFromDate: "2025-04-01",
      validToDate: "2025-10-01",
    };
    const summer2026 = {
      priceId: "S_2026",
      name: "Nettarif C",
      owner: "5790000704842",
      prices: makeFlat24(0.2),
      validFromDate: "2026-04-01",
      validToDate: "2026-10-01",
    };
    const summer2027 = {
      priceId: "S_2027",
      name: "Nettarif C",
      owner: "5790000704842",
      prices: makeFlat24(0.25),
      validFromDate: "2027-04-01",
      validToDate: "2027-10-01",
    };

    const withUpcoming = resolveEloverblikCharges({
      meteringPointId: "571313174000000001",
      priceArea: "DK1",
      gridOperatorName: "KONSTANT Net A/S",
      referenceDateIso: "2026-12-26",
      charges: [
        {
          meteringPointId: "571313174000000001",
          subscriptions: [{ name: "Netabonnement C", periodType: "P1M", price: 30 }],
          tariffs: [summer2025, summer2026, baseWinter, summer2027],
          fees: [],
        },
      ],
    });
    expect(withUpcoming).not.toBeNull();
    expect(getGridTariffExMoms(withUpcoming!.customPreset!, 7, 12, 2027)).toBeCloseTo(0.25, 4);

    const pastOnly = resolveEloverblikCharges({
      meteringPointId: "571313174000000001",
      priceArea: "DK1",
      gridOperatorName: "KONSTANT Net A/S",
      referenceDateIso: "2026-12-26",
      charges: [
        {
          meteringPointId: "571313174000000001",
          subscriptions: [{ name: "Netabonnement C", periodType: "P1M", price: 30 }],
          tariffs: [summer2025, summer2026, baseWinter],
          fees: [],
        },
      ],
    });
    expect(pastOnly).not.toBeNull();
    expect(getGridTariffExMoms(pastOnly!.customPreset!, 7, 12, 2026)).toBeCloseTo(0.2, 4);
  });

  it("does not misclassify an open-ended year-round opposite-season rebate as the entire summer schedule", () => {
    const resolved = resolveEloverblikCharges({
      meteringPointId: "571313174000000001",
      priceArea: "DK1",
      gridOperatorName: "KONSTANT Net A/S",
      referenceDateIso: "2026-12-26",
      charges: [
        {
          meteringPointId: "571313174000000001",
          subscriptions: [{ name: "Netabonnement C", periodType: "P1M", price: 30 }],
          tariffs: [
            {
              priceId: "C_BASE",
              name: "Nettarif C",
              owner: "5790000704842",
              price: 0.2,
              validFromDate: "2026-10-01",
            },
            {
              priceId: "C_REBATE",
              name: "Rabat på Nettarif C",
              owner: "5790000704842",
              price: -0.02,
              validFromDate: "2026-04-01",
            },
          ],
          fees: [],
        },
      ],
    });

    expect(resolved).not.toBeNull();
    expect(resolved!.customPreset?.summerHourlyRates).toBeUndefined();
    expect(getGridTariffExMoms(resolved!.customPreset!, 7, 18, 2026)).toBeCloseTo(0.1929, 4);
  });
});
