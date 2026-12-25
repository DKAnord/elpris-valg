import type {
  BacktestResult,
  ConsumptionDataset,
  FixedContractConfig,
  GridOperatorId,
  GridTariffPreset,
  SpotPriceSeries,
  VariableContractConfig,
} from "../../types/domain.ts";
import {
  finalizeBacktestResult,
  type DiurnalAccumulator,
  type MonthAccumulator,
} from "./backtest-aggregate.ts";
import {
  findBestPeriodRate,
  resolveFixedLockMonths,
  resolvePeriodRate,
  type ResolvedPeriodResult,
} from "./backtest-periods.ts";
import {
  getDkMonthStartUtcMs,
  getDkTimeParts,
  getElafgiftExMoms,
  getEnerginetTariffExMoms,
  getGridTariffExMoms,
  getGridTariffPreset,
  isWinterMonth,
} from "./dk-rates.ts";
import { buildSpotLookup, lookupSpot } from "./spot-lookup.ts";

export { resolveFixedLockMonths, resolvePeriodRate };
export { TIE_THRESHOLD, TIE_THRESHOLD_DKK_EX_MOMS, getTieThresholdDkk } from "./dk-rates.ts";

/**
 * Compares variable (spot + surcharge) vs. fixed electricity contracts over historical
 * consumption and spot prices. Handles both `hour` and `quarter` resolutions seamlessly
 * and strictly enforces apples-to-apples equality on grid tariffs, Energinet tariffs,
 * elafgift, and subscriptions.
 */
export function runBacktest(params: {
  dataset: ConsumptionDataset;
  spotSeries: SpotPriceSeries;
  variableContract: VariableContractConfig;
  fixedContract: FixedContractConfig;
  gridOperatorId: GridOperatorId;
  /** Optional Eloverblik-synced or pinned grid tariff schedule override. */
  customGridPreset?: GridTariffPreset | null;
  fromUtcMs?: number;
  toUtcMs?: number;
}): BacktestResult {
  const {
    dataset,
    spotSeries,
    variableContract,
    fixedContract,
    gridOperatorId,
    customGridPreset,
  } = params;

  const fromUtcMs = params.fromUtcMs ?? dataset.fromUtcMs;
  const toUtcMs = params.toUtcMs ?? dataset.toUtcMs;
  const area = spotSeries.area ?? dataset.priceArea;
  const gridPreset = customGridPreset ?? getGridTariffPreset(gridOperatorId);
  const useYearAwarePreset = !customGridPreset;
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
  let energinetVolTotal = 0;
  let elafgiftTotal = 0;

  for (const pt of dataset.points) {
    if (pt.utcMs < fromUtcMs || pt.utcMs > toUtcMs) continue;
    totalConsumptionPoints += 1;
    if (!Number.isFinite(pt.kwh)) continue;

    const spotPrice = lookupSpot(spotLookup, pt.utcMs, dataset.resolution);
    if (spotPrice === undefined) continue;

    matchedPoints += 1;
    const parts = getDkTimeParts(pt.utcMs);
    const kwh = pt.kwh;

    const surchargeRate = varPeriods
      ? resolvePeriodRate(varPeriods, pt.utcMs, area, variableContract.surchargeDkkExMoms)
      : variableContract.surchargeDkkExMoms;

    let fixedRate = fixedContract.fixedPriceDkkExMoms;
    if (fixPeriods) {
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
        if (segRes.matchedPeriod) resolvedFix = segRes;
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
      if (!resolvedFix.matchedPeriod) fixedFallbackPoints += 1;
    }

    const gridRate = getGridTariffExMoms(
      gridPreset,
      parts.month,
      parts.hour,
      useYearAwarePreset ? parts.year : undefined,
    );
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
    energinetVolTotal += energinetCost;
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
        energinetVolExMoms: 0,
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
    mAcc.energinetVolExMoms += energinetCost;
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

  return finalizeBacktestResult({
    fromUtcMs,
    toUtcMs,
    area,
    gridPreset,
    useYearAwarePreset,
    variableContract,
    fixedContract,
    fixPeriods,
    fixedLockMonths,
    monthAccMap,
    diurnalAcc,
    totalConsumptionPoints,
    matchedPoints,
    fixedFallbackPoints,
    totalKwh,
    totalCoveredHours,
    totalSpotTimeSum,
    totalSpotKwhSum,
    varVolEnergyTotal,
    fixVolEnergyTotal,
    gridVolTotal,
    energinetVolTotal,
    elafgiftTotal,
  });
}
