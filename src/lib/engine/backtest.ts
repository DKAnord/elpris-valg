import type {
  BacktestResult,
  ConsumptionDataset,
  DiurnalHourRow,
  FixedContractConfig,
  GridOperatorId,
  LockInWindow,
  MonthlyComparisonRow,
  PriceArea,
  PricePeriod,
  SeasonSplitRow,
  SpotPriceSeries,
  VariableContractConfig,
} from "../../types/domain";
import {
  formatMonthLabelDa,
  getDkMonthStartUtcMs,
  getDkTimeParts,
  getElafgiftExMoms,
  getEnerginetTariffExMoms,
  getGridTariffExMoms,
  getGridTariffPreset,
  getHoursInDkMonth,
  isPeakHour,
  isWinterMonth,
  TIE_THRESHOLD_DKK_EX_MOMS,
} from "./dk-rates";
import { buildSpotLookup, lookupSpot } from "./spot-lookup";

/** Re-exported for convenience; the canonical definition lives in `dk-rates.ts` (DKK ekskl. moms). */
export { TIE_THRESHOLD, TIE_THRESHOLD_DKK_EX_MOMS, getTieThresholdDkk } from "./dk-rates";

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

interface ResolvedPeriodResult {
  rate: number;
  matchedPeriod: boolean;
}

function findBestPeriodRate(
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
 *
 * Resolution rules:
 * 1. Filters to periods matching `area` exactly or having omitted `region`.
 * 2. Matches `[fromUtcMs, toUtcMs)` bounds when specified (inclusive start, exclusive end).
 * 3. Prefers region-specific periods over global ones; among ties, prefers the narrowest
 *    bounded span and then the latest `fromUtcMs`.
 * 4. If no period matches `utcMs`, returns `fallback` explicitly rather than extrapolating
 *    an unrelated historical or future price period.
 */
export function resolvePeriodRate(
  periods: PricePeriod[],
  utcMs: number,
  area: PriceArea,
  fallback: number,
): number {
  return findBestPeriodRate(periods, utcMs, area, fallback).rate;
}

interface MonthAccumulator {
  monthKey: string;
  year: number;
  month: number;
  kwh: number;
  coveredHours: number;
  varVolEnergyExMoms: number;
  fixVolEnergyExMoms: number;
  gridVolExMoms: number;
  energinetExMoms: number;
  elafgiftExMoms: number;
  spotTimeSum: number;
  spotKwhSum: number;
  elafgiftTimeSum: number;
  isWinter: boolean;
}

interface DiurnalAccumulator {
  totalKwh: number;
  coveredHours: number;
  spotTimeSum: number;
  gridTariffTimeSum: number;
  varEnergyExMoms: number;
  fixEnergyExMoms: number;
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

function determineWinner(diffExMoms: number): "variable" | "fixed" | "tie" {
  if (Math.abs(diffExMoms) < TIE_THRESHOLD_DKK_EX_MOMS) {
    return "tie";
  }
  return diffExMoms > 0 ? "variable" : "fixed";
}

interface LockInPricing {
  /** Historical fixed-price periods, or null when a single flat rate is used. */
  fixPeriods: PricePeriod[] | null;
  /** True when the fixed price floats with each period (quarterly/monthly products). */
  rolling: boolean;
  /** Months each signed fixed price stays locked before re-signing (null when rolling or flat). */
  fixedLockMonths: number | null;
  area: PriceArea;
  fallbackRate: number;
  fixedSubscriptionMonthly: number;
  fromUtcMs: number;
}

function buildLockInWindows(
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

    // A locked product holds the signing-month rate for each `fixedLockMonths` segment inside the
    // window, then re-signs at the next segment start. Only rolling quarterly/monthly products float per period.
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

/**
 * Compares variable (spot + surcharge) vs. fixed electricity contracts over historical
 * consumption and spot prices. Handles both `hour` and `quarter` resolutions seamlessly
 * (including mixed pre/post-Oct-2025 Energi Data Service series) and strictly enforces
 * apples-to-apples equality on grid tariffs, Energinet tariffs, elafgift, and grid subscription.
 */
export function runBacktest(params: {
  dataset: ConsumptionDataset;
  spotSeries: SpotPriceSeries;
  variableContract: VariableContractConfig;
  fixedContract: FixedContractConfig;
  gridOperatorId: GridOperatorId;
  fromUtcMs?: number;
  toUtcMs?: number;
}): BacktestResult {
  const {
    dataset,
    spotSeries,
    variableContract,
    fixedContract,
    gridOperatorId,
  } = params;

  const fromUtcMs = params.fromUtcMs ?? dataset.fromUtcMs;
  const toUtcMs = params.toUtcMs ?? dataset.toUtcMs;
  const area = spotSeries.area ?? dataset.priceArea;
  const gridPreset = getGridTariffPreset(gridOperatorId);
  const dtHours = dataset.resolution === "quarter" ? 0.25 : 1;

  const spotLookup = buildSpotLookup(spotSeries);

  const varPeriods =
    variableContract.mode === "product" &&
    variableContract.product?.surchargePeriods.length
      ? variableContract.product.surchargePeriods
      : null;

  const fixPeriods =
    fixedContract.useHistoricalPeriods &&
    fixedContract.mode === "product" &&
    fixedContract.product?.fixedPricePeriods.length
      ? fixedContract.product.fixedPricePeriods
      : null;
  const fixedLockMonths = fixPeriods ? resolveFixedLockMonths(fixedContract) : null;
  const fromParts = getDkTimeParts(fromUtcMs);
  const lockStartMonthIdx = fromParts.year * 12 + (fromParts.month - 1);
  const lockSegmentCache = new Map<number, ResolvedPeriodResult>();

  const monthAccMap = new Map<string, MonthAccumulator>();
  const diurnalAcc: DiurnalAccumulator[] = Array.from({ length: 24 }, () => ({
    totalKwh: 0,
    coveredHours: 0,
    spotTimeSum: 0,
    gridTariffTimeSum: 0,
    varEnergyExMoms: 0,
    fixEnergyExMoms: 0,
  }));

  let totalConsumptionPoints = 0;
  let matchedPoints = 0;
  let fixedFallbackPoints = 0;
  let totalKwh = 0;
  let totalCoveredHours = 0;
  let totalSpotTimeSum = 0;
  let totalSpotKwhSum = 0;

  let varVolEnergyTotal = 0;
  let fixVolEnergyTotal = 0;
  let gridVolTotal = 0;
  let energinetTotal = 0;
  let elafgiftTotal = 0;

  for (const pt of dataset.points) {
    if (pt.utcMs < fromUtcMs || pt.utcMs > toUtcMs) {
      continue;
    }
    totalConsumptionPoints += 1;

    if (!Number.isFinite(pt.kwh)) {
      continue;
    }

    const spotPrice = lookupSpot(spotLookup, pt.utcMs, dataset.resolution);
    if (spotPrice === undefined) {
      continue;
    }

    matchedPoints += 1;
    const parts = getDkTimeParts(pt.utcMs);
    const kwh = pt.kwh;

    const surchargeRate = varPeriods
      ? resolvePeriodRate(
          varPeriods,
          pt.utcMs,
          area,
          variableContract.surchargeDkkExMoms,
        )
      : variableContract.surchargeDkkExMoms;

    let fixedRate = fixedContract.fixedPriceDkkExMoms;
    if (fixPeriods) {
      // Locked products: re-sign every `fixedLockMonths` from the backtest start and pay the
      // price valid at each signing for the whole segment. Rolling products resolve per hour.
      let resolvedFix: ResolvedPeriodResult | null = null;
      if (fixedLockMonths !== null) {
        const monthIdx = parts.year * 12 + (parts.month - 1);
        const segment = Math.max(0, Math.floor((monthIdx - lockStartMonthIdx) / fixedLockMonths));
        let segRes = lockSegmentCache.get(segment);
        if (!segRes) {
          const segMonthIdx = lockStartMonthIdx + segment * fixedLockMonths;
          const segStartUtcMs =
            segment === 0
              ? fromUtcMs
              : getDkMonthStartUtcMs(Math.floor(segMonthIdx / 12), (segMonthIdx % 12) + 1);
          segRes = findBestPeriodRate(
            fixPeriods,
            segStartUtcMs,
            area,
            fixedContract.fixedPriceDkkExMoms,
          );
          lockSegmentCache.set(segment, segRes);
        }
        if (segRes.matchedPeriod) {
          resolvedFix = segRes;
        }
      }
      if (!resolvedFix) {
        resolvedFix = findBestPeriodRate(
          fixPeriods,
          pt.utcMs,
          area,
          fixedContract.fixedPriceDkkExMoms,
        );
      }
      fixedRate = resolvedFix.rate;
      if (!resolvedFix.matchedPeriod) {
        fixedFallbackPoints += 1;
      }
    }

    const gridRate = getGridTariffExMoms(gridPreset, parts.month, parts.hour);
    const energinetRate = getEnerginetTariffExMoms(pt.utcMs);
    const elafgiftRate = getElafgiftExMoms(pt.utcMs);

    const varCost = kwh * (spotPrice + surchargeRate);
    const fixCost = kwh * fixedRate;
    const gridCost = kwh * gridRate;
    const energinetCost = kwh * energinetRate;
    const elafgiftCost = kwh * elafgiftRate;

    totalKwh += kwh;
    totalCoveredHours += dtHours;
    totalSpotTimeSum += spotPrice * dtHours;
    totalSpotKwhSum += spotPrice * kwh;

    varVolEnergyTotal += varCost;
    fixVolEnergyTotal += fixCost;
    gridVolTotal += gridCost;
    energinetTotal += energinetCost;
    elafgiftTotal += elafgiftCost;

    let mAcc = monthAccMap.get(parts.monthKey);
    if (!mAcc) {
      mAcc = {
        monthKey: parts.monthKey,
        year: parts.year,
        month: parts.month,
        kwh: 0,
        coveredHours: 0,
        varVolEnergyExMoms: 0,
        fixVolEnergyExMoms: 0,
        gridVolExMoms: 0,
        energinetExMoms: 0,
        elafgiftExMoms: 0,
        spotTimeSum: 0,
        spotKwhSum: 0,
        elafgiftTimeSum: 0,
        isWinter: isWinterMonth(parts.month),
      };
      monthAccMap.set(parts.monthKey, mAcc);
    }

    mAcc.kwh += kwh;
    mAcc.coveredHours += dtHours;
    mAcc.varVolEnergyExMoms += varCost;
    mAcc.fixVolEnergyExMoms += fixCost;
    mAcc.gridVolExMoms += gridCost;
    mAcc.energinetExMoms += energinetCost;
    mAcc.elafgiftExMoms += elafgiftCost;
    mAcc.spotTimeSum += spotPrice * dtHours;
    mAcc.spotKwhSum += spotPrice * kwh;
    mAcc.elafgiftTimeSum += elafgiftRate * dtHours;

    const dAcc = diurnalAcc[parts.hour];
    dAcc.totalKwh += kwh;
    dAcc.coveredHours += dtHours;
    dAcc.spotTimeSum += spotPrice * dtHours;
    dAcc.gridTariffTimeSum += gridRate * dtHours;
    dAcc.varEnergyExMoms += varCost;
    dAcc.fixEnergyExMoms += fixCost;
  }

  const sortedMonthAccs = Array.from(monthAccMap.values()).sort((a, b) =>
    a.monthKey.localeCompare(b.monthKey),
  );

  let varSubTotal = 0;
  let fixSubTotal = 0;
  let gridSubTotal = 0;
  let monthsCount = 0;
  let runningCumulativeDiff = 0;

  const monthFractions = new Map<string, number>();

  const winterSplit: SeasonSplitRow = {
    season: "winter",
    label: "Vinter (okt.–mar.)",
    kwh: 0,
    variableEnergyExMoms: 0,
    fixedEnergyExMoms: 0,
    gridAndTaxExMoms: 0,
    avgSpotExMoms: 0,
  };
  const summerSplit: SeasonSplitRow = {
    season: "summer",
    label: "Sommer (apr.–sep.)",
    kwh: 0,
    variableEnergyExMoms: 0,
    fixedEnergyExMoms: 0,
    gridAndTaxExMoms: 0,
    avgSpotExMoms: 0,
  };

  let winterSpotTimeSum = 0;
  let winterCoveredHours = 0;
  let summerSpotTimeSum = 0;
  let summerCoveredHours = 0;

  const monthly: MonthlyComparisonRow[] = sortedMonthAccs.map((m) => {
    const hoursInMonth = getHoursInDkMonth(m.year, m.month);
    const fraction = Math.min(1, m.coveredHours / Math.max(1, hoursInMonth));
    monthFractions.set(m.monthKey, fraction);
    monthsCount += fraction;

    const mVarSub = variableContract.subscriptionMonthlyDkkExMoms * fraction;
    const mFixSub = fixedContract.subscriptionMonthlyDkkExMoms * fraction;
    const mGridSub = gridPreset.monthlySubscriptionDkkExMoms * fraction;

    varSubTotal += mVarSub;
    fixSubTotal += mFixSub;
    gridSubTotal += mGridSub;

    const variableEnergyExMoms = m.varVolEnergyExMoms + mVarSub;
    const fixedEnergyExMoms = m.fixVolEnergyExMoms + mFixSub;
    const gridAndTaxExMoms =
      m.gridVolExMoms + mGridSub + m.energinetExMoms + m.elafgiftExMoms;

    const variableFullExMoms = variableEnergyExMoms + gridAndTaxExMoms;
    const fixedFullExMoms = fixedEnergyExMoms + gridAndTaxExMoms;
    runningCumulativeDiff += fixedEnergyExMoms - variableEnergyExMoms;

    const targetSplit = m.isWinter ? winterSplit : summerSplit;
    targetSplit.kwh += m.kwh;
    targetSplit.variableEnergyExMoms += variableEnergyExMoms;
    targetSplit.fixedEnergyExMoms += fixedEnergyExMoms;
    targetSplit.gridAndTaxExMoms += gridAndTaxExMoms;
    if (m.isWinter) {
      winterSpotTimeSum += m.spotTimeSum;
      winterCoveredHours += m.coveredHours;
    } else {
      summerSpotTimeSum += m.spotTimeSum;
      summerCoveredHours += m.coveredHours;
    }

    return {
      monthKey: m.monthKey,
      label: formatMonthLabelDa(m.monthKey),
      kwh: m.kwh,
      variableEnergyExMoms,
      fixedEnergyExMoms,
      gridAndTaxExMoms,
      variableFullExMoms,
      fixedFullExMoms,
      cumulativeDiffExMoms: runningCumulativeDiff,
      avgSpotExMoms: m.coveredHours > 0 ? m.spotTimeSum / m.coveredHours : 0,
      weightedSpotExMoms: m.kwh > 0 ? m.spotKwhSum / m.kwh : 0,
      avgFixedExMoms: m.kwh > 0 ? m.fixVolEnergyExMoms / m.kwh : 0,
      elafgiftExMoms:
        m.coveredHours > 0 ? m.elafgiftTimeSum / m.coveredHours : 0,
    };
  });

  winterSplit.avgSpotExMoms =
    winterCoveredHours > 0 ? winterSpotTimeSum / winterCoveredHours : 0;
  summerSplit.avgSpotExMoms =
    summerCoveredHours > 0 ? summerSpotTimeSum / summerCoveredHours : 0;

  // Allocate supplier subscription uniformly across covered hours so diurnal sums reconcile exactly.
  const diurnal: DiurnalHourRow[] = diurnalAcc.map((d, dkHour) => {
    const timeShare =
      totalCoveredHours > 0 ? d.coveredHours / totalCoveredHours : 0;
    return {
      dkHour,
      avgKwh: d.coveredHours > 0 ? d.totalKwh / d.coveredHours : 0,
      totalKwh: d.totalKwh,
      avgSpotExMoms: d.coveredHours > 0 ? d.spotTimeSum / d.coveredHours : 0,
      avgGridTariffExMoms:
        d.coveredHours > 0 ? d.gridTariffTimeSum / d.coveredHours : 0,
      isPeak: isPeakHour(dkHour),
      variableCostExMoms: d.varEnergyExMoms + varSubTotal * timeShare,
      fixedCostExMoms: d.fixEnergyExMoms + fixSubTotal * timeShare,
    };
  });

  const variableEnergyExMoms = varVolEnergyTotal + varSubTotal;
  const fixedEnergyExMoms = fixVolEnergyTotal + fixSubTotal;
  const gridExMoms = gridVolTotal + gridSubTotal;
  const energinetExMoms = energinetTotal;
  const elafgiftExMoms = elafgiftTotal;
  const nonEnergyTotal = gridExMoms + energinetExMoms + elafgiftExMoms;

  const variableFullExMoms = variableEnergyExMoms + nonEnergyTotal;
  const fixedFullExMoms = fixedEnergyExMoms + nonEnergyTotal;

  const diffExMoms = fixedEnergyExMoms - variableEnergyExMoms;
  const diffPctEnergy =
    fixedEnergyExMoms > 0 ? (diffExMoms / fixedEnergyExMoms) * 100 : 0;
  const diffPctFull =
    fixedFullExMoms > 0 ? (diffExMoms / fixedFullExMoms) * 100 : 0;

  const unweightedAvgSpotExMoms =
    totalCoveredHours > 0 ? totalSpotTimeSum / totalCoveredHours : 0;
  const weightedAvgSpotExMoms =
    totalKwh > 0 ? totalSpotKwhSum / totalKwh : unweightedAvgSpotExMoms;
  const captureRatioValid = totalKwh > 0 && unweightedAvgSpotExMoms > 0.01;
  const captureRatioPct = captureRatioValid
    ? (weightedAvgSpotExMoms / unweightedAvgSpotExMoms) * 100
    : 100;

  const effectiveVariableRateExMoms =
    totalKwh > 0 ? variableEnergyExMoms / totalKwh : 0;
  const effectiveFixedRateExMoms =
    totalKwh > 0 ? fixedEnergyExMoms / totalKwh : 0;
  const breakEvenFixedPriceExMoms =
    totalKwh > 0 ? (variableEnergyExMoms - fixSubTotal) / totalKwh : 0;

  const fixedEffectiveAvgRateExMoms =
    totalKwh > 0 ? fixVolEnergyTotal / totalKwh : fixedContract.fixedPriceDkkExMoms;
  const lockPricing: LockInPricing = {
    fixPeriods,
    rolling: fixPeriods !== null && fixedLockMonths === null,
    fixedLockMonths,
    area,
    fallbackRate: fixedContract.fixedPriceDkkExMoms,
    fixedSubscriptionMonthly: fixedContract.subscriptionMonthlyDkkExMoms,
    fromUtcMs,
  };

  const warnings: string[] = [];
  if (matchedPoints === 0) {
    warnings.push(
      "Ingen forbrugstimer matchede de hentede spotpriser i den valgte periode.",
    );
  } else if (matchedPoints < totalConsumptionPoints) {
    const rawPct = (matchedPoints / totalConsumptionPoints) * 100;
    const pctText =
      rawPct >= 99.5
        ? Math.min(99.9, Math.floor(rawPct * 10) / 10).toFixed(1).replace(".", ",")
        : String(Math.round(rawPct));
    warnings.push(
      `Delvis dækning: ${matchedPoints.toLocaleString("da-DK")} af ${totalConsumptionPoints.toLocaleString("da-DK")} forbrugspunkter (${pctText}\u00a0%) matchede spotpriser.`,
    );
  }
  if (fixPeriods && fixedFallbackPoints > 0 && matchedPoints > 0) {
    const fallbackPct = Math.round((fixedFallbackPoints / matchedPoints) * 100);
    warnings.push(
      `Fastprisaftalen dækkede ikke hele historikken – ${fallbackPct}\u00a0% af timerne faldt tilbage på din valgte fastpris.`,
    );
  }
  if (matchedPoints > 0 && monthsCount < 11.5) {
    warnings.push(
      "Perioden dækker under 12\u00a0måneder, så sæsonforskelle mellem vinter og sommer kan skævvride sammenligningen.",
    );
  }

  return {
    fromUtcMs,
    toUtcMs,
    matchedPoints,
    totalConsumptionPoints,
    totalKwh,
    monthsCount,
    variableEnergyExMoms,
    fixedEnergyExMoms,
    gridExMoms,
    energinetExMoms,
    elafgiftExMoms,
    variableFullExMoms,
    fixedFullExMoms,
    diffExMoms,
    diffPctEnergy,
    diffPctFull,
    winner: determineWinner(diffExMoms),
    unweightedAvgSpotExMoms,
    weightedAvgSpotExMoms,
    captureRatioPct,
    captureRatioValid,
    breakEvenFixedPriceExMoms,
    effectiveVariableRateExMoms,
    effectiveFixedRateExMoms,
    monthly,
    diurnal,
    seasons: [winterSplit, summerSplit],
    lockIn6m: buildLockInWindows(monthly, monthFractions, 6, lockPricing),
    lockIn12m: buildLockInWindows(monthly, monthFractions, 12, lockPricing),
    warnings,
    fixedPriceSource: fixPeriods ? "periods" : "flat",
    fixedEffectiveAvgRateExMoms,
    breakEvenEnergyRateExMoms: breakEvenFixedPriceExMoms,
    variableAvgPriceInclSubExMoms: effectiveVariableRateExMoms,
    variableAvgPriceExclSubExMoms: totalKwh > 0 ? varVolEnergyTotal / totalKwh : 0,
    fixedAvgPriceInclSubExMoms: effectiveFixedRateExMoms,
    fixedAvgPriceExclSubExMoms: fixedEffectiveAvgRateExMoms,
    fixedLockMonths,
  };
}
