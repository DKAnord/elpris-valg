import { describe, expect, it } from "vitest";
import {
  DEMO_PROFILE_META,
  generateDemoDataset,
} from "../../src/lib/engine/demo-profiles";
import { getDkTimeParts } from "../../src/lib/engine/dk-rates";

const HOUR_MS = 3_600_000;

describe("demo-profiles", () => {
  const fromUtcMs = Date.UTC(2024, 0, 1, 0, 0);
  const toUtcMs = Date.UTC(2024, 11, 31, 23, 0); // leap year 2024: 8784 hours

  it("defines all 5 expected Danish household profiles", () => {
    expect(DEMO_PROFILE_META.map((m) => m.id)).toEqual([
      "lejlighed",
      "parcelhus",
      "elbil_nat",
      "elbil_aften",
      "varmepumpe",
    ]);
  });

  it("generates exact deterministic spans with positive finite kWh for all 5 profiles", () => {
    for (const meta of DEMO_PROFILE_META) {
      const ds1 = generateDemoDataset(meta.id, "DK1", fromUtcMs, toUtcMs);
      const ds2 = generateDemoDataset(meta.id, "DK1", fromUtcMs, toUtcMs);
      expect(ds1.points).toHaveLength(8784);
      expect(ds1.points).toEqual(ds2.points);
      expect(ds1.quality.coveragePct).toBe(100);
      expect(ds1.quality.gapCount).toBe(0);

      let totalKwh = 0;
      for (const pt of ds1.points) {
        expect(Number.isFinite(pt.kwh)).toBe(true);
        expect(pt.kwh).toBeGreaterThan(0);
        totalKwh += pt.kwh;
      }
      // Within ±12% of advertised nominal annual kWh
      expect(totalKwh).toBeGreaterThan(meta.annualKwh * 0.88);
      expect(totalKwh).toBeLessThan(meta.annualKwh * 1.12);
    }
  });

  it("concentrates elbil_nat in 00-05 and elbil_aften in 17-21 DK hours", () => {
    const nightDs = generateDemoDataset("elbil_nat", "DK1", fromUtcMs, toUtcMs);
    const eveningDs = generateDemoDataset("elbil_aften", "DK1", fromUtcMs, toUtcMs);

    const bucketShare = (ds: typeof nightDs, lo: number, hi: number): number => {
      let total = 0;
      let bucket = 0;
      for (const pt of ds.points) {
        total += pt.kwh;
        const { hour } = getDkTimeParts(pt.utcMs);
        if (hour >= lo && hour <= hi) {
          bucket += pt.kwh;
        }
      }
      return bucket / total;
    };

    expect(bucketShare(nightDs, 0, 5)).toBeGreaterThan(0.4);
    expect(bucketShare(nightDs, 17, 21)).toBeLessThan(0.3);

    expect(bucketShare(eveningDs, 17, 21)).toBeGreaterThan(0.5);
    expect(bucketShare(eveningDs, 0, 5)).toBeLessThan(0.15);
  });

  it("gives varmepumpe markedly higher winter consumption than summer", () => {
    const hp = generateDemoDataset("varmepumpe", "DK2", fromUtcMs, toUtcMs);
    let winterKwh = 0;
    let summerKwh = 0;
    for (const pt of hp.points) {
      const { month } = getDkTimeParts(pt.utcMs);
      if (month >= 10 || month <= 3) {
        winterKwh += pt.kwh;
      } else {
        summerKwh += pt.kwh;
      }
    }
    expect(winterKwh).toBeGreaterThan(summerKwh * 2.3);
  });

  it("produces identical hourly consumption across DK1 and DK2 for the same profile and window", () => {
    const dk1 = generateDemoDataset("elbil_aften", "DK1", fromUtcMs, toUtcMs);
    const dk2 = generateDemoDataset("elbil_aften", "DK2", fromUtcMs, toUtcMs);
    expect(dk1.points).toEqual(dk2.points);
  });

  it("generates 3 full years (~26,300 points) in under 50ms", () => {
    const start3y = Date.UTC(2024, 0, 1, 0, 0);
    const end3y = start3y + 26_299 * HOUR_MS;
    const t0 = performance.now();
    const ds = generateDemoDataset("elbil_nat", "DK1", start3y, end3y);
    const elapsedMs = performance.now() - t0;

    expect(ds.points).toHaveLength(26_300);
    expect(elapsedMs).toBeLessThan(50);
  });
});
