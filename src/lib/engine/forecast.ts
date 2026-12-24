import type {
  ForecastInput,
  ForecastMonthlyBand,
  ForecastResult,
  ForecastScenario,
} from "../../types/domain";
import { DK_SPOT_SEASON_WEIGHTS } from "./anchor";
import { buildSpotLookup, lookupSpot } from "./spot-lookup";
import {
  DEFAULT_SUMMER_SPOT_SHAPE,
  DEFAULT_WINTER_SPOT_SHAPE,
  DK_CONSUMPTION_SEASON_WEIGHTS,
  EV_EVENING_HOUR_WEIGHTS,
  HEAT_PUMP_HOUR_WEIGHTS,
  HEAT_PUMP_MONTH_SHARES,
  SOLAR_BATTERY_HOUR_WEIGHTS,
  SOLAR_MONTH_SHARES,
} from "./forecast-constants";
import {
  formatMonthLabelDa,
  getDkMonthStartUtcMs,
  getDkTimeParts,
  getElafgiftExMoms,
  getEnerginetTariffExMoms,
  getGridTariffExMoms,
  getGridTariffPreset,
  isWinterMonth,
  TIE_THRESHOLD_DKK_EX_MOMS,
} from "./dk-rates";
import {
  boxMuller,
  buildElafgiftBullet,
  clamp,
  computeVerdictKind,
  countWeekdaysAndWeekends,
  formatDkkDa,
  formatOreDa,
  getStress2022Multiple,
  hashSeed,
  mulberry32,
  quantileSorted,
  STRESS_2022_BASIS,
} from "./forecast-helpers";

const MONTE_CARLO_PATHS = 600;
const BLOCK_LENGTH_MONTHS = 3;
const MAX_EMP_STD = 0.45;
const MIN_INTERDAY_FLEX_FACTOR = 0.72;
const MAX_INTERDAY_FLEX_FACTOR = 1.12;
const INTERDAY_CONFIDENCE_DAYS = 90;
/**
 * Persistent per-path price-LEVEL uncertainty (log space). Within-year residuals alone give only
 * ~±10% bands on a 12-month average, while Danish annual averages moved +60% 2025→2026 and
 * +150% 2021→2022. Each path draws an initial level shock (anchor error, σ₀) plus a random walk
 * (σ per √year) that persists over the horizon, so 24-month bands are wider than 12-month bands.
 * Calibrated so P10–P90 of the 12-month average spot ≈ −30%/+35% around the mean.
 */
const LEVEL_SIGMA_INITIAL = 0.22;
const LEVEL_SIGMA_PER_SQRT_YEAR = 0.3;
const LEVEL_LOG_MIN = -1.4;
const LEVEL_LOG_MAX = 1.6;

/**
 * Runs a deterministic seeded block-bootstrap Monte Carlo simulation (600 paths)
 * plus a historical 2022 energy crisis stress scenario across 12 or 24 months.
 *
 * The PRNG seed excludes `riskProfile` and `fixedContract` so toggling risk profile
 * or adjusting offered fixed rate keeps the underlying simulated spot distribution steady.
 */
export function runForecast(input: ForecastInput): ForecastResult {
  const {
    dataset,
    spotSeries,
    variableContract,
    fixedContract,
    gridOperatorId,
    horizonMonths,
    expectedSpotAnchorDkkExMoms,
    riskProfile,
    modifiers,
  } = input;

  const area = spotSeries.area ?? dataset.priceArea;
  const gridPreset = getGridTariffPreset(gridOperatorId);
  const anchor = Math.max(0.05, expectedSpotAnchorDkkExMoms);
  const dtHours = dataset.resolution === "quarter" ? 0.25 : 1;

  // 1. Build empirical consumption profile: month (0..11) x isWeekend (0|1) x hour (0..23).
  const empSum = Array.from({ length: 12 }, () => [
    new Float64Array(24),
    new Float64Array(24),
  ]);
  const empCount = Array.from({ length: 12 }, () => [
    new Float64Array(24),
    new Float64Array(24),
  ]);
  const globalSum = [new Float64Array(24), new Float64Array(24)];
  const globalCount = [new Float64Array(24), new Float64Array(24)];

  for (const pt of dataset.points) {
    if (!Number.isFinite(pt.kwh) || pt.kwh < 0) {
      continue;
    }
    const parts = getDkTimeParts(pt.utcMs);
    const mIdx = parts.month - 1;
    const isWknd = parts.weekday === 0 || parts.weekday === 6 ? 1 : 0;
    empSum[mIdx][isWknd][parts.hour] += pt.kwh;
    empCount[mIdx][isWknd][parts.hour] += dtHours;
    globalSum[isWknd][parts.hour] += pt.kwh;
    globalCount[isWknd][parts.hour] += dtHours;
  }

  // Fallback global hour mean if a specific (isWknd, hour) bucket is empty.
  let overallSum = 0;
  let overallHours = 0;
  for (let w = 0; w < 2; w++) {
    for (let h = 0; h < 24; h++) {
      overallSum += globalSum[w][h];
      overallHours += globalCount[w][h];
    }
  }
  const overallHourMean = overallHours > 0 ? overallSum / overallHours : 0;

  // Partial-year correction: the global means above average only the OBSERVED months,
  // so they already carry those months' seasonal level. Divide by the hour-weighted mean season
  // weight of the observed months before re-applying the missing month's weight (e.g. summer-only
  // data no longer understates January by ~19%).
  let observedWeightNum = 0;
  let observedWeightDen = 0;
  for (let m = 0; m < 12; m++) {
    let monthHours = 0;
    for (let w = 0; w < 2; w++) {
      for (let h = 0; h < 24; h++) {
        monthHours += empCount[m][w][h];
      }
    }
    observedWeightNum += monthHours * DK_CONSUMPTION_SEASON_WEIGHTS[m];
    observedWeightDen += monthHours;
  }
  const observedWeightMean =
    observedWeightDen > 0 ? observedWeightNum / observedWeightDen : 1;

  const baseProfile = Array.from({ length: 12 }, (_, mIdx) => {
    const seasonScale = DK_CONSUMPTION_SEASON_WEIGHTS[mIdx] / observedWeightMean;
    return [0, 1].map((w) => {
      const arr = new Float64Array(24);
      for (let h = 0; h < 24; h++) {
        if (empCount[mIdx][w][h] > 0) {
          arr[h] = empSum[mIdx][w][h] / empCount[mIdx][w][h];
        } else if (globalCount[w][h] > 0) {
          arr[h] = (globalSum[w][h] / globalCount[w][h]) * seasonScale;
        } else {
          arr[h] = overallHourMean * seasonScale;
        }
      }
      return arr;
    });
  });

  // 2. Build empirical seasonal and hourly spot shapes (winter vs summer).
  // Compute within-year seasonality first so multi-year spot level shifts (e.g. 2024 -> 2026)
  // do not inflate Nov/Dec seasonal weights or masquerade as monthly volatility.
  const monthSpotSum = new Float64Array(12);
  const monthSpotCount = new Float64Array(12);
  const seasonHourSpotSum = [new Float64Array(24), new Float64Array(24)]; // 0=summer, 1=winter
  const seasonHourSpotCount = [new Float64Array(24), new Float64Array(24)];
  const monthlyChronMap = new Map<
    string,
    { sum: number; count: number; year: number; month: number }
  >();
  const spotLookup = buildSpotLookup(spotSeries);

  for (const [ts, price] of spotSeries.points) {
    if (!Number.isFinite(price)) {
      continue;
    }

    const parts = getDkTimeParts(ts);
    const mIdx = parts.month - 1;
    const sIdx = isWinterMonth(parts.month) ? 1 : 0;
    monthSpotSum[mIdx] += price;
    monthSpotCount[mIdx] += 1;
    seasonHourSpotSum[sIdx][parts.hour] += price;
    seasonHourSpotCount[sIdx][parts.hour] += 1;

    let entry = monthlyChronMap.get(parts.monthKey);
    if (!entry) {
      entry = { sum: 0, count: 0, year: parts.year, month: parts.month };
      monthlyChronMap.set(parts.monthKey, entry);
    }
    entry.sum += price;
    entry.count += 1;
  }

  // Group valid monthly averages (>= 120 points) by calendar year.
  const yearMonths = new Map<number, Array<{ month: number; mean: number }>>();
  let totalMonthAvgSum = 0;
  let totalMonthAvgCount = 0;
  for (const entry of monthlyChronMap.values()) {
    if (entry.count < 120) {
      continue;
    }
    const mMean = Math.max(0.05, entry.sum / entry.count);
    totalMonthAvgSum += mMean;
    totalMonthAvgCount += 1;
    let list = yearMonths.get(entry.year);
    if (!list) {
      list = [];
      yearMonths.set(entry.year, list);
    }
    list.push({ month: entry.month, mean: mMean });
  }
  const histSpotMean =
    totalMonthAvgCount > 0 ? totalMonthAvgSum / totalMonthAvgCount : anchor;

  const yearMeanMap = new Map<number, number>();
  for (const [year, entries] of yearMonths.entries()) {
    if (entries.length >= 6) {
      const yMean =
        entries.reduce((acc, e) => acc + e.mean, 0) / entries.length;
      yearMeanMap.set(year, Math.max(0.05, yMean));
    }
  }

  const monthRatioSum = new Float64Array(12);
  const monthRatioCount = new Float64Array(12);
  if (yearMeanMap.size > 0) {
    for (const [year, yMean] of yearMeanMap.entries()) {
      const entries = yearMonths.get(year) ?? [];
      for (const e of entries) {
        monthRatioSum[e.month - 1] += e.mean / yMean;
        monthRatioCount[e.month - 1] += 1;
      }
    }
  } else {
    // Fallback for sub-6-month datasets: compare each month to the overall valid-month mean.
    for (let m = 0; m < 12; m++) {
      if (monthSpotCount[m] >= 120 && histSpotMean > 0.05) {
        monthRatioSum[m] =
          Math.max(0.05, monthSpotSum[m] / monthSpotCount[m]) / histSpotMean;
        monthRatioCount[m] = 1;
      }
    }
  }

  const spotSeasonFactors = new Float64Array(12);
  let seasonFactorSum = 0;
  for (let m = 0; m < 12; m++) {
    if (monthRatioCount[m] > 0) {
      const empRatio = monthRatioSum[m] / monthRatioCount[m];
      spotSeasonFactors[m] = clamp(
        0.65 * empRatio + 0.35 * DK_SPOT_SEASON_WEIGHTS[m],
        0.65,
        1.5,
      );
    } else {
      spotSeasonFactors[m] = DK_SPOT_SEASON_WEIGHTS[m];
    }
    seasonFactorSum += spotSeasonFactors[m];
  }
  // Normalize seasonal factors to average exactly 1.00.
  for (let m = 0; m < 12; m++) {
    spotSeasonFactors[m] = (spotSeasonFactors[m] * 12) / seasonFactorSum;
  }

  const seasonHourFactors = [0, 1].map((sIdx) => {
    const fallback =
      sIdx === 1 ? DEFAULT_WINTER_SPOT_SHAPE : DEFAULT_SUMMER_SPOT_SHAPE;
    const raw = new Float64Array(24);
    let meanCount = 0;
    for (let h = 0; h < 24; h++) {
      meanCount += seasonHourSpotCount[sIdx][h];
    }
    if (meanCount >= 24 * 30) {
      let avg = 0;
      for (let h = 0; h < 24; h++) {
        avg +=
          seasonHourSpotCount[sIdx][h] > 0
            ? seasonHourSpotSum[sIdx][h] / seasonHourSpotCount[sIdx][h]
            : 0;
      }
      avg /= 24;
      if (avg > 0.05) {
        let sum = 0;
        for (let h = 0; h < 24; h++) {
          const emp =
            seasonHourSpotCount[sIdx][h] > 0
              ? seasonHourSpotSum[sIdx][h] / seasonHourSpotCount[sIdx][h]
              : avg * fallback[h];
          raw[h] = clamp(emp / avg, 0.25, 2.5);
          sum += raw[h];
        }
        for (let h = 0; h < 24; h++) {
          raw[h] = (raw[h] * 24) / sum;
        }
        return raw;
      }
    }
    for (let h = 0; h < 24; h++) {
      raw[h] = fallback[h];
    }
    return raw;
  });

  // 2b. Estimate empirical interday smart-charging selectivity against the 12x2x24 calendar matrix.
  // Compare actual vs calendar-expected weighted spot WITHIN each calendar month (YYYY-MM), then
  // kWh-weight the monthly ratios. Isolates interday price-chasing without distortion from monthly
  // seasonality or multi-year spot level shifts (e.g. 2025 -> 2026) inside the pooled 12x2x24 matrix.
  const interdayByMonth = new Map<
    string,
    { actualWeightedSum: number; actualKwh: number; calWeightedSum: number; calKwh: number }
  >();
  const matchedDayKeys = new Set<string>();

  for (const pt of dataset.points) {
    if (!Number.isFinite(pt.kwh) || pt.kwh < 0) {
      continue;
    }
    const spotPrice = lookupSpot(spotLookup, pt.utcMs, dataset.resolution);
    if (spotPrice === undefined) {
      continue;
    }

    const parts = getDkTimeParts(pt.utcMs);
    const mIdx = parts.month - 1;
    const isWknd = parts.weekday === 0 || parts.weekday === 6 ? 1 : 0;
    const calKwh = baseProfile[mIdx][isWknd][parts.hour] * dtHours;

    let bucket = interdayByMonth.get(parts.monthKey);
    if (!bucket) {
      bucket = { actualWeightedSum: 0, actualKwh: 0, calWeightedSum: 0, calKwh: 0 };
      interdayByMonth.set(parts.monthKey, bucket);
    }
    bucket.actualKwh += pt.kwh;
    bucket.actualWeightedSum += pt.kwh * spotPrice;
    bucket.calKwh += calKwh;
    bucket.calWeightedSum += calKwh * spotPrice;
    matchedDayKeys.add(`${parts.monthKey}-${parts.day}`);
  }

  let interdayRatioNum = 0;
  let interdayRatioDen = 0;
  for (const bucket of interdayByMonth.values()) {
    if (bucket.actualKwh <= 0 || bucket.calKwh <= 0) {
      continue;
    }
    const actualWeightedSpot = bucket.actualWeightedSum / bucket.actualKwh;
    const calendarOnlyWeightedSpot = bucket.calWeightedSum / bucket.calKwh;
    if (calendarOnlyWeightedSpot > 0.05) {
      const monthRatio = actualWeightedSpot / calendarOnlyWeightedSpot;
      interdayRatioNum += bucket.actualKwh * monthRatio;
      interdayRatioDen += bucket.actualKwh;
    }
  }

  let interdayFlexFactor = 1;
  if (interdayRatioDen > 0) {
    const rawInterday = interdayRatioNum / interdayRatioDen;
    const confidence = Math.min(
      1,
      matchedDayKeys.size / INTERDAY_CONFIDENCE_DAYS,
    );
    interdayFlexFactor = clamp(
      1 + (rawInterday - 1) * confidence,
      MIN_INTERDAY_FLEX_FACTOR,
      MAX_INTERDAY_FLEX_FACTOR,
    );
  }
  const interdayFlexPct = (interdayFlexFactor - 1) * 100;

  // 3. Determine empirical within-year deseasonalized monthly log-multipliers for block-bootstrap.
  const sortedHistMonths = Array.from(monthlyChronMap.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([, val]) => val)
    .filter((entry) => entry.count >= 200);

  const histLogResiduals: number[] = [];
  for (const entry of sortedHistMonths) {
    const refYearMean = yearMeanMap.get(entry.year);
    if (yearMeanMap.size > 0 && refYearMean === undefined) {
      continue;
    }
    const baseMean = refYearMean ?? histSpotMean;
    const rawMean = Math.max(0.12, entry.sum / entry.count);
    const expectedMean = Math.max(
      0.12,
      baseMean * spotSeasonFactors[entry.month - 1],
    );
    histLogResiduals.push(clamp(Math.log(rawMean / expectedMean), -0.85, 1.15));
  }

  // Center residuals so bootstrap multipliers stay anchored around 0 in log space.
  if (histLogResiduals.length > 0) {
    const meanRes =
      histLogResiduals.reduce((a, b) => a + b, 0) / histLogResiduals.length;
    for (let i = 0; i < histLogResiduals.length; i++) {
      histLogResiduals[i] -= meanRes;
    }
  }

  let empStd = 0;
  if (histLogResiduals.length >= 3) {
    const variance =
      histLogResiduals.reduce((acc, r) => acc + r * r, 0) /
      histLogResiduals.length;
    empStd = Math.sqrt(variance);
  }

  // Softly cap dispersion so extreme historical outliers do not create runaway tails.
  if (empStd > MAX_EMP_STD) {
    const scale = MAX_EMP_STD / empStd;
    for (let i = 0; i < histLogResiduals.length; i++) {
      histLogResiduals[i] *= scale;
    }
    empStd = MAX_EMP_STD;
  }

  // Use empirical block-bootstrap when history carries real volatility;
  // fall back to realistic AR(1) Danish electricity uncertainty on flat/short series.
  const useEmpiricalBootstrap = histLogResiduals.length >= 12 && empStd >= 0.14;
  const stationarySigma = clamp(empStd >= 0.14 ? empStd : 0.34, 0.24, MAX_EMP_STD);
  const arPhi = 0.65;
  const arInnovStd = stationarySigma * Math.sqrt(1 - arPhi * arPhi);

  // 4. Determine deterministic forecast start month (first month after latest data timestamp).
  const latestUtcMs = Math.max(dataset.toUtcMs, spotSeries.toUtcMs);
  const latestParts = getDkTimeParts(latestUtcMs);
  const startYear = latestParts.month === 12 ? latestParts.year + 1 : latestParts.year;
  const startMonth = latestParts.month === 12 ? 1 : latestParts.month + 1;

  // 5. Build horizon month plans with What-If modifiers applied cleanly.
  interface MonthPlan {
    monthIndex: number;
    monthKey: string;
    label: string;
    year: number;
    month: number;
    kwh: number;
    captureFactor: number;
    effectiveCaptureFactor: number;
    baseSpotFactor: number;
    gridAndTaxExMoms: number;
    fixedEnergyExMoms: number;
    varSubExMoms: number;
    surchargeExMoms: number;
    elafgiftExMoms: number;
  }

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

    // Clone base 2 x 24 hourly rates for this month.
    const hourly = [
      Float64Array.from(baseProfile[mIdx][0]),
      Float64Array.from(baseProfile[mIdx][1]),
    ];

    // Apply additive loads first (EVs + heat pump).
    if (modifiers.evSmartNight) {
      const kwhPerDay = 2800 / 365;
      const perHour = kwhPerDay / 6; // 00–05 inclusive (6 hours)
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

    // Apply subtractive self-consumption shaving (solar + battery) last, clamped >= 0.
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

    // Aggregate monthly kWh, capture factor, and exact grid + tax + Energinet bills.
    const midUtcMs = getDkMonthStartUtcMs(year, month) + 14 * 86_400_000;
    const energinetRate = getEnerginetTariffExMoms(midUtcMs);
    const elafgiftRate = getElafgiftExMoms(midUtcMs, modifiers.elafgift2028);
    const hourFactors = seasonHourFactors[sIdx];

    let monthKwh = 0;
    let monthSpotWeighted = 0;
    let monthGridVol = 0;

    for (let w = 0; w < 2; w++) {
      const dayCount = w === 0 ? weekdayDays : weekendDays;
      for (let h = 0; h < 24; h++) {
        const cellKwh = hourly[w][h] * dayCount;
        monthKwh += cellKwh;
        monthSpotWeighted += cellKwh * hourFactors[h];
        monthGridVol += cellKwh * getGridTariffExMoms(gridPreset, month, h);
      }
    }

    const captureFactor = monthKwh > 0 ? monthSpotWeighted / monthKwh : 1;
    const effectiveCaptureFactor = captureFactor * interdayFlexFactor;
    const gridAndTaxExMoms =
      monthGridVol +
      gridPreset.monthlySubscriptionDkkExMoms +
      monthKwh * (energinetRate + elafgiftRate);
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
      baseSpotFactor: spotSeasonFactors[mIdx],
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
    totalProjectedKwh > 0
      ? (totalWeightedCaptureNumerator / totalProjectedKwh) * 100
      : 100;

  // 6. Seeded Monte Carlo simulation (600 paths).
  // Deliberately omits riskProfile, fixedContract, gridOperatorId, and What-If modifiers
  // so toggling UI switches always compares against the exact same 600 simulated spot worlds.
  const seedKey = [
    dataset.id,
    area,
    horizonMonths,
    Math.round(anchor * 10000),
    dataset.points.length,
    Math.round((dataset.points[0]?.kwh ?? 0) * 100),
  ].join("|");
  const rand = mulberry32(hashSeed(seedKey));

  // Pre-generate raw exp(logShock) multipliers and normalize per month in PRICE space
  // so E[monthlySpot_m] === anchor * baseSpotFactor_m (eliminating Jensen's inequality bias
  // E[exp(X)] > exp(E[X]) while preserving skewness, volatility, and autocorrelation).
  const rawMultipliers = Array.from(
    { length: horizonMonths },
    () => new Float64Array(MONTE_CARLO_PATHS),
  );
  const monthRawMean = new Float64Array(horizonMonths);

  const levelMonthlyStep = LEVEL_SIGMA_PER_SQRT_YEAR / Math.sqrt(12);

  for (let p = 0; p < MONTE_CARLO_PATHS; p++) {
    let arState = boxMuller(rand) * stationarySigma;
    let blockRemaining = 0;
    let blockIdx = 0;
    // Persistent level shock: initial anchor error + random walk carried across the horizon.
    let levelLog = boxMuller(rand) * LEVEL_SIGMA_INITIAL;

    for (let m = 0; m < horizonMonths; m++) {
      levelLog += boxMuller(rand) * levelMonthlyStep;
      let logShock: number;
      if (useEmpiricalBootstrap) {
        if (blockRemaining <= 0) {
          blockIdx = Math.floor(rand() * histLogResiduals.length);
          blockRemaining = BLOCK_LENGTH_MONTHS;
        }
        const empShock =
          histLogResiduals[blockIdx % histLogResiduals.length];
        blockIdx += 1;
        blockRemaining -= 1;
        // Blend small innovation jitter so 600 paths remain smoothly distributed.
        logShock = clamp(empShock + boxMuller(rand) * 0.14, -0.85, 1.15);
      } else {
        arState = arPhi * arState + arInnovStd * boxMuller(rand);
        logShock = clamp(arState, -0.85, 1.15);
      }

      const rawMult = Math.exp(
        logShock + clamp(levelLog, LEVEL_LOG_MIN, LEVEL_LOG_MAX),
      );
      rawMultipliers[m][p] = rawMult;
      monthRawMean[m] += rawMult;
    }
  }

  for (let m = 0; m < horizonMonths; m++) {
    monthRawMean[m] =
      monthRawMean[m] > 0 ? monthRawMean[m] / MONTE_CARLO_PATHS : 1;
  }

  const pathVarTotals = new Float64Array(MONTE_CARLO_PATHS);
  const pathAvgSpots = new Float64Array(MONTE_CARLO_PATHS);
  const monthPathVar = Array.from(
    { length: horizonMonths },
    () => new Float64Array(MONTE_CARLO_PATHS),
  );

  let totalFixedEnergy = 0;
  let totalGridAndTax = 0;
  let totalFixedSub = 0;
  for (const plan of monthPlans) {
    totalFixedEnergy += plan.fixedEnergyExMoms;
    totalGridAndTax += plan.gridAndTaxExMoms;
    totalFixedSub += fixedContract.subscriptionMonthlyDkkExMoms;
  }

  let variableWinsCount = 0;
  let pathVarSum = 0;
  let allSpotSum = 0;

  for (let p = 0; p < MONTE_CARLO_PATHS; p++) {
    let totalVar = 0;
    let spotSum = 0;

    for (let m = 0; m < horizonMonths; m++) {
      const plan = monthPlans[m];
      const normMult = rawMultipliers[m][p] / monthRawMean[m];
      const monthlySpot = Math.max(
        0.02,
        anchor * plan.baseSpotFactor * normMult,
      );
      const varMonthCost =
        plan.kwh * (monthlySpot * plan.effectiveCaptureFactor + plan.surchargeExMoms) +
        plan.varSubExMoms;

      monthPathVar[m][p] = varMonthCost;
      totalVar += varMonthCost;
      spotSum += monthlySpot;
    }

    pathVarTotals[p] = totalVar;
    pathAvgSpots[p] = spotSum / horizonMonths;
    pathVarSum += totalVar;
    allSpotSum += spotSum;
    // Ties (|diff| < TIE_THRESHOLD_DKK_EX_MOMS, ex moms) count as half a win for each side.
    const pathDiff = totalFixedEnergy - totalVar;
    if (Math.abs(pathDiff) < TIE_THRESHOLD_DKK_EX_MOMS) {
      variableWinsCount += 0.5;
    } else if (pathDiff > 0) {
      variableWinsCount += 1;
    }
  }

  const meanSimulatedSpotExMoms =
    allSpotSum / (MONTE_CARLO_PATHS * horizonMonths);

  // Sort total variable costs along with their average spots.
  const pathOrder = Array.from({ length: MONTE_CARLO_PATHS }, (_, i) => i).sort(
    (a, b) => pathVarTotals[a] - pathVarTotals[b],
  );
  const sortedVarTotals = pathOrder.map((idx) => pathVarTotals[idx]);
  const sortedAvgSpots = pathOrder.map((idx) => pathAvgSpots[idx]);

  const p10VarTotal = quantileSorted(sortedVarTotals, 0.1);
  const p50VarTotal = quantileSorted(sortedVarTotals, 0.5);
  const p90VarTotal = quantileSorted(sortedVarTotals, 0.9);
  const p10AvgSpot = quantileSorted(sortedAvgSpots, 0.1);
  const p50AvgSpot = quantileSorted(sortedAvgSpots, 0.5);
  const p90AvgSpot = quantileSorted(sortedAvgSpots, 0.9);
  const independentAvgSpots = Float64Array.from(pathAvgSpots).sort();
  const avgSpotQuantilesExMoms = {
    p10: quantileSorted(independentAvgSpots, 0.1),
    p50: quantileSorted(independentAvgSpots, 0.5),
    p90: quantileSorted(independentAvgSpots, 0.9),
  };

  // Build monthly uncertainty bands + 2022 stress scenario.
  const monthlyBands: ForecastMonthlyBand[] = [];
  let stress2022VarTotal = 0;
  let stress2022SpotSum = 0;

  for (let m = 0; m < horizonMonths; m++) {
    const plan = monthPlans[m];
    const sortedMonth = Array.from(monthPathVar[m]).sort((a, b) => a - b);
    const p10Month = quantileSorted(sortedMonth, 0.1);
    const p50Month = quantileSorted(sortedMonth, 0.5);
    const p90Month = quantileSorted(sortedMonth, 0.9);

    // 2022 stress: actual 2022 monthly price ÷ 2021 mean, applied to the anchor.
    const stressSpot = anchor * getStress2022Multiple(plan.month, area);
    const stressMonthVar =
      plan.kwh * (stressSpot * plan.effectiveCaptureFactor + plan.surchargeExMoms) +
      plan.varSubExMoms;

    stress2022VarTotal += stressMonthVar;
    stress2022SpotSum += stressSpot;

    monthlyBands.push({
      monthIndex: m,
      monthKey: plan.monthKey,
      label: plan.label,
      kwh: plan.kwh,
      p10VarExMoms: p10Month,
      p50VarExMoms: p50Month,
      p90VarExMoms: p90Month,
      stress2022VarExMoms: stressMonthVar,
      fixedExMoms: plan.fixedEnergyExMoms,
    });
  }

  const scenarios: ForecastScenario[] = [
    {
      id: "p10",
      label: "Lavt scenarie (P10)",
      subtitle: "Milde vintre, meget vind og billige spotpriser",
      variableEnergyExMoms: p10VarTotal,
      fixedEnergyExMoms: totalFixedEnergy,
      gridAndTaxExMoms: totalGridAndTax,
      variableFullExMoms: p10VarTotal + totalGridAndTax,
      fixedFullExMoms: totalFixedEnergy + totalGridAndTax,
      diffExMoms: totalFixedEnergy - p10VarTotal,
      avgSpotExMoms: p10AvgSpot,
    },
    {
      id: "p50",
      label: "Midterscenarie (P50)",
      subtitle: "Mest sandsynlige forløb omkring dit spot-anker",
      variableEnergyExMoms: p50VarTotal,
      fixedEnergyExMoms: totalFixedEnergy,
      gridAndTaxExMoms: totalGridAndTax,
      variableFullExMoms: p50VarTotal + totalGridAndTax,
      fixedFullExMoms: totalFixedEnergy + totalGridAndTax,
      diffExMoms: totalFixedEnergy - p50VarTotal,
      avgSpotExMoms: p50AvgSpot,
    },
    {
      id: "p90",
      label: "Højt scenarie (P90)",
      subtitle: "Kold vinter og dyr gas/vindstille perioder",
      variableEnergyExMoms: p90VarTotal,
      fixedEnergyExMoms: totalFixedEnergy,
      gridAndTaxExMoms: totalGridAndTax,
      variableFullExMoms: p90VarTotal + totalGridAndTax,
      fixedFullExMoms: totalFixedEnergy + totalGridAndTax,
      diffExMoms: totalFixedEnergy - p90VarTotal,
      avgSpotExMoms: p90AvgSpot,
    },
    {
      id: "stress2022",
      label: "2022-stresstest",
      subtitle:
        "Faktiske 2022-månedspriser som multiplum af 2021-snittet (≈2,5×), skaleret til dit spot-anker",
      variableEnergyExMoms: stress2022VarTotal,
      fixedEnergyExMoms: totalFixedEnergy,
      gridAndTaxExMoms: totalGridAndTax,
      variableFullExMoms: stress2022VarTotal + totalGridAndTax,
      fixedFullExMoms: totalFixedEnergy + totalGridAndTax,
      diffExMoms: totalFixedEnergy - stress2022VarTotal,
      avgSpotExMoms: stress2022SpotSum / horizonMonths,
    },
  ];

  const meanPathVar = pathVarSum / MONTE_CARLO_PATHS;
  const zeroConsumption = !(totalProjectedKwh > 1e-9);
  const probVariableWinsPct = (variableWinsCount / MONTE_CARLO_PATHS) * 100;
  const expectedRiskPremiumDkkYrExMoms = (totalFixedEnergy - meanPathVar) / years;
  const downsideProtectionDkkYrExMoms = Math.max(
    0,
    (p90VarTotal - totalFixedEnergy) / years,
  );
  let totalVarSub = 0;
  for (const plan of monthPlans) {
    totalVarSub += plan.varSubExMoms;
  }
  const perKwh = (amount: number): number =>
    zeroConsumption ? 0 : amount / totalProjectedKwh;
  // Break-even ENERGY rate: fixed kWh price at which fixed total (incl. its subscription) == mean variable total.
  const breakEvenFixedPriceExMoms = perKwh(meanPathVar - totalFixedSub);

  // 7. Risk-profile tailored recommendation + concrete Danish "forsikringspris" bullets.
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
    } else if (
      probVariableWinsPct <= 40 ||
      expectedRiskPremiumDkkYrExMoms <= -300
    ) {
      recommendation = "fixed";
    }
  } else {
    // opportunistic
    if (probVariableWinsPct >= 52 && expectedRiskPremiumDkkYrExMoms >= 0) {
      recommendation = "variable";
    } else if (probVariableWinsPct <= 35 && expectedRiskPremiumDkkYrExMoms < -400) {
      recommendation = "fixed";
    }
  }

  const verdictKind = computeVerdictKind({
    recommendation,
    zeroConsumption,
  });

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
    scenarios,
    monthlyBands,
    probVariableWinsPct,
    expectedRiskPremiumDkkYrExMoms,
    downsideProtectionDkkYrExMoms,
    breakEvenFixedPriceExMoms,
    recommendation,
    recommendationHeadline,
    bullets,
    projectedCaptureRatioPct,
    interdayFlexPct,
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
