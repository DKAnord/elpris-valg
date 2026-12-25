import type { ConsumptionDataset, SpotPriceSeries } from "../../types/domain.ts";
import { DK_SPOT_SEASON_WEIGHTS } from "./anchor.ts";
import { getDkTimeParts, isWinterMonth } from "./dk-rates.ts";
import {
  DEFAULT_SUMMER_SPOT_SHAPE,
  DEFAULT_WINTER_SPOT_SHAPE,
  DK_CONSUMPTION_SEASON_WEIGHTS,
} from "./forecast-constants.ts";
import { clamp } from "./forecast-helpers.ts";
import { buildSpotLookup, lookupSpot } from "./spot-lookup.ts";

const MAX_EMP_STD = 0.45;
const MIN_INTERDAY_FLEX_FACTOR = 0.72;
const MAX_INTERDAY_FLEX_FACTOR = 1.12;
const INTERDAY_CONFIDENCE_DAYS = 90;

export interface EmpiricalForecastProfile {
  baseProfile: Float64Array[][];
  spotSeasonFactors: Float64Array;
  seasonHourFactors: Float64Array[];
  interdayFlexFactor: number;
  interdayFlexPct: number;
  histLogResiduals: number[];
  useEmpiricalBootstrap: boolean;
  stationarySigma: number;
  arPhi: number;
  arInnovStd: number;
}

/**
 * Builds the 12x2x24 empirical consumption profile, de-seasonalized within-year spot
 * factors, interday smart-charging selectivity factor, and monthly log-residuals.
 */
export function buildEmpiricalForecastProfile(params: {
  dataset: ConsumptionDataset;
  spotSeries: SpotPriceSeries;
  anchor: number;
}): EmpiricalForecastProfile {
  const { dataset, spotSeries, anchor } = params;
  const dtHours = dataset.resolution === "quarter" ? 0.25 : 1;

  // 1. Build empirical consumption profile: month (0..11) x isWeekend (0|1) x hour (0..23).
  const empSum = Array.from({ length: 12 }, () => [new Float64Array(24), new Float64Array(24)]);
  const empCount = Array.from({ length: 12 }, () => [new Float64Array(24), new Float64Array(24)]);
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

  let overallSum = 0;
  let overallHours = 0;
  for (let w = 0; w < 2; w++) {
    for (let h = 0; h < 24; h++) {
      overallSum += globalSum[w][h];
      overallHours += globalCount[w][h];
    }
  }
  const overallHourMean = overallHours > 0 ? overallSum / overallHours : 0;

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
  const observedWeightMean = observedWeightDen > 0 ? observedWeightNum / observedWeightDen : 1;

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
  const monthSpotSum = new Float64Array(12);
  const monthSpotCount = new Float64Array(12);
  const seasonHourSpotSum = [new Float64Array(24), new Float64Array(24)];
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
  const histSpotMean = totalMonthAvgCount > 0 ? totalMonthAvgSum / totalMonthAvgCount : anchor;

  const yearMeanMap = new Map<number, number>();
  for (const [year, entries] of yearMonths.entries()) {
    if (entries.length >= 6) {
      const yMean = entries.reduce((acc, e) => acc + e.mean, 0) / entries.length;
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
    for (let m = 0; m < 12; m++) {
      if (monthSpotCount[m] >= 120 && histSpotMean > 0.05) {
        monthRatioSum[m] = Math.max(0.05, monthSpotSum[m] / monthSpotCount[m]) / histSpotMean;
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
  for (let m = 0; m < 12; m++) {
    spotSeasonFactors[m] = (spotSeasonFactors[m] * 12) / seasonFactorSum;
  }

  const seasonHourFactors = [0, 1].map((sIdx) => {
    const fallback = sIdx === 1 ? DEFAULT_WINTER_SPOT_SHAPE : DEFAULT_SUMMER_SPOT_SHAPE;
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

  // 2b. Interday smart-charging selectivity against the 12x2x24 calendar matrix.
  const interdayByMonth = new Map<
    string,
    { actualWeightedSum: number; actualKwh: number; calWeightedSum: number; calKwh: number }
  >();
  const matchedDayKeys = new Set<string>();

  for (const pt of dataset.points) {
    if (!Number.isFinite(pt.kwh) || pt.kwh < 0) continue;
    const spotPrice = lookupSpot(spotLookup, pt.utcMs, dataset.resolution);
    if (spotPrice === undefined) continue;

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
    if (bucket.actualKwh <= 0 || bucket.calKwh <= 0) continue;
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
    const confidence = Math.min(1, matchedDayKeys.size / INTERDAY_CONFIDENCE_DAYS);
    interdayFlexFactor = clamp(
      1 + (rawInterday - 1) * confidence,
      MIN_INTERDAY_FLEX_FACTOR,
      MAX_INTERDAY_FLEX_FACTOR,
    );
  }
  const interdayFlexPct = (interdayFlexFactor - 1) * 100;

  // 3. Empirical within-year deseasonalized monthly log-multipliers for block-bootstrap.
  const sortedHistMonths = Array.from(monthlyChronMap.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([, val]) => val)
    .filter((entry) => entry.count >= 200);

  const histLogResiduals: number[] = [];
  for (const entry of sortedHistMonths) {
    const refYearMean = yearMeanMap.get(entry.year);
    if (yearMeanMap.size > 0 && refYearMean === undefined) continue;
    const baseMean = refYearMean ?? histSpotMean;
    const rawMean = Math.max(0.12, entry.sum / entry.count);
    const expectedMean = Math.max(0.12, baseMean * spotSeasonFactors[entry.month - 1]);
    histLogResiduals.push(clamp(Math.log(rawMean / expectedMean), -0.85, 1.15));
  }

  if (histLogResiduals.length > 0) {
    const meanRes = histLogResiduals.reduce((a, b) => a + b, 0) / histLogResiduals.length;
    for (let i = 0; i < histLogResiduals.length; i++) {
      histLogResiduals[i] -= meanRes;
    }
  }

  let empStd = 0;
  if (histLogResiduals.length >= 3) {
    const variance =
      histLogResiduals.reduce((acc, r) => acc + r * r, 0) / histLogResiduals.length;
    empStd = Math.sqrt(variance);
  }
  if (empStd > MAX_EMP_STD) {
    const scale = MAX_EMP_STD / empStd;
    for (let i = 0; i < histLogResiduals.length; i++) {
      histLogResiduals[i] *= scale;
    }
    empStd = MAX_EMP_STD;
  }

  const useEmpiricalBootstrap = histLogResiduals.length >= 12 && empStd >= 0.14;
  const stationarySigma = clamp(empStd >= 0.14 ? empStd : 0.34, 0.24, MAX_EMP_STD);
  const arPhi = 0.65;
  const arInnovStd = stationarySigma * Math.sqrt(1 - arPhi * arPhi);

  return {
    baseProfile,
    spotSeasonFactors,
    seasonHourFactors,
    interdayFlexFactor,
    interdayFlexPct,
    histLogResiduals,
    useEmpiricalBootstrap,
    stationarySigma,
    arPhi,
    arInnovStd,
  };
}
