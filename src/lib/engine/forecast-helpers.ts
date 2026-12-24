import type { PriceArea } from "../../types/domain";
import { formatMonthLabelDa, isElafgiftAssumption, normalizeDaMinus } from "./dk-rates";

/** Normalizes an array so it sums to 1 (uniform fallback when the sum is non-positive). */
export function normalizeArray(values: number[]): number[] {
  const sum = values.reduce((acc, v) => acc + v, 0);
  if (sum <= 0) {
    return values.map(() => 1 / Math.max(1, values.length));
  }
  return values.map((v) => v / sum);
}

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** FNV-1a 32-bit hash used to derive deterministic PRNG seeds. */
export function hashSeed(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Small deterministic PRNG returning uniform values in [0, 1). */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function boxMuller(rand: () => number): number {
  const u1 = Math.max(1e-7, rand());
  const u2 = rand();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

export function quantileSorted(sorted: ArrayLike<number>, q: number): number {
  if (sorted.length === 0) {
    return 0;
  }
  const idx = (sorted.length - 1) * clamp(q, 0, 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) {
    return sorted[lo];
  }
  const frac = idx - lo;
  return sorted[lo] * (1 - frac) + sorted[hi] * frac;
}

export function countWeekdaysAndWeekends(year: number, month: number): [number, number] {
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  let weekdays = 0;
  let weekends = 0;
  for (let d = 1; d <= daysInMonth; d++) {
    const dow = new Date(Date.UTC(year, month - 1, d)).getUTCDay();
    if (dow === 0 || dow === 6) {
      weekends += 1;
    } else {
      weekdays += 1;
    }
  }
  return [weekdays, weekends];
}

/** `1.234 kr.` with a non-breaking space and Unicode minus (amount as given; no VAT applied). */
export function formatDkkDa(amount: number): string {
  const rounded = Math.round(amount);
  const normalized = Object.is(rounded, -0) ? 0 : rounded;
  return `${normalizeDaMinus(normalized.toLocaleString("da-DK"))}\u00a0kr.`;
}

/** `72,4 øre/kWh` with a non-breaking space and Unicode minus (amount in DKK/kWh as given; no VAT applied). */
export function formatOreDa(amountDkkPerKwh: number): string {
  return `${normalizeDaMinus((amountDkkPerKwh * 100).toFixed(1).replace(".", ","))}\u00a0øre/kWh`;
}

// ---------------------------------------------------------------------------------------------
// 2022 stress scenario
// ---------------------------------------------------------------------------------------------

/**
 * Actual 2022 monthly time-weighted day-ahead averages (DKK/kWh ekskl. moms) and the 2021 annual
 * mean used as the pre-crisis baseline. Source: Energi Data Service `Elspotprices`
 * (SpotPriceDKK / 1000), computed 2026-12-23 from hourly data 2021-01-01..2022-12-31 (DK time).
 */
const SPOT_2022_MONTHLY: Record<PriceArea, readonly number[]> = {
  DK1: [0.878, 0.842, 1.754, 1.217, 1.279, 1.595, 2.047, 3.398, 2.549, 1.019, 1.039, 1.857],
  DK2: [0.83, 0.746, 1.695, 1.137, 1.21, 1.586, 1.738, 3.346, 2.445, 1.018, 1.079, 1.851],
};
const SPOT_2021_ANNUAL_MEAN: Record<PriceArea, number> = { DK1: 0.6555, DK2: 0.6538 };

/**
 * 2022 stress multiple for a calendar month: actual 2022 monthly average ÷ 2021 annual mean.
 * Applied to the user's (de-seasonalized annual) spot anchor, so the scenario answers
 * "what if the next year repeats 2022's jump relative to the year before" (≈ 2.4–2.5× on average,
 * with the real 2022 intra-year shape). Not forced above P90 — it is whatever 2022 implies.
 */
export function getStress2022Multiple(month: number, area: PriceArea): number {
  const monthly = SPOT_2022_MONTHLY[area] ?? SPOT_2022_MONTHLY.DK1;
  const base = SPOT_2021_ANNUAL_MEAN[area] ?? SPOT_2021_ANNUAL_MEAN.DK1;
  const value = monthly[month - 1];
  return value !== undefined && base > 0 ? value / base : 2.5;
}

export const STRESS_2022_BASIS = "historical_2022_multiples" as const;

// ---------------------------------------------------------------------------------------------
// Verdict + text helpers
// ---------------------------------------------------------------------------------------------

/**
 * Maps the risk-profile-adjusted recommendation directly onto the verdict kind so
 * `verdictKind` and `recommendation` stay consistent across `cautious`, `balanced`,
 * and `opportunistic` profiles. Zero-consumption horizons always resolve to `"close"`.
 */
export function computeVerdictKind(params: {
  recommendation: "variable" | "fixed" | "neutral";
  zeroConsumption: boolean;
}): "variable" | "fixed" | "close" {
  if (params.zeroConsumption) {
    return "close";
  }
  if (params.recommendation === "variable") {
    return "variable";
  }
  if (params.recommendation === "fixed") {
    return "fixed";
  }
  return "close";
}

/**
 * Builds a horizon-aware elafgift bullet from the per-month rates actually used,
 * e.g. "1 øre/kWh inkl. moms (jan. 27–dec. 27) og 90 øre/kWh inkl. moms (jan. 28–dec. 28, antagelse)".
 */
export function buildElafgiftBullet(
  months: Array<{ monthKey: string; year: number; elafgiftExMoms: number }>,
  projectedAnnualKwh: number,
  override2028: boolean,
): string {
  if (months.length === 0) {
    return "Elafgift indgår i den fulde elregning.";
  }
  const segments: Array<{ from: string; to: string; rate: number; assumption: boolean }> = [];
  for (const m of months) {
    const last = segments[segments.length - 1];
    const assumption = override2028 || isElafgiftAssumption(m.year);
    if (last && Math.abs(last.rate - m.elafgiftExMoms) < 1e-9 && last.assumption === assumption) {
      last.to = m.monthKey;
    } else {
      segments.push({ from: m.monthKey, to: m.monthKey, rate: m.elafgiftExMoms, assumption });
    }
  }
  const parts = segments.map((seg) => {
    const oreIncl = Math.round(seg.rate * 1.25 * 1000) / 10;
    const oreText = `${oreIncl.toLocaleString("da-DK", { maximumFractionDigits: 1 })}\u00a0øre/kWh inkl. moms`;
    const range =
      seg.from === seg.to
        ? formatMonthLabelDa(seg.from)
        : `${formatMonthLabelDa(seg.from)}–${formatMonthLabelDa(seg.to)}`;
    return `${oreText} (${range}${seg.assumption ? ", antagelse" : ""})`;
  });
  const kwhText = `${Math.round(projectedAnnualKwh).toLocaleString("da-DK")}\u00a0kWh/år`;
  const prefix = override2028
    ? "2028-elafgift er valgt for hele prognosen"
    : `Ved ${kwhText} er elafgiften indregnet i den fulde elregning`;
  const assumptionNote = segments.some((s) => s.assumption)
    ? " Satsen fra 2028 er en antagelse (2025-niveauet 72\u00a0øre ekskl. moms), ikke vedtaget lov."
    : "";
  return `${prefix}: ${parts.join(" og ")}.${assumptionNote}`;
}
