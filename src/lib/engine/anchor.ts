import type { SpotPriceSeries } from "../../types/domain";
import { getDkTimeParts } from "./dk-rates";

const DAY_MS = 86_400_000;

/** Typical Danish spot price seasonality across months 1..12 (average ≈ 1.000). */
export const DK_SPOT_SEASON_WEIGHTS = [
  1.22, 1.18, 1.05, 0.9, 0.8, 0.76, 0.74, 0.86, 0.95, 1.02, 1.18, 1.34,
] as const;

/**
 * Regime-aware default weights for the expected-spot anchor.
 * Recent months dominate (a rising/falling market moves the anchor quickly), while the
 * 36-month mean only damps noise. Weights sum to 1.
 */
export const ANCHOR_WEIGHTS = {
  last3mDeseasonalized: 0.4,
  last12m: 0.4,
  last36m: 0.2,
} as const;

export const ANCHOR_MIN_DKK_EX_MOMS = 0.05;
export const ANCHOR_MAX_DKK_EX_MOMS = 3;

export interface SpotAnchorBreakdown {
  /** Recommended anchor (annual-average, de-seasonalized level) in DKK/kWh ekskl. moms. */
  anchorDkkExMoms: number;
  /** Time-weighted mean of the last ~91 days divided by their mean seasonal weight. */
  last3mDeseasonalizedDkkExMoms: number;
  /** Raw time-weighted mean of the last ~91 days (not de-seasonalized). */
  last3mRawDkkExMoms: number;
  last12mDkkExMoms: number;
  last36mDkkExMoms: number;
  weights: typeof ANCHOR_WEIGHTS;
  /** Short Danish explanation of the method (for tooltips / methodology footer). */
  explanationDa: string;
}

interface WindowStats {
  mean: number;
  seasonWeightMean: number;
  count: number;
}

function windowStats(series: SpotPriceSeries, fromUtcMs: number): WindowStats {
  let sum = 0;
  let seasonSum = 0;
  let count = 0;
  for (const [ts, price] of series.points) {
    if (ts < fromUtcMs || !Number.isFinite(price)) {
      continue;
    }
    sum += price;
    seasonSum += DK_SPOT_SEASON_WEIGHTS[getDkTimeParts(ts).month - 1];
    count += 1;
  }
  return {
    mean: count > 0 ? sum / count : Number.NaN,
    seasonWeightMean: count > 0 ? seasonSum / count : 1,
    count,
  };
}

/**
 * Computes a regime-aware expected-spot anchor from a historical spot series.
 *
 * anchor = 0.4 × (last-3-month mean ÷ mean seasonal weight of those months)
 *        + 0.4 × last-12-month mean
 *        + 0.2 × last-36-month mean
 *
 * The 3-month term is de-seasonalized so a cold-quarter spike (Nov–Dec) is not mistaken for an
 * annual level, yet a genuine regime shift still moves the anchor within one quarter. No futures
 * data is used (no network calls); callers may still let users override the anchor.
 * Windows with no data fall back to the longest available mean. Result clamped to [0.05, 3.0].
 */
export function computeRegimeAwareAnchor(
  series: SpotPriceSeries | null,
  fallbackDkkExMoms = 0.62,
): SpotAnchorBreakdown {
  const empty: SpotAnchorBreakdown = {
    anchorDkkExMoms: fallbackDkkExMoms,
    last3mDeseasonalizedDkkExMoms: fallbackDkkExMoms,
    last3mRawDkkExMoms: fallbackDkkExMoms,
    last12mDkkExMoms: fallbackDkkExMoms,
    last36mDkkExMoms: fallbackDkkExMoms,
    weights: ANCHOR_WEIGHTS,
    explanationDa:
      "Ingen spotpriser tilgængelige – standardanker anvendt.",
  };
  if (!series || series.points.length === 0) {
    return empty;
  }

  const end = series.toUtcMs;
  const s36 = windowStats(series, end - 1095 * DAY_MS);
  if (s36.count === 0) {
    return empty;
  }
  const s12 = windowStats(series, end - 365 * DAY_MS);
  const s3 = windowStats(series, end - 91 * DAY_MS);

  const last36 = s36.mean;
  const last12 = s12.count > 0 ? s12.mean : last36;
  const last3Raw = s3.count > 0 ? s3.mean : last12;
  const last3Deseason =
    s3.count > 0 && s3.seasonWeightMean > 0 ? s3.mean / s3.seasonWeightMean : last12;

  const blended =
    ANCHOR_WEIGHTS.last3mDeseasonalized * last3Deseason +
    ANCHOR_WEIGHTS.last12m * last12 +
    ANCHOR_WEIGHTS.last36m * last36;
  const anchor = Math.min(
    ANCHOR_MAX_DKK_EX_MOMS,
    Math.max(ANCHOR_MIN_DKK_EX_MOMS, blended),
  );

  return {
    anchorDkkExMoms: anchor,
    last3mDeseasonalizedDkkExMoms: last3Deseason,
    last3mRawDkkExMoms: last3Raw,
    last12mDkkExMoms: last12,
    last36mDkkExMoms: last36,
    weights: ANCHOR_WEIGHTS,
    explanationDa:
      "Anker = 40\u00a0% seneste 3\u00a0mdr. (sæsonkorrigeret) + 40\u00a0% seneste 12\u00a0mdr. + 20\u00a0% seneste 36\u00a0mdr. Ingen terminspriser indgår.",
  };
}
