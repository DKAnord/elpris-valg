import type {
  BacktestResult,
  DiurnalHourRow,
  FixedContractConfig,
  GridTariffPreset,
  MonthlyComparisonRow,
  PriceArea,
  PricePeriod,
  SeasonSplitRow,
  VariableContractConfig,
} from "../../types/domain.ts";
import {
  buildLockInWindows,
  determineWinner,
  type LockInPricing,
} from "./backtest-periods.ts";
import {
  formatMonthLabelDa,
  getEnerginetMonthlySubscriptionForYearExMoms,
  getGridMonthlySubscriptionExMoms,
  getHoursInDkMonth,
  isPeakHour,
} from "./dk-rates.ts";

export interface MonthAccumulator {
  monthKey: string;
  year: number;
  month: number;
  kwh: number;
  coveredHours: number;
  varVolEnergyExMoms: number;
  fixVolEnergyExMoms: number;
  gridVolExMoms: number;
  energinetVolExMoms: number;
  elafgiftExMoms: number;
  spotTimeSum: number;
  spotKwhSum: number;
  elafgiftTimeSum: number;
  isWinter: boolean;
}

export interface DiurnalAccumulator {
  totalKwh: number;
  coveredHours: number;
  spotTimeSum: number;
  gridTariffTimeSum: number;
  varEnergyExMoms: number;
  fixEnergyExMoms: number;
}

export function finalizeBacktestResult(params: {
  fromUtcMs: number;
  toUtcMs: number;
  area: PriceArea;
  gridPreset: GridTariffPreset;
  useYearAwarePreset: boolean;
  variableContract: VariableContractConfig;
  fixedContract: FixedContractConfig;
  fixPeriods: PricePeriod[] | null;
  fixedLockMonths: number | null;
  monthAccMap: Map<string, MonthAccumulator>;
  diurnalAcc: DiurnalAccumulator[];
  totalConsumptionPoints: number;
  matchedPoints: number;
  fixedFallbackPoints: number;
  totalKwh: number;
  totalCoveredHours: number;
  totalSpotTimeSum: number;
  totalSpotKwhSum: number;
  varVolEnergyTotal: number;
  fixVolEnergyTotal: number;
  gridVolTotal: number;
  energinetVolTotal: number;
  elafgiftTotal: number;
}): BacktestResult {
  const {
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
  } = params;

  const sortedMonthAccs = Array.from(monthAccMap.values()).sort((a, b) =>
    a.monthKey.localeCompare(b.monthKey),
  );

  let varSubTotal = 0;
  let fixSubTotal = 0;
  let gridSubTotal = 0;
  let energinetSubTotal = 0;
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
    const mGridSub =
      getGridMonthlySubscriptionExMoms(gridPreset, useYearAwarePreset ? m.year : undefined) *
      fraction;
    const mEnerginetSub = getEnerginetMonthlySubscriptionForYearExMoms(m.year) * fraction;

    varSubTotal += mVarSub;
    fixSubTotal += mFixSub;
    gridSubTotal += mGridSub;
    energinetSubTotal += mEnerginetSub;

    const variableEnergyExMoms = m.varVolEnergyExMoms + mVarSub;
    const fixedEnergyExMoms = m.fixVolEnergyExMoms + mFixSub;
    const gridAndTaxExMoms =
      m.gridVolExMoms + mGridSub + m.energinetVolExMoms + mEnerginetSub + m.elafgiftExMoms;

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
      elafgiftExMoms: m.coveredHours > 0 ? m.elafgiftTimeSum / m.coveredHours : 0,
    };
  });

  winterSplit.avgSpotExMoms = winterCoveredHours > 0 ? winterSpotTimeSum / winterCoveredHours : 0;
  summerSplit.avgSpotExMoms = summerCoveredHours > 0 ? summerSpotTimeSum / summerCoveredHours : 0;

  const diurnal: DiurnalHourRow[] = diurnalAcc.map((d, dkHour) => {
    const timeShare = totalCoveredHours > 0 ? d.coveredHours / totalCoveredHours : 0;
    return {
      dkHour,
      avgKwh: d.coveredHours > 0 ? d.totalKwh / d.coveredHours : 0,
      totalKwh: d.totalKwh,
      avgSpotExMoms: d.coveredHours > 0 ? d.spotTimeSum / d.coveredHours : 0,
      avgGridTariffExMoms: d.coveredHours > 0 ? d.gridTariffTimeSum / d.coveredHours : 0,
      isPeak: isPeakHour(dkHour),
      variableCostExMoms: d.varEnergyExMoms + varSubTotal * timeShare,
      fixedCostExMoms: d.fixEnergyExMoms + fixSubTotal * timeShare,
    };
  });

  const variableEnergyExMoms = varVolEnergyTotal + varSubTotal;
  const fixedEnergyExMoms = fixVolEnergyTotal + fixSubTotal;
  const gridExMoms = gridVolTotal + gridSubTotal;
  const energinetExMoms = energinetVolTotal + energinetSubTotal;
  const elafgiftExMoms = elafgiftTotal;
  const nonEnergyTotal = gridExMoms + energinetExMoms + elafgiftExMoms;

  const variableFullExMoms = variableEnergyExMoms + nonEnergyTotal;
  const fixedFullExMoms = fixedEnergyExMoms + nonEnergyTotal;

  const diffExMoms = fixedEnergyExMoms - variableEnergyExMoms;
  const diffPctEnergy = fixedEnergyExMoms > 0 ? (diffExMoms / fixedEnergyExMoms) * 100 : 0;
  const diffPctFull = fixedFullExMoms > 0 ? (diffExMoms / fixedFullExMoms) * 100 : 0;

  const unweightedAvgSpotExMoms = totalCoveredHours > 0 ? totalSpotTimeSum / totalCoveredHours : 0;
  const weightedAvgSpotExMoms = totalKwh > 0 ? totalSpotKwhSum / totalKwh : unweightedAvgSpotExMoms;
  const captureRatioValid = totalKwh > 0 && unweightedAvgSpotExMoms > 0.01;
  const captureRatioPct = captureRatioValid
    ? (weightedAvgSpotExMoms / unweightedAvgSpotExMoms) * 100
    : 100;

  const effectiveVariableRateExMoms = totalKwh > 0 ? variableEnergyExMoms / totalKwh : 0;
  const effectiveFixedRateExMoms = totalKwh > 0 ? fixedEnergyExMoms / totalKwh : 0;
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
