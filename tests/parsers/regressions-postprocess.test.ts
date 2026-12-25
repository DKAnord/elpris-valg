import { describe, expect, it } from "vitest";
import { parseConsumptionText } from "../../src/lib/parsers/csv-xlsx";
import { analyzeHeader } from "../../src/lib/parsers/header-detect";
import { parseJsonConsumption } from "../../src/lib/parsers/json-parser";
import { normalizeConsumptionPoints } from "../../src/lib/parsers/normalize";
import {
  parseDanishNumber,
  parseExcelTimeFraction,
  parseFlexibleTimestamp,
} from "../../src/lib/parsers/numbers-dates";
import { isProductionMarker } from "../../src/lib/parsers/parse-shared";
import { differenceCumulative, shiftEndToStart } from "../../src/lib/parsers/row-postprocess";

describe("row-postprocess, header-detect, numbers-dates, parse-shared", () => {
  it("differences short HA cumulative meter with 1 reset + 1 glitch instead of returning 101,225 kWh", () => {
    const csv = [
      "entity_id,state,last_changed",
      "sensor.el,100.0,2025-01-01T00:00:00Z",
      "sensor.el,101.5,2025-01-01T01:00:00Z",
      "sensor.el,103.0,2025-01-01T02:00:00Z",
      "sensor.el,104.5,2025-01-01T03:00:00Z",
      "sensor.el,106.0,2025-01-01T04:00:00Z",
      "sensor.el,107.5,2025-01-01T05:00:00Z",
      "sensor.el,109.0,2025-01-01T06:00:00Z",
      "sensor.el,110.5,2025-01-01T07:00:00Z",
      "sensor.el,112.0,2025-01-01T08:00:00Z",
      "sensor.el,unavailable,2025-01-01T09:00:00Z",
      "sensor.el,12.5,2025-01-01T10:00:00Z",
      "sensor.el,14.0,2025-01-01T11:00:00Z",
      "sensor.el,99999.0,2025-01-01T12:00:00Z",
      "sensor.el,15.5,2025-01-01T13:00:00Z",
      "sensor.el,17.0,2025-01-01T14:00:00Z",
      "sensor.el,unknown,2025-01-01T15:00:00Z",
    ].join("\n");
    const res = parseConsumptionText(csv, "ha_glitch_reset.csv", "DK1");
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const total = res.dataset.points.reduce((acc, p) => acc + p.kwh, 0);
    expect(total).toBeCloseTo(16.5, 4);
    expect((res.dataset.quality.notices ?? []).join(" ")).toMatch(/tæller|målerstand/i);
  });

  it("shifts mixed hourly/15-min end-interval rows by local step and keeps 72h outage span", () => {
    const start = Date.UTC(2025, 0, 1, 0, 0, 0);
    const mixedPoints = [
      { utcMs: start + 1 * 3_600_000, kwh: 1 },
      { utcMs: start + 2 * 3_600_000, kwh: 1 },
      { utcMs: start + 3 * 3_600_000, kwh: 1 },
      { utcMs: start + 3 * 3_600_000 + 15 * 60_000, kwh: 0.25 },
      { utcMs: start + 3 * 3_600_000 + 30 * 60_000, kwh: 0.25 },
    ];
    const shifted = shiftEndToStart(mixedPoints);
    expect(shifted.map((p) => p.utcMs)).toEqual([
      start,
      start + 1 * 3_600_000,
      start + 2 * 3_600_000,
      start + 3 * 3_600_000,
      start + 3 * 3_600_000 + 15 * 60_000,
    ]);

    const outage = differenceCumulative(
      [
        { utcMs: start, kwh: 100 },
        { utcMs: start + 1 * 3_600_000, kwh: 100.5 },
        { utcMs: start + 2 * 3_600_000, kwh: 101.0 },
        { utcMs: start + 74 * 3_600_000, kwh: 137.0 },
      ],
      "span",
    );
    const outageTotal = outage.points.reduce((acc, p) => acc + p.kwh, 0);
    expect(outageTotal).toBeCloseTo(37.0, 4);
    expect(outage.glitches).toBe(0);
  });

  it("keeps end-interval shift cadence-accurate across missing gaps and mixed transitions", () => {
    const base = Date.UTC(2025, 0, 1, 9, 0, 0);
    const H = 3_600_000;
    const M = 60_000;

    // 1. Hourly end-interval series with a 1-hour missing gap (10:00, 11:00, 13:00, 14:00 UTC)
    const hourlyGapped = shiftEndToStart([
      { utcMs: base + 1 * H, kwh: 1 },
      { utcMs: base + 2 * H, kwh: 2 },
      { utcMs: base + 4 * H, kwh: 3 },
      { utcMs: base + 5 * H, kwh: 4 },
    ]);
    expect(hourlyGapped.map((p) => p.utcMs)).toEqual([
      base + 0 * H,
      base + 1 * H,
      base + 3 * H,
      base + 4 * H,
    ]);

    // 2. 15-min end-interval series with 15m (30m delta), 30m (45m delta), and 45m (60m delta) gaps
    const q15Gapped = shiftEndToStart([
      { utcMs: base + 15 * M, kwh: 1 },
      { utcMs: base + 30 * M, kwh: 2 },
      { utcMs: base + 60 * M, kwh: 3 },
      { utcMs: base + 75 * M, kwh: 4 },
      { utcMs: base + 120 * M, kwh: 5 },
      { utcMs: base + 135 * M, kwh: 6 },
      { utcMs: base + 195 * M, kwh: 7 },
      { utcMs: base + 210 * M, kwh: 8 },
    ]);
    expect(q15Gapped.map((p) => p.utcMs)).toEqual([
      base + 0 * M,
      base + 15 * M,
      base + 45 * M,
      base + 60 * M,
      base + 105 * M,
      base + 120 * M,
      base + 180 * M,
      base + 195 * M,
    ]);

    // 3. 15-min boundary gaps (immediately after row 0 and immediately before last row)
    const boundaryFirst = shiftEndToStart([
      { utcMs: base + 15 * M, kwh: 1 },
      { utcMs: base + 45 * M, kwh: 2 },
      { utcMs: base + 60 * M, kwh: 3 },
      { utcMs: base + 75 * M, kwh: 4 },
    ]);
    expect(boundaryFirst.map((p) => p.utcMs)).toEqual([
      base + 0 * M,
      base + 30 * M,
      base + 45 * M,
      base + 60 * M,
    ]);

    const boundaryLast = shiftEndToStart([
      { utcMs: base + 15 * M, kwh: 1 },
      { utcMs: base + 30 * M, kwh: 2 },
      { utcMs: base + 45 * M, kwh: 3 },
      { utcMs: base + 75 * M, kwh: 4 },
    ]);
    expect(boundaryLast.map((p) => p.utcMs)).toEqual([
      base + 0 * M,
      base + 15 * M,
      base + 30 * M,
      base + 60 * M,
    ]);

    // 4. Mixed majority-15-min file (detectStepMs === 15m) still shifts hourly rows by 60m
    const mixedMajority15 = shiftEndToStart([
      { utcMs: base + 1 * H, kwh: 1 },
      { utcMs: base + 2 * H, kwh: 2 },
      { utcMs: base + 3 * H, kwh: 3 },
      { utcMs: base + 3 * H + 15 * M, kwh: 0.25 },
      { utcMs: base + 3 * H + 30 * M, kwh: 0.25 },
      { utcMs: base + 3 * H + 45 * M, kwh: 0.25 },
      { utcMs: base + 4 * H, kwh: 0.25 },
      { utcMs: base + 4 * H + 15 * M, kwh: 0.25 },
      { utcMs: base + 4 * H + 30 * M, kwh: 0.25 },
    ]);
    expect(mixedMajority15.map((p) => p.utcMs)).toEqual([
      base + 0 * H,
      base + 1 * H,
      base + 2 * H,
      base + 3 * H,
      base + 3 * H + 15 * M,
      base + 3 * H + 30 * M,
      base + 3 * H + 45 * M,
      base + 4 * H,
      base + 4 * H + 15 * M,
    ]);

    // 5. End-to-end Danish "Til dato" CSV with a 1-hour gap (missing 11:00–12:00)
    const csv = [
      "Til dato;Forbrug (kWh)",
      "01-01-2025 10:00;1,0",
      "01-01-2025 11:00;2,0",
      "01-01-2025 13:00;3,0",
      "01-01-2025 14:00;4,0",
    ].join("\n");
    const parsed = parseConsumptionText(csv, "til_dato_gap.csv", "DK1");
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    // 01-01-2025 13:00 CET (12:00 UTC) covers 12:00–13:00 CET -> start 12:00 CET (11:00 UTC)
    expect(parsed.dataset.points.map((p) => p.utcMs)).toEqual([
      Date.UTC(2025, 0, 1, 8, 0, 0),
      Date.UTC(2025, 0, 1, 9, 0, 0),
      Date.UTC(2025, 0, 1, 11, 0, 0),
      Date.UTC(2025, 0, 1, 12, 0, 0),
    ]);
    expect(parsed.dataset.quality.gapCount).toBe(1);
  });

  it("keeps 'Til dato' paired with 'Tidsinterval' and scores HA 'sum' above 'mean'", () => {
    const endRange = analyzeHeader([
      ["Til dato", "Tidsinterval", "Forbrug (kWh)"],
      ["01-01-2025", "00:00 - 01:00", "1,5"],
    ]);
    expect(endRange.dateCol).toBe(0);
    expect(endRange.timeCol).toBe(1);
    expect(endRange.dateIsEnd).toBe(true);

    const haLts = analyzeHeader([
      ["statistic_id", "unit", "start", "mean", "sum"],
      ["sensor.el", "kWh", "2025-01-01T00:00:00Z", "1.0", "100.0"],
    ]);
    expect(haLts.valueCol).toBe(4);
    expect(haLts.cumulativeHint).toBe(true);
  });

  it("fixes Excel timeRaw='1', 0.9999999 rounding, scientific notation, Danish offset, and 1e999", () => {
    expect(parseExcelTimeFraction("0.9999999")).toEqual({ hour: 0, minute: 0, second: 0, dayCarry: 1 });
    expect(parseExcelTimeFraction("1")).toEqual({ hour: 0, minute: 0, second: 0, dayCarry: 1 });
    expect(parseExcelTimeFraction("4.1666666666666664E-2")).toEqual({
      hour: 1,
      minute: 0,
      second: 0,
      dayCarry: 0,
    });
    // 45658 = 2025-01-01, timeRaw="1" (24:00) -> 2025-01-02 00:00 CET = 2025-01-01T23:00Z
    expect(parseFlexibleTimestamp("45658", { timeRaw: "1" })).toBe(Date.UTC(2025, 0, 1, 23, 0, 0));
    expect(parseFlexibleTimestamp("45658", { timeRaw: "0.9999999" })).toBe(
      Date.UTC(2025, 0, 1, 23, 0, 0),
    );
    // 4.56580416666667E+4 = 2025-01-01 01:00 CET = 2025-01-01T00:00Z
    expect(parseFlexibleTimestamp("4.56580416666667E+4")).toBe(Date.UTC(2025, 0, 1, 0, 0, 0));
    // Text date with hour "1" stays 01:00 CET = 00:00Z
    expect(parseFlexibleTimestamp("01-01-2025", { timeRaw: "1" })).toBe(
      Date.UTC(2025, 0, 1, 0, 0, 0),
    );
    // Explicit offset on Danish date
    expect(parseFlexibleTimestamp("26-10-2025 02:00+01:00")).toBe(Date.UTC(2025, 9, 26, 1, 0, 0));
    // Overflow scientific notation must return NaN (never Infinity)
    expect(parseDanishNumber("1e999")).toBeNaN();
  });

  it("does not drop consumption entities matching 'office18' or 'grid_after_solar'", () => {
    expect(isProductionMarker("sensor.office18_energy_kwh")).toBe(false);
    expect(isProductionMarker("sensor.house_grid_after_solar_kwh")).toBe(false);
    expect(isProductionMarker("sensor.e18_energy")).toBe(true);
    expect(isProductionMarker("sensor.solar_production_kwh")).toBe(true);
    expect(isProductionMarker("sensor.solar_kwh")).toBe(true);
  });
});

describe("json-parser fixes", () => {
  it("handles deeply nested JSON without stack overflow and prefers measurements over tags", () => {
    const deepJson = `${'{"a":'.repeat(15_000)}1${"}".repeat(15_000)}`;
    const deepRes = parseJsonConsumption(deepJson, "deep.json", "DK1");
    expect(deepRes.ok).toBe(false);

    const taggedJson = JSON.stringify({
      tags: ["house", "main"],
      measurements: [
        ["2025-01-01T00:00:00Z", "500 Wh"],
        ["2025-01-01T01:00:00Z", "750 Wh"],
      ],
    });
    const taggedRes = parseJsonConsumption(taggedJson, "tagged.json", "DK1");
    expect(taggedRes.ok).toBe(true);
    if (!taggedRes.ok) return;
    expect(taggedRes.dataset.points.map((p) => p.kwh)).toEqual([0.5, 0.75]);
  });

  it("preserves fall-back DST 02:00, drops spring-forward 02:00, skips state:null for sum, and differences un-identified cumulative state", () => {
    const fallbackJson = JSON.stringify([
      { timestamp: "2025-10-26 01:00:00", kwh: 0.5 },
      { timestamp: "2025-10-26 02:00:00", kwh: 1.0 },
      { timestamp: "2025-10-26 02:00:00", kwh: 2.0 },
      { timestamp: "2025-10-26 03:00:00", kwh: 2.5 },
    ]);
    const fbRes = parseJsonConsumption(fallbackJson, "fb.json", "DK1");
    expect(fbRes.ok).toBe(true);
    if (!fbRes.ok) return;
    expect(fbRes.dataset.points.map((p) => p.kwh)).toEqual([0.5, 1.0, 2.0, 2.5]);

    const springJson = JSON.stringify([
      { timestamp: "2025-03-30 01:00:00", kwh: 0.5 },
      { timestamp: "2025-03-30 02:00:00", kwh: 9.99 },
      { timestamp: "2025-03-30 03:00:00", kwh: 0.6 },
    ]);
    const spRes = parseJsonConsumption(springJson, "sp.json", "DK1");
    expect(spRes.ok).toBe(true);
    if (!spRes.ok) return;
    expect(spRes.dataset.points.map((p) => p.kwh)).toEqual([0.5, 0.6]);

    const nullStateJson = JSON.stringify([
      { statistic_id: "sensor.el", start: "2025-01-01T00:00:00Z", state: null, sum: 100.0 },
      { statistic_id: "sensor.el", start: "2025-01-01T01:00:00Z", state: null, sum: 101.5 },
      { statistic_id: "sensor.el", start: "2025-01-01T02:00:00Z", state: null, sum: 103.0 },
    ]);
    const nsRes = parseJsonConsumption(nullStateJson, "lts.json", "DK1");
    expect(nsRes.ok).toBe(true);
    if (!nsRes.ok) return;
    expect(nsRes.dataset.meteringPointId).toBe("sensor.el");
    expect(nsRes.dataset.points.map((p) => p.kwh)).toEqual([1.5, 1.5]);

    const noIdCum = JSON.stringify(
      Array.from({ length: 15 }, (_, i) => ({
        state: (500 + i * 1.5).toFixed(1),
        last_changed: new Date(Date.UTC(2025, 0, 1, i)).toISOString(),
      })),
    );
    const cumRes = parseJsonConsumption(noIdCum, "no_id.json", "DK1");
    expect(cumRes.ok).toBe(true);
    if (!cumRes.ok) return;
    const total = cumRes.dataset.points.reduce((a, p) => a + p.kwh, 0);
    expect(total).toBeCloseTo(21.0, 4);
  });
});

describe("normalize mixed hourly + 15-min and 5-min coverage", () => {
  it("reports missing month in mixed hourly + 15-min Eloverblik file instead of masking as 100%", () => {
    const pts: Array<{ utcMs: number; kwh: number }> = [];
    // Hourly: 2024-01-01 to 2025-10-01
    const hourlyEnd = Date.UTC(2025, 9, 1, 0, 0, 0);
    for (let t = Date.UTC(2024, 0, 1, 0, 0, 0); t < hourlyEnd; t += 3_600_000) {
      pts.push({ utcMs: t, kwh: 0.5 });
    }
    // 15-min: 2025-10-01 to 2026-12-20, deleting all of Nov 2026 (30 days)
    const novStart = Date.UTC(2026, 10, 1, 0, 0, 0);
    const novEnd = Date.UTC(2026, 11, 1, 0, 0, 0);
    const end = Date.UTC(2026, 11, 20, 0, 0, 0);
    for (let t = hourlyEnd; t <= end; t += 15 * 60_000) {
      if (t >= novStart && t < novEnd) continue;
      pts.push({ utcMs: t, kwh: 0.12 });
    }

    const ds = normalizeConsumptionPoints(pts, {
      id: "mixed-3y",
      label: "Mixed 3y",
      source: "upload",
      priceArea: "DK1",
    });
    expect(ds.quality.resolution).toBe("mixed");
    expect(ds.quality.coveragePct).toBeLessThan(98);
    expect(ds.quality.gapCount).toBeGreaterThanOrEqual(2800);
    expect(ds.quality.warning).toContain("manglende intervaller");
  });

  it("reports true coverage (~54.5%) and mixed resolution for 5-min HA readings with 5-day gap", () => {
    const pts: Array<{ utcMs: number; kwh: number }> = [];
    const base = Date.UTC(2025, 0, 1, 0, 0, 0);
    const fiveMin = 5 * 60_000;
    // 5 days present, 5 days missing, 1 day present
    for (let day = 0; day < 11; day++) {
      if (day >= 5 && day < 10) continue;
      for (let i = 0; i < 288; i++) {
        pts.push({ utcMs: base + (day * 288 + i) * fiveMin, kwh: 0.05 });
      }
    }

    const ds = normalizeConsumptionPoints(pts, {
      id: "ha-5m",
      label: "HA 5m",
      source: "upload",
      priceArea: "DK1",
    });
    expect(ds.quality.resolution).toBe("mixed");
    expect(ds.quality.coveragePct).toBeCloseTo(54.5, 1);
    expect(ds.quality.gapCount).toBeGreaterThanOrEqual(1439);
  });
});
