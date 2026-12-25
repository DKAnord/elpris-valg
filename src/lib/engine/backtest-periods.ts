import type {
  FixedContractConfig,
  LockInWindow,
  MonthlyComparisonRow,
  PriceArea,
  PricePeriod,
} from "../../types/domain.ts";
import { getDkMonthStartUtcMs, TIE_THRESHOLD_DKK_EX_MOMS } from "./dk-rates.ts";

const DEFAULT_LOCK_MONTHS = 12;
const MAX_LOCK_MONTHS = 36;

/**
 * Number of months a signed fixed price stays locked when pricing from historical periods.
 * `period`/`quarterly`/`monthly` products float with the published period price (null = no lock);
 * otherwise prefers `fixedTermMonths`, then `bindingMonths`, else `DEFAULT_LOCK_MONTHS`.
 */
export function resolveFixedLockMonths(fixedContract: FixedContractConfig): number | null {
  const product = fixedContract.product;
  if (
    product?.fixedPriceKind === "period" ||
    product?.rateLockType === "quarterly" ||
    product?.rateLockType === "monthly"
  ) {
    return null;
  }
  const termMonths = product?.fixedTermMonths;
  if (termMonths !== null && termMonths !== undefined && Number.isFinite(termMonths) && termMonths > 0) {
    return Math.min(MAX_LOCK_MONTHS, Math.round(termMonths));
  }
  const binding = product?.bindingMonths;
  if (binding !== null && binding !== undefined && Number.isFinite(binding) && binding > 0) {
    return Math.min(MAX_LOCK_MONTHS, Math.round(binding));
  }
  return DEFAULT_LOCK_MONTHS;
}

export interface ResolvedPeriodResult {
  rate: number;
  matchedPeriod: boolean;
}

export function findBestPeriodRate(
  periods: PricePeriod[],
  utcMs: number,
  area: PriceArea,
  fallback: number,
): ResolvedPeriodResult {
  if (periods.length === 0) {
    return { rate: fallback, matchedPeriod: false };
  }

  let bestPeriod: PricePeriod | null = null;
  let bestIsExactRegion = false;
  let bestSpan = Number.POSITIVE_INFINITY;
  let bestFrom = Number.NEGATIVE_INFINITY;

  for (const period of periods) {
    if (period.region !== undefined && period.region !== area) {
      continue;
    }
    if (period.fromUtcMs !== undefined && utcMs < period.fromUtcMs) {
      continue;
    }
    if (period.toUtcMs !== undefined && utcMs >= period.toUtcMs) {
      continue;
    }

    const isExactRegion = period.region === area;
    const span =
      period.fromUtcMs !== undefined && period.toUtcMs !== undefined
        ? period.toUtcMs - period.fromUtcMs
        : Number.POSITIVE_INFINITY;
    const fromVal = period.fromUtcMs ?? Number.NEGATIVE_INFINITY;

    const isBetter =
      bestPeriod === null ||
      (isExactRegion && !bestIsExactRegion) ||
      (isExactRegion === bestIsExactRegion && span < bestSpan) ||
      (isExactRegion === bestIsExactRegion && span === bestSpan && fromVal > bestFrom);

    if (isBetter) {
      bestPeriod = period;
      bestIsExactRegion = isExactRegion;
      bestSpan = span;
      bestFrom = fromVal;
    }
  }

  if (bestPeriod === null) {
    return { rate: fallback, matchedPeriod: false };
  }

  return { rate: bestPeriod.amountDkkExMoms, matchedPeriod: true };
}

/**
 * Resolves the applicable rate from a list of `PricePeriod` entries for `utcMs` and `area`.
 */
export function resolvePeriodRate(
  periods: PricePeriod[],
  utcMs: number,
  area: PriceArea,
  fallback: number,
): number {
  return findBestPeriodRate(periods, utcMs, area, fallback).rate;
}

function getNextMonthKey(monthKey: string): string {
  const [yStr, mStr] = monthKey.split("-");
  const y = Number.parseInt(yStr ?? "1970", 10);
  const m = Number.parseInt(mStr ?? "1", 10);
  if (m === 12) {
    return `${y + 1}-01`;
  }
  return `${y}-${String(m + 1).padStart(2, "0")}`;
}

export function determineWinner(diffExMoms: number): "variable" | "fixed" | "tie" {
  if (Math.abs(diffExMoms) < TIE_THRESHOLD_DKK_EX_MOMS) {
    return "tie";
  }
  return diffExMoms > 0 ? "variable" : "fixed";
}

export interface LockInPricing {
  fixPeriods: PricePeriod[] | null;
  rolling: boolean;
  fixedLockMonths: number | null;
  area: PriceArea;
  fallbackRate: number;
  fixedSubscriptionMonthly: number;
  fromUtcMs: number;
}

export function buildLockInWindows(
  monthly: MonthlyComparisonRow[],
  monthFractions: Map<string, number>,
  durationMonths: 6 | 12,
  pricing: LockInPricing,
): LockInWindow[] {
  const windows: LockInWindow[] = [];
  if (monthly.length < durationMonths) {
    return windows;
  }

  for (let i = 0; i <= monthly.length - durationMonths; i++) {
    let valid = true;
    let kwh = 0;
    let variableEnergyExMoms = 0;
    let rollingFixedEnergyExMoms = 0;

    for (let j = 0; j < durationMonths; j++) {
      const row = monthly[i + j];
      const frac = monthFractions.get(row.monthKey) ?? 0;
      if (frac < 0.5) {
        valid = false;
        break;
      }
      if (j > 0) {
        const expectedKey = getNextMonthKey(monthly[i + j - 1].monthKey);
        if (row.monthKey !== expectedKey) {
          valid = false;
          break;
        }
      }
      kwh += row.kwh;
      variableEnergyExMoms += row.variableEnergyExMoms;
      rollingFixedEnergyExMoms += row.fixedEnergyExMoms;
    }

    if (!valid) {
      continue;
    }

    let fixedEnergyExMoms = rollingFixedEnergyExMoms;
    let lockedFixedRateExMoms: number | undefined;
    if (pricing.fixPeriods && !pricing.rolling) {
      const lockStep = pricing.fixedLockMonths ?? durationMonths;
      let segFixedEnergyExMoms = 0;
      const segCache = new Map<number, ResolvedPeriodResult>();
      for (let j = 0; j < durationMonths; j++) {
        const segment = Math.floor(j / lockStep);
        let segRes = segCache.get(segment);
        if (!segRes) {
          const segRow = monthly[i + segment * lockStep];
          const [syStr, smStr] = segRow.monthKey.split("-");
          const segMonthStartUtcMs = getDkMonthStartUtcMs(
            Number.parseInt(syStr, 10),
            Number.parseInt(smStr, 10),
          );
          const segStartUtcMs =
            segment === 0 ? Math.max(pricing.fromUtcMs, segMonthStartUtcMs) : segMonthStartUtcMs;
          segRes = findBestPeriodRate(
            pricing.fixPeriods,
            segStartUtcMs,
            pricing.area,
            pricing.fallbackRate,
          );
          segCache.set(segment, segRes);
        }
        const row = monthly[i + j];
        const frac = monthFractions.get(row.monthKey) ?? 0;
        if (segRes.matchedPeriod) {
          segFixedEnergyExMoms += row.kwh * segRes.rate + pricing.fixedSubscriptionMonthly * frac;
        } else {
          segFixedEnergyExMoms += row.fixedEnergyExMoms;
        }
      }
      const firstSeg = segCache.get(0);
      if (firstSeg?.matchedPeriod) {
        lockedFixedRateExMoms = firstSeg.rate;
      }
      fixedEnergyExMoms = segFixedEnergyExMoms;
    } else if (!pricing.fixPeriods) {
      lockedFixedRateExMoms = pricing.fallbackRate;
    }

    const diffExMoms = fixedEnergyExMoms - variableEnergyExMoms;
    windows.push({
      startMonth: monthly[i].monthKey,
      endMonth: monthly[i + durationMonths - 1].monthKey,
      durationMonths,
      kwh,
      variableEnergyExMoms,
      fixedEnergyExMoms,
      diffExMoms,
      winner: determineWinner(diffExMoms),
      lockedFixedRateExMoms,
    });
  }

  return windows;
}
