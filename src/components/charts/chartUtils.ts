/**
 * Pure helpers shared by the SVG charts (ticks, label thinning, Danish
 * number/unit formatting with non-breaking spaces).
 */

export const NBSP = "\u00a0";
/** Word joiner – prevents line breaks around "/" in "kr./år". */
const WJ = "\u2060";

/** Minimum on-screen font size (CSS px) for any chart text. */
export const CHART_FONT_PX = 12;
export const CHART_FONT_SMALL_PX = 11;

/**
 * Replace the regular space between a number and its unit with a
 * non-breaking space and glue "kr./år", "kr./md." so they never wrap.
 */
export function nbsp(text: string): string {
  return text
    .replace(
      /(\d) (kr\.|øre|kWh|%|mdr\.|md\.|år|MB|KB|dage|stk\.|sek\.|måneder|t\b)/g,
      `$1${NBSP}$2`,
    )
    .replace(/\/(år|md\.|kWh|time|t\b)/g, `${WJ}/${WJ}$1`);
}

/** Danish number formatting without depending on locale data quirks. */
export function formatDa(value: number, decimals = 0): string {
  const safe = Number.isFinite(value) ? value : 0;
  const s = new Intl.NumberFormat("da-DK", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(Math.abs(safe) < 1e-9 ? 0 : safe);
  // Use a proper minus sign for negative numbers.
  return s.replace(/^-/, "−");
}

/** Signed amount like "+1.511 kr." / "−820 kr." with NBSP. */
export function formatSignedKr(value: number, decimals = 0): string {
  const rounded = Number(value.toFixed(decimals));
  const sign = rounded > 0 ? "+" : rounded < 0 ? "−" : "";
  return `${sign}${formatDa(Math.abs(value), decimals)}${NBSP}kr.`;
}

/** Round a raw step to a "nice" 1/2/2.5/5 × 10^n value. */
export function niceStep(rawStep: number): number {
  if (!Number.isFinite(rawStep) || rawStep <= 0) return 1;
  const exp = Math.floor(Math.log10(rawStep));
  const base = 10 ** exp;
  const f = rawStep / base;
  let nice: number;
  if (f <= 1) nice = 1;
  else if (f <= 2) nice = 2;
  else if (f <= 2.5) nice = 2.5;
  else if (f <= 5) nice = 5;
  else nice = 10;
  return nice * base;
}

export interface NiceScale {
  min: number;
  max: number;
  step: number;
  ticks: number[];
}

/**
 * Compute round ticks covering [min, max] with roughly `targetCount`
 * intervals. Always includes 0 if the domain spans it.
 */
export function niceScale(
  rawMin: number,
  rawMax: number,
  targetCount = 4,
): NiceScale {
  let lo = Number.isFinite(rawMin) ? rawMin : 0;
  let hi = Number.isFinite(rawMax) ? rawMax : 1;
  if (hi < lo) [lo, hi] = [hi, lo];
  if (hi - lo < 1e-9) {
    hi = lo + (Math.abs(lo) > 0 ? Math.abs(lo) * 0.5 : 1);
  }
  const step = niceStep((hi - lo) / Math.max(1, targetCount));
  const min = Math.floor(lo / step + 1e-9) * step;
  const max = Math.ceil(hi / step - 1e-9) * step;
  const ticks: number[] = [];
  for (let v = min; v <= max + step * 1e-6; v += step) {
    ticks.push(Math.abs(v) < step * 1e-6 ? 0 : Number(v.toPrecision(12)));
  }
  return { min, max, step, ticks };
}

/** Decimals needed to show a tick step without noise (e.g. 0.25 → 2). */
export function decimalsForStep(step: number): number {
  if (step >= 1) return 0;
  const s = step.toPrecision(6).replace(/0+$/, "");
  const idx = s.indexOf(".");
  return idx === -1 ? 0 : Math.min(3, s.length - idx - 1);
}

/**
 * Pick which category indices get an x-axis label so labels are at least
 * `minSpacingPx` apart. The last index is only added if it does not crowd
 * the previous label.
 */
export function pickLabelIndices(
  count: number,
  plotWidthPx: number,
  minSpacingPx: number,
): number[] {
  if (count <= 0) return [];
  if (count === 1) return [0];
  const slot = plotWidthPx / count;
  const step = Math.max(1, Math.ceil(minSpacingPx / Math.max(1, slot)));
  const out: number[] = [];
  for (let i = 0; i < count; i += step) out.push(i);
  const last = count - 1;
  const prev = out[out.length - 1];
  if (prev !== last && (last - prev) * slot >= minSpacingPx) out.push(last);
  return out;
}

/** Clamp an index into [0, count-1]; returns null for empty series. */
export function clampIndex(idx: number, count: number): number | null {
  if (count <= 0) return null;
  return Math.max(0, Math.min(count - 1, idx));
}

// ---------------------------------------------------------------------------
// Forecast verdict (UI fallback until engine exposes `verdictKind`)
// ---------------------------------------------------------------------------

export type VerdictKind = "variable" | "fixed" | "close";

export interface VerdictInput {
  verdictKind?: VerdictKind;
  recommendation: "variable" | "fixed" | "neutral";
  probVariableWinsPct: number;
  /** Positive = fixed costs more than expected variable per year (ex moms). */
  expectedRiskPremiumDkkYrExMoms: number;
  /** Fixed-side cost per year (ex moms), used for the 3 % threshold. */
  annualFixedCostExMoms: number;
}

/**
 * Close race only if |P50 diff| < max(150 kr, 3 % of fixed cost) AND the win
 * probability is between 35 % and 65 %. Uses engine `verdictKind` if present.
 */
export function resolveVerdictKind(input: VerdictInput): VerdictKind {
  if (input.verdictKind) return input.verdictKind;
  const absDiff = Math.abs(input.expectedRiskPremiumDkkYrExMoms);
  const threshold = Math.max(150, 0.03 * Math.max(0, input.annualFixedCostExMoms));
  const p = input.probVariableWinsPct;
  const isClose = absDiff < threshold && p >= 35 && p <= 65;
  if (isClose) return "close";
  if (input.recommendation === "variable" || input.recommendation === "fixed") {
    return input.recommendation;
  }
  if (p >= 65) return "variable";
  if (p <= 35) return "fixed";
  return input.expectedRiskPremiumDkkYrExMoms > 0 ? "variable" : "fixed";
}
