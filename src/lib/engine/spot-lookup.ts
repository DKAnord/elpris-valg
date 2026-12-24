import type { Resolution, SpotPriceSeries } from "../../types/domain";

const HOUR_MS = 3_600_000;

/** Pre-indexed spot series for seamless hour <-> quarter matching. */
export interface SpotLookup {
  exact: Map<number, number>;
  hourSum: Map<number, number>;
  hourCount: Map<number, number>;
}

export function buildSpotLookup(series: SpotPriceSeries): SpotLookup {
  const exact = new Map<number, number>();
  const hourSum = new Map<number, number>();
  const hourCount = new Map<number, number>();
  for (const [ts, price] of series.points) {
    if (!Number.isFinite(price)) {
      continue;
    }
    exact.set(ts, price);
    const floorHour = Math.floor(ts / HOUR_MS) * HOUR_MS;
    hourSum.set(floorHour, (hourSum.get(floorHour) ?? 0) + price);
    hourCount.set(floorHour, (hourCount.get(floorHour) ?? 0) + 1);
  }
  return { exact, hourSum, hourCount };
}

/**
 * Resolves the spot price for a consumption interval:
 * - hourly consumption uses the hourly mean of any sub-hour (15-min) prices;
 * - quarter consumption uses the exact quarter price, falling back to the hourly mean.
 */
export function lookupSpot(
  lookup: SpotLookup,
  utcMs: number,
  resolution: Resolution,
): number | undefined {
  const floorHour = Math.floor(utcMs / HOUR_MS) * HOUR_MS;
  const hourCount = lookup.hourCount.get(floorHour) ?? 0;
  if (resolution === "hour") {
    if (hourCount > 1) {
      return (lookup.hourSum.get(floorHour) ?? 0) / hourCount;
    }
    const exact = lookup.exact.get(utcMs);
    if (exact === undefined && hourCount === 1) {
      return lookup.hourSum.get(floorHour);
    }
    return exact;
  }
  const exact = lookup.exact.get(utcMs);
  if (exact !== undefined) {
    return exact;
  }
  return hourCount > 0 ? (lookup.hourSum.get(floorHour) ?? 0) / hourCount : undefined;
}
