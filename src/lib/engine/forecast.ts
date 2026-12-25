import type { ForecastInput, ForecastResult } from "../../types/domain.ts";
import {
  formatMonthLabelDa,
  getDkMonthStartUtcMs,
  getDkTimeParts,
  getElafgiftExMoms,
  getEnerginetMonthlySubscriptionForYearExMoms,
  getEnerginetTariffExMoms,
  getGridMonthlySubscriptionExMoms,
  getGridTariffExMoms,
  getGridTariffPreset,
  isWinterMonth,
  TIE_THRESHOLD_DKK_EX_MOMS,
} from "./dk-rates.ts";
import {
  EV_EVENING_HOUR_WEIGHTS,
  HEAT_PUMP_HOUR_WEIGHTS,
  HEAT_PUMP_MONTH_SHARES,
  SOLAR_BATTERY_HOUR_WEIGHTS,
  SOLAR_MONTH_SHARES,
} from "./forecast-constants.ts";
import {
  buildElafgiftBullet,
  computeVerdictKind,
  countWeekdaysAndWeekends,
  formatDkkDa,
  formatOreDa,
  STRESS_2022_BASIS,
} from "./forecast-helpers.ts";
import { buildEmpiricalForecastProfile } from "./forecast-profile.ts";
import { MONTE_CARLO_PATHS, simulateForecastPaths, type MonthPlan } from "./forecast-sim.ts";

/**
 * Runs a deterministic seeded block-bootstrap Monte Carlo simulation (600 paths)
 * plus a historical 2022 energy crisis stress scenario across 12 or 24 months.
 *
 * Uses year-aware 2026 vs 2027 `DatahubPricelist` grid tariffs & Energinet `41004`
 * subscriptions per simulated month (or `customGridPreset` when synced via Eloverblik).
 */
export function runForecast(input: ForecastInput): ForecastResult {
  const {
    dataset,
    spotSeries,
    variableContract,
    fixedContract,
    gridOperatorId,
    customGridPreset,
    horizonMonths,
    expectedSpotAnchorDkkExMoms,
    riskProfile,
    modifiers,
  } = input;

  const area = spotSeries.area ?? dataset.priceArea;
  const gridPreset = customGridPreset ?? getGridTariffPreset(gridOperatorId);
  const useYearAwarePreset = !customGridPreset;
  const anchor = Math.max(0.05, expectedSpotAnchorDkkExMoms);

  const profile = buildEmpiricalForecastProfile({ dataset, spotSeries, anchor });

  // Determine deterministic forecast start month (first month after latest data timestamp).
  const latestUtcMs = Math.max(dataset.toUtcMs, spotSeries.toUtcMs);
  const latestParts = getDkTimeParts(latestUtcMs);
  const startYear = latestParts.month === 12 ? latestParts.year + 1 : latestParts.year;
  const startMonth = latestParts.month === 12 ? 1 : latestParts.month + 1;

  const monthPlans: MonthPlan[] = [];
  let totalProjectedKwh = 0;
  let totalWeightedCaptureNumerator = 0;

  for (let i = 0; i < horizonMonths; i++) {
    const offset = startMonth - 1 + i;
    const year = startYear + Math.floor(offset / 12);
    const month = (offset % 12) + 1;
    const monthKey = `${year}-${String(month).padStart(2, "0")}`;
    const label = formatMonthLabelDa(monthKey);
    const mIdx = month - 1;
    const sIdx = isWinterMonth(month) ? 1 : 0;
    const [weekdayDays, weekendDays] = countWeekdaysAndWeekends(year, month);
    const totalDays = weekdayDays + weekendDays;

    const hourly = [
      Float64Array.from(profile.baseProfile[mIdx][0]),
      Float64Array.from(profile.baseProfile[mIdx][1]),
    ];

    if (modifiers.evSmartNight) {
      const kwhPerDay = 2800 / 365;
      const perHour = kwhPerDay / 6;
      for (let h = 0; h <= 5; h++) {
        hourly[0][h] += perHour;
        hourly[1][h] += perHour;
      }
    }

    if (modifiers.evEveningUncontrolled) {
      const kwhPerDay = 2800 / 365;
      for (const [hourStr, weight] of Object.entries(EV_EVENING_HOUR_WEIGHTS)) {
        const h = Number.parseInt(hourStr, 10);
        hourly[0][h] += kwhPerDay * weight;
        hourly[1][h] += kwhPerDay * weight;
      }
    }

    if (modifiers.heatPump) {
      const monthHeatKwh = 4200 * HEAT_PUMP_MONTH_SHARES[mIdx];
      const dayHeatKwh = monthHeatKwh / totalDays;
      for (let h = 0; h < 24; h++) {
        const add = dayHeatKwh * HEAT_PUMP_HOUR_WEIGHTS[h];
        hourly[0][h] += add;
        hourly[1][h] += add;
      }
    }

    if (modifiers.solarBattery) {
      const monthSolarKwh = 2200 * SOLAR_MONTH_SHARES[mIdx];
      const daySolarKwh = monthSolarKwh / totalDays;
      for (const [hourStr, weight] of Object.entries(SOLAR_BATTERY_HOUR_WEIGHTS)) {
        const h = Number.parseInt(hourStr, 10);
        const shave = daySolarKwh * weight;
        hourly[0][h] = Math.max(0, hourly[0][h] - shave);
        hourly[1][h] = Math.max(0, hourly[1][h] - shave);
      }
    }

    const midUtcMs = getDkMonthStartUtcMs(year, month) + 14 * 86_400_000;
    const energinetRate = getEnerginetTariffExMoms(midUtcMs);
    const energinetSub = getEnerginetMonthlySubscriptionForYearExMoms(year);
    const elafgiftRate = getElafgiftExMoms(midUtcMs, modifiers.elafgift2028);
    const hourFactors = profile.seasonHourFactors[sIdx];
    const scheduleYear = useYearAwarePreset ? year : undefined;

    let monthKwh = 0;
    let monthSpotWeighted = 0;
    let monthGridVol = 0;

    for (let w = 0; w < 2; w++) {
      const dayCount = w === 0 ? weekdayDays : weekendDays;
      for (let h = 0; h < 24; h++) {
        const cellKwh = hourly[w][h] * dayCount;
        monthKwh += cellKwh;
        monthSpotWeighted += cellKwh * hourFactors[h];
        monthGridVol += cellKwh * getGridTariffExMoms(gridPreset, month, h, scheduleYear);
      }
    }

    const captureFactor = monthKwh > 0 ? monthSpotWeighted / monthKwh : 1;
    const effectiveCaptureFactor = captureFactor * profile.interdayFlexFactor;
    const gridSub = getGridMonthlySubscriptionExMoms(gridPreset, scheduleYear);
    const gridAndTaxExMoms =
      monthGridVol + gridSub + energinetSub + monthKwh * (energinetRate + elafgiftRate);
    const fixedEnergyExMoms =
      monthKwh * fixedContract.fixedPriceDkkExMoms +
      fixedContract.subscriptionMonthlyDkkExMoms;

    totalProjectedKwh += monthKwh;
    totalWeightedCaptureNumerator += monthKwh * effectiveCaptureFactor;

    monthPlans.push({
      monthIndex: i,
      monthKey,
      label,
      year,
      month,
      kwh: monthKwh,
      captureFactor,
      effectiveCaptureFactor,
      baseSpotFactor: profile.spotSeasonFactors[mIdx],
      gridAndTaxExMoms,
      fixedEnergyExMoms,
      varSubExMoms: variableContract.subscriptionMonthlyDkkExMoms,
      surchargeExMoms: variableContract.surchargeDkkExMoms,
      elafgiftExMoms: elafgiftRate,
    });
  }

  const years = horizonMonths / 12;
  const projectedAnnualKwh = totalProjectedKwh / years;
  const projectedCaptureRatioPct =
    totalProjectedKwh > 0 ? (totalWeightedCaptureNumerator / totalProjectedKwh) * 100 : 100;

  const seedKey = [
    dataset.id,
    area,
    horizonMonths,
    Math.round(anchor * 10000),
    dataset.points.length,
    Math.round((dataset.points[0]?.kwh ?? 0) * 100),
  ].join("|");

  const sim = simulateForecastPaths({
    seedKey,
    horizonMonths,
    anchor,
    area,
    monthPlans,
    profile,
  });

  const zeroConsumption = !(totalProjectedKwh > 1e-9);
  const {
    meanPathVar,
    probVariableWinsPct,
    p90VarTotal,
    stress2022VarTotal,
    totalFixedEnergy,
    meanSimulatedSpotExMoms,
    avgSpotQuantilesExMoms,
  } = sim;

  const expectedRiskPremiumDkkYrExMoms = (totalFixedEnergy - meanPathVar) / years;
  const downsideProtectionDkkYrExMoms = Math.max(0, (p90VarTotal - totalFixedEnergy) / years);
  const totalFixedSub = fixedContract.subscriptionMonthlyDkkExMoms * horizonMonths;
  let totalVarSub = 0;
  for (const plan of monthPlans) {
    totalVarSub += plan.varSubExMoms;
  }
  const perKwh = (amount: number): number => (zeroConsumption ? 0 : amount / totalProjectedKwh);
  const breakEvenFixedPriceExMoms = perKwh(meanPathVar - totalFixedSub);

  let recommendation: "variable" | "fixed" | "neutral" = "neutral";
  if (zeroConsumption) {
    recommendation = "neutral";
  } else if (riskProfile === "cautious") {
    if (
      expectedRiskPremiumDkkYrExMoms <= 900 ||
      (probVariableWinsPct < 65 && downsideProtectionDkkYrExMoms > 1000) ||
      (expectedRiskPremiumDkkYrExMoms <= 1800 &&
        downsideProtectionDkkYrExMoms > expectedRiskPremiumDkkYrExMoms * 1.2)
    ) {
      recommendation = "fixed";
    } else if (expectedRiskPremiumDkkYrExMoms > 2200 && probVariableWinsPct >= 75) {
      recommendation = "variable";
    }
  } else if (riskProfile === "balanced") {
    if (
      probVariableWinsPct >= 58 ||
      (probVariableWinsPct >= 55 && expectedRiskPremiumDkkYrExMoms >= 250)
    ) {
      recommendation = "variable";
    } else if (probVariableWinsPct <= 40 || expectedRiskPremiumDkkYrExMoms <= -300) {
      recommendation = "fixed";
    }
  } else {
    if (probVariableWinsPct >= 52 && expectedRiskPremiumDkkYrExMoms >= 0) {
      recommendation = "variable";
    } else if (probVariableWinsPct <= 35 && expectedRiskPremiumDkkYrExMoms < -400) {
      recommendation = "fixed";
    }
  }

  const verdictKind = computeVerdictKind({ recommendation, zeroConsumption });

  const premiumYr = expectedRiskPremiumDkkYrExMoms;
  const premiumMo = premiumYr / 12;
  const absPremiumYr = Math.abs(premiumYr);
  const absPremiumMo = Math.abs(premiumMo);
  const winRounded = Math.round(probVariableWinsPct);
  const p90DiffYr = (totalFixedEnergy - p90VarTotal) / years;
  const stressDiffYr = (totalFixedEnergy - stress2022VarTotal) / years;
  const stressCostYr = formatDkkDa(Math.max(0, -stressDiffYr));

  let recommendationHeadline: string;
  if (zeroConsumption) {
    recommendationHeadline =
      "Intet forbrug i perioden – variabel og fast pris kan ikke skelnes";
  } else if (recommendation === "variable") {
    recommendationHeadline = `Variabel pris passer bedst – du sparer typisk ${formatDkkDa(absPremiumMo)}/md. (${formatDkkDa(absPremiumYr)}/år ekskl. moms)`;
  } else if (recommendation === "fixed") {
    recommendationHeadline =
      premiumYr > 0
        ? `Fastpris giver ro i maven for ca. ${formatDkkDa(premiumMo)}/md. i forsikringspris (ekskl. moms)`
        : `Fastpris slår også det forventede spotforløb med ${formatDkkDa(absPremiumMo)}/md. (ekskl. moms)`;
  } else {
    recommendationHeadline = `Meget tæt løb – forskellen svarer til ca. ${formatDkkDa(absPremiumMo)}/md. ekskl. moms`;
  }

  const spotText = `snit-spot: ${formatOreDa(meanSimulatedSpotExMoms)}, median/P50: ${formatOreDa(avgSpotQuantilesExMoms.p50)} ekskl. moms`;
  const tieThresholdText = formatDkkDa(TIE_THRESHOLD_DKK_EX_MOMS);
  const probDetails = zeroConsumption
    ? `forløb inden for ±${tieThresholdText} ekskl. moms tæller som uafgjort`
    : `forløb inden for ±${tieThresholdText} ekskl. moms tæller som uafgjort; break-even energipris for fastpris: ${formatOreDa(breakEvenFixedPriceExMoms)} ekskl. moms`;
  const bullets: string[] = [
    premiumYr >= 0
      ? `Forsikringspris: Fastpris koster forventet ${formatDkkDa(premiumYr)}/år (${formatDkkDa(premiumMo)}/md. ekskl. moms) ekstra i forhold til gennemsnittet af de ${MONTE_CARLO_PATHS} scenarier (${spotText}).`
      : `Forventet rabat: Fastpris er ${formatDkkDa(absPremiumYr)}/år (${formatDkkDa(absPremiumMo)}/md. ekskl. moms) billigere end gennemsnittet af de ${MONTE_CARLO_PATHS} scenarier (${spotText}).`,
    `Sandsynlighed: Variabel pris er billigst i ${winRounded}\u00a0% af de ${MONTE_CARLO_PATHS} simulerede forløb over ${horizonMonths}\u00a0mdr. (${probDetails}).`,
    downsideProtectionDkkYrExMoms > 0
      ? `Udsat ved dyrt år (P90): Fastpris beskytter mod op til ${formatDkkDa(downsideProtectionDkkYrExMoms)}/år (${formatDkkDa(downsideProtectionDkkYrExMoms / 12)}/md.) i merpris – og ved en gentagelse af 2022 (faktiske 2022-priser ift. 2021-niveau) ca. ${stressCostYr}/år.`
      : `Selv i det høje P90-scenarie sparer du stadig ${formatDkkDa(p90DiffYr)}/år på variabel pris; kun en gentagelse af 2022 (faktiske 2022-priser ift. 2021-niveau) truer (${stressCostYr}/år mod fastpris).`,
    buildElafgiftBullet(monthPlans, projectedAnnualKwh, modifiers.elafgift2028),
  ];

  const warnings: string[] = [];
  if (zeroConsumption) {
    warnings.push(
      "Datasættet indeholder intet forbrug, så prognosen kan ikke vurdere variabel mod fast pris.",
    );
  }

  return {
    horizonMonths,
    projectedAnnualKwh,
    scenarios: sim.scenarios,
    monthlyBands: sim.monthlyBands,
    probVariableWinsPct,
    expectedRiskPremiumDkkYrExMoms,
    downsideProtectionDkkYrExMoms,
    breakEvenFixedPriceExMoms,
    recommendation,
    recommendationHeadline,
    bullets,
    projectedCaptureRatioPct,
    interdayFlexPct: profile.interdayFlexPct,
    meanSimulatedSpotExMoms,
    verdictKind,
    fixedRateUsedExMoms: fixedContract.fixedPriceDkkExMoms,
    breakEvenEnergyRateExMoms: breakEvenFixedPriceExMoms,
    variableAvgPriceInclSubExMoms: perKwh(meanPathVar),
    variableAvgPriceExclSubExMoms: perKwh(meanPathVar - totalVarSub),
    fixedAvgPriceInclSubExMoms: perKwh(totalFixedEnergy),
    fixedAvgPriceExclSubExMoms: zeroConsumption ? 0 : fixedContract.fixedPriceDkkExMoms,
    avgSpotQuantilesExMoms,
    stress2022Basis: STRESS_2022_BASIS,
    warnings,
  };
}
