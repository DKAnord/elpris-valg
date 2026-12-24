import { describe, expect, it } from "vitest";
import {
  NBSP,
  decimalsForStep,
  formatSignedKr,
  nbsp,
  niceScale,
  pickLabelIndices,
  resolveVerdictKind,
} from "./chartUtils";

describe("niceScale", () => {
  it("produces round ticks instead of 1.144 / 858 / 572", () => {
    const s = niceScale(0, 1144, 4);
    expect(s.ticks).toEqual([0, 500, 1000, 1500]);
    expect(s.max).toBeGreaterThanOrEqual(1144);
  });
  it("spans negative and positive with 0 included", () => {
    const s = niceScale(-830, 2368, 4);
    expect(s.ticks).toContain(0);
    expect(s.min).toBeLessThanOrEqual(-830);
    expect(s.max).toBeGreaterThanOrEqual(2368);
    for (const t of s.ticks) expect(t % s.step).toBeCloseTo(0, 6);
  });
  it("handles small kWh ranges", () => {
    const s = niceScale(0, 0.87, 3);
    expect(s.step).toBeCloseTo(0.5, 9);
    expect(decimalsForStep(0.25)).toBe(2);
    expect(decimalsForStep(0.5)).toBe(1);
    expect(decimalsForStep(500)).toBe(0);
  });
  it("handles degenerate domain", () => {
    const s = niceScale(0, 0, 4);
    expect(s.ticks.length).toBeGreaterThan(1);
  });
});

describe("pickLabelIndices", () => {
  it("thins labels on narrow widths and does not crowd the last label", () => {
    const narrow = pickLabelIndices(24, 280, 58);
    // 280px / 58px ≈ 4 labels max
    expect(narrow.length).toBeLessThanOrEqual(5);
    for (let i = 1; i < narrow.length; i++) {
      expect((narrow[i] - narrow[i - 1]) * (280 / 24)).toBeGreaterThanOrEqual(58 - 1e-9);
    }
    const wide = pickLabelIndices(12, 800, 64);
    expect(wide).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  });
});

describe("formatting", () => {
  it("uses NBSP between number and unit and glues kr./år", () => {
    expect(nbsp("3.039 kr.")).toBe(`3.039${NBSP}kr.`);
    expect(nbsp("2.368 kr./år")).toBe(`2.368${NBSP}kr.\u2060/\u2060år`);
    expect(formatSignedKr(1511)).toBe(`+1.511${NBSP}kr.`);
    expect(formatSignedKr(-820)).toBe(`−820${NBSP}kr.`);
    expect(formatSignedKr(0)).toBe(`0${NBSP}kr.`);
  });
});

describe("resolveVerdictKind", () => {
  const base = {
    recommendation: "neutral" as const,
    annualFixedCostExMoms: 8000,
  };
  it("prefers engine verdictKind when present", () => {
    expect(
      resolveVerdictKind({
        ...base,
        verdictKind: "fixed",
        probVariableWinsPct: 90,
        expectedRiskPremiumDkkYrExMoms: 2000,
      }),
    ).toBe("fixed");
  });
  it("never says close at 2.368 kr./år and 100 %", () => {
    expect(
      resolveVerdictKind({
        ...base,
        probVariableWinsPct: 100,
        expectedRiskPremiumDkkYrExMoms: 2368,
      }),
    ).toBe("variable");
  });
  it("close only when both amount small and probability 35–65 %", () => {
    expect(
      resolveVerdictKind({ ...base, probVariableWinsPct: 55, expectedRiskPremiumDkkYrExMoms: 100 }),
    ).toBe("close");
    expect(
      resolveVerdictKind({ ...base, probVariableWinsPct: 80, expectedRiskPremiumDkkYrExMoms: 100 }),
    ).toBe("variable");
    // 3 % of 8.000 = 240 > 150 → 200 is still close at 50 %
    expect(
      resolveVerdictKind({ ...base, probVariableWinsPct: 50, expectedRiskPremiumDkkYrExMoms: -200 }),
    ).toBe("close");
    expect(
      resolveVerdictKind({ ...base, probVariableWinsPct: 50, expectedRiskPremiumDkkYrExMoms: -900 }),
    ).toBe("fixed");
  });
  it("overrides an engine 'variable' recommendation when it is actually close", () => {
    expect(
      resolveVerdictKind({
        ...base,
        recommendation: "variable",
        probVariableWinsPct: 52,
        expectedRiskPremiumDkkYrExMoms: 40,
      }),
    ).toBe("close");
  });
});
