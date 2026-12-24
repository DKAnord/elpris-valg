/**
 * Consumption time-series normalization, deduplication, clipping, and quality diagnostics.
 */

import type {
  ConsumptionDataset,
  ConsumptionPoint,
  ConsumptionQuality,
  PriceArea,
  Resolution,
} from "../../types/domain";
import { getDkDateKey } from "./numbers-dates";

const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 86_400_000;
const DEFAULT_MAX_YEARS = 3;

export interface NormalizeConsumptionOptions {
  id: string;
  label: string;
  source: ConsumptionDataset["source"];
  priceArea: PriceArea;
  meteringPointId?: string;
  gridOperatorName?: string;
  /** Maximum trailing span anchored on the dataset's latest timestamp. Defaults to `3`. */
  maxYears?: number;
  /** Production/export kWh already excluded upstream during file parsing. */
  productionKwhExcluded?: number;
  /** Optional hint when upstream parser already observed mixed/specific cadence. */
  inputResolution?: Resolution | "day" | "mixed";
}

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function computeMedian(sortedValues: number[]): number {
  if (sortedValues.length === 0) return 0;
  const mid = Math.floor(sortedValues.length / 2);
  if (sortedValues.length % 2 === 1) return sortedValues[mid];
  return (sortedValues[mid - 1] + sortedValues[mid]) / 2;
}

function detectResolution(
  sortedPoints: ConsumptionPoint[],
  hint?: Resolution | "day" | "mixed",
): {
  qualityResolution: Resolution | "day" | "mixed";
  datasetResolution: Resolution;
  medianMin: number;
} {
  if (sortedPoints.length < 2) {
    const fallback = hint ?? "hour";
    return {
      qualityResolution: fallback,
      datasetResolution: fallback === "quarter" ? "quarter" : "hour",
      medianMin: fallback === "quarter" ? 15 : 60,
    };
  }

  const deltasMinutes: number[] = [];
  let quarterLikeCount = 0;
  let hourLikeCount = 0;

  for (let i = 1; i < sortedPoints.length; i++) {
    const deltaMin = (sortedPoints[i].utcMs - sortedPoints[i - 1].utcMs) / MS_PER_MINUTE;
    if (deltaMin <= 0) continue;
    deltasMinutes.push(deltaMin);
    if (deltaMin >= 10 && deltaMin <= 20) quarterLikeCount += 1;
    else if (deltaMin >= 45 && deltaMin <= 90) hourLikeCount += 1;
  }

  if (deltasMinutes.length === 0) {
    const fallback = hint ?? "hour";
    return {
      qualityResolution: fallback,
      datasetResolution: fallback === "quarter" ? "quarter" : "hour",
      medianMin: fallback === "quarter" ? 15 : 60,
    };
  }

  deltasMinutes.sort((a, b) => a - b);
  const medianMin = computeMedian(deltasMinutes);

  if (hint === "mixed") {
    return {
      qualityResolution: "mixed",
      datasetResolution: medianMin <= 20 ? "quarter" : "hour",
      medianMin,
    };
  }

  const totalDeltas = deltasMinutes.length;
  const hasSignificantMix =
    quarterLikeCount / totalDeltas >= 0.15 && hourLikeCount / totalDeltas >= 0.15;

  if (hasSignificantMix) {
    return {
      qualityResolution: "mixed",
      datasetResolution: medianMin <= 20 ? "quarter" : "hour",
      medianMin,
    };
  }

  if (medianMin < 10) {
    return { qualityResolution: "mixed", datasetResolution: "quarter", medianMin };
  }
  if (medianMin <= 20) {
    return { qualityResolution: "quarter", datasetResolution: "quarter", medianMin };
  }
  if (medianMin <= 90) {
    return { qualityResolution: "hour", datasetResolution: "hour", medianMin };
  }
  if (medianMin >= 1_200) {
    return { qualityResolution: "day", datasetResolution: "hour", medianMin };
  }

  return { qualityResolution: "mixed", datasetResolution: "hour", medianMin };
}

const STANDARD_STEP_MINUTES = [1, 5, 10, 15, 30, 60] as const;

function snapCadenceMs(deltaMs: number): number | null {
  const deltaMin = deltaMs / MS_PER_MINUTE;
  for (const stepMin of STANDARD_STEP_MINUTES) {
    if (deltaMin >= stepMin * 0.85 && deltaMin <= stepMin * 1.15) {
      return stepMin * MS_PER_MINUTE;
    }
  }
  return null;
}

/**
 * Counts gaps piecewise using local cadence so mixed hourly + 15-min files (and sub-15-min
 * HA series like 5-min readings) never mask missing months as 100 % coverage.
 */
function countPiecewiseGaps(clipped: ConsumptionPoint[], defaultStepMs: number): number {
  if (clipped.length < 2) return 0;
  let localStepMs = defaultStepMs;
  let pendingStepMs: number | null = null;
  let gapCount = 0;

  for (let i = 1; i < clipped.length; i++) {
    const deltaMs = clipped[i].utcMs - clipped[i - 1].utcMs;
    if (deltaMs <= 0) continue;

    const snapped = snapCadenceMs(deltaMs);
    if (snapped !== null && snapped <= localStepMs) {
      // Switching to a finer cadence (e.g. hourly -> 15-min) updates immediately on 2nd match
      // or right away if strictly finer and repeated; treat transition itself as non-gap.
      if (snapped === localStepMs) {
        pendingStepMs = null;
      } else if (pendingStepMs === snapped) {
        localStepMs = snapped;
        pendingStepMs = null;
      } else {
        pendingStepMs = snapped;
      }
      continue;
    }

    if (snapped !== null && snapped > localStepMs && snapped <= MS_PER_HOUR) {
      if (pendingStepMs === snapped) {
        localStepMs = snapped;
        pendingStepMs = null;
        continue;
      }
      pendingStepMs = snapped;
    } else {
      pendingStepMs = null;
    }

    if (deltaMs > localStepMs * 1.5) {
      gapCount += Math.max(1, Math.round(deltaMs / localStepMs) - 1);
    }
  }

  return gapCount;
}

function subtractYearsUtc(anchorUtcMs: number, years: number): number {
  const wholeYears = Math.floor(years);
  const fractionalYears = years - wholeYears;
  const d = new Date(anchorUtcMs);
  d.setUTCFullYear(d.getUTCFullYear() - wholeYears);
  if (fractionalYears > 0) {
    return d.getTime() - Math.round(fractionalYears * 365.25 * MS_PER_DAY);
  }
  return d.getTime();
}

/**
 * Normalizes raw consumption points into a clean, sorted, clipped `ConsumptionDataset`.
 *
 * Deduplication strategy:
 * - Identical `utcMs` timestamps keep the last value encountered (cleanly collapses
 *   overlapping exports / re-imported rows).
 * - Distinct UTC hours during Danish DST fall-back (`02:00` CEST vs `02:00` CET) have
 *   different `utcMs` values and are both preserved.
 *
 * Clipping strategy:
 * - Anchored on the dataset's own latest timestamp (`maxUtcMs`), never `Date.now()`, so
 *   historical archives older than 3 years are preserved instead of silently emptied.
 */
export function normalizeConsumptionPoints(
  points: ConsumptionPoint[],
  options: NormalizeConsumptionOptions,
): ConsumptionDataset {
  const byUtcMs = new Map<number, number>();
  let extraProductionExcluded = 0;

  for (const point of points) {
    if (!Number.isFinite(point.utcMs) || !Number.isFinite(point.kwh)) continue;
    if (point.kwh < 0) {
      extraProductionExcluded += Math.abs(point.kwh);
      continue;
    }
    byUtcMs.set(point.utcMs, point.kwh);
  }

  const productionKwhExcluded = roundTo(
    (options.productionKwhExcluded ?? 0) + extraProductionExcluded,
    3,
  );

  if (byUtcMs.size === 0) {
    const emptyQuality: ConsumptionQuality = {
      totalPoints: 0,
      coveredDays: 0,
      expectedHours: 0,
      coveragePct: 0,
      gapCount: 0,
      productionKwhExcluded,
      resolution: options.inputResolution ?? "hour",
      warning: "Ingen gyldige forbrugspunkter fundet i datasættet.",
    };
    return {
      id: options.id,
      label: options.label,
      source: options.source,
      priceArea: options.priceArea,
      meteringPointId: options.meteringPointId,
      gridOperatorName: options.gridOperatorName,
      points: [],
      resolution: options.inputResolution === "quarter" ? "quarter" : "hour",
      fromUtcMs: 0,
      toUtcMs: 0,
      quality: emptyQuality,
    };
  }

  const sortedAll: ConsumptionPoint[] = Array.from(byUtcMs.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([utcMs, kwh]) => ({ utcMs, kwh }));

  const maxYears =
    options.maxYears !== undefined && Number.isFinite(options.maxYears) && options.maxYears > 0
      ? options.maxYears
      : DEFAULT_MAX_YEARS;
  const maxUtcMs = sortedAll[sortedAll.length - 1].utcMs;
  const cutoffUtcMs = subtractYearsUtc(maxUtcMs, maxYears);
  const clipped = sortedAll.filter((p) => p.utcMs >= cutoffUtcMs);

  const fromUtcMs = clipped[0].utcMs;
  const toUtcMs = clipped[clipped.length - 1].utcMs;

  const { qualityResolution, datasetResolution, medianMin } = detectResolution(
    clipped,
    options.inputResolution,
  );

  const dkDays = new Set<string>();
  for (const point of clipped) {
    dkDays.add(getDkDateKey(point.utcMs));
  }
  const coveredDays = dkDays.size;

  const expectedHours = Math.max(1, Math.round((toUtcMs - fromUtcMs) / MS_PER_HOUR) + 1);

  let gapCount = 0;
  let actualCount = clipped.length;
  let expectedSlots = expectedHours;

  if (qualityResolution === "day") {
    actualCount = coveredDays;
    expectedSlots = Math.max(1, Math.round((toUtcMs - fromUtcMs) / MS_PER_DAY) + 1);
    for (let i = 1; i < clipped.length; i++) {
      const deltaMs = clipped[i].utcMs - clipped[i - 1].utcMs;
      if (deltaMs > MS_PER_DAY * 1.5) {
        gapCount += Math.max(1, Math.round(deltaMs / MS_PER_DAY) - 1);
      }
    }
  } else {
    const snappedMedian = snapCadenceMs(medianMin * MS_PER_MINUTE);
    const defaultStepMs =
      qualityResolution === "quarter"
        ? 15 * MS_PER_MINUTE
        : qualityResolution === "hour"
          ? MS_PER_HOUR
          : snappedMedian ?? (datasetResolution === "quarter" ? 15 * MS_PER_MINUTE : MS_PER_HOUR);
    gapCount = countPiecewiseGaps(clipped, defaultStepMs);
    expectedSlots = Math.max(1, actualCount + gapCount);
  }

  const coveragePct = Math.min(100, Math.max(0, roundTo((actualCount / expectedSlots) * 100, 1)));

  let warning: string | undefined;
  if (qualityResolution === "day") {
    warning =
      "Døgnværdier registreret: Data er på dagsniveau. Eksportér time- eller kvarterdata fra Eloverblik for præcis matchning mod spotpriser.";
  } else if (qualityResolution === "mixed") {
    const gapSuffix =
      gapCount > 0
        ? ` (${gapCount.toLocaleString("da-DK")}\u00a0manglende intervaller, ${coveragePct.toFixed(1).replace(".", ",")}\u00a0% dækning)`
        : "";
    warning = `Blandet tidsopløsning registreret: Filen indeholder skiftende intervaller${gapSuffix}. Tjek eventuelt eksporten fra Eloverblik for ensartet time- eller kvarterdata.`;
  } else if (coveragePct < 90 && gapCount > 0) {
    warning = `Manglende målepunkter: ${gapCount.toLocaleString("da-DK")}\u00a0manglende intervaller (${coveragePct.toFixed(1).replace(".", ",")}\u00a0% dækning).`;
  }

  const quality: ConsumptionQuality = {
    totalPoints: clipped.length,
    coveredDays,
    expectedHours,
    coveragePct,
    gapCount,
    productionKwhExcluded,
    resolution: qualityResolution,
    ...(warning ? { warning } : {}),
  };

  return {
    id: options.id,
    label: options.label,
    source: options.source,
    priceArea: options.priceArea,
    meteringPointId: options.meteringPointId,
    gridOperatorName: options.gridOperatorName,
    points: clipped,
    resolution: datasetResolution,
    fromUtcMs,
    toUtcMs,
    quality,
  };
}
