import type {
  ConsumptionDataset,
  ConsumptionPoint,
  DemoProfileId,
  PriceArea,
} from "../../types/domain";

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

export const DEMO_PROFILE_META: Array<{
  id: DemoProfileId;
  name: string;
  annualKwh: number;
  description: string;
  highlight: string;
}> = [
  {
    id: "lejlighed",
    name: "Lejlighed",
    annualKwh: 2200,
    description: "1–2 personer i lejlighed uden elvarme",
    highlight: "Lavt og jævnt forbrug – lille prisforskel i kroner",
  },
  {
    id: "parcelhus",
    name: "Parcelhus",
    annualKwh: 4500,
    description: "Typisk familiehus med fjernvarme",
    highlight: "Klassisk morgen- og aftenprofil (madlavning og vask)",
  },
  {
    id: "elbil_nat",
    name: "Elbil (nat)",
    annualKwh: 7300,
    description: "Parcelhus + elbil med smartladning kl. 00–05",
    highlight: "Udnytter billige nattetimer",
  },
  {
    id: "elbil_aften",
    name: "Elbil (aften)",
    annualKwh: 7300,
    description: "Parcelhus + elbil ladet direkte kl. 17–21",
    highlight: "Dyr aftenstrøm og kogespids-tarif kl. 17–21",
  },
  {
    id: "varmepumpe",
    name: "Varmepumpe",
    annualKwh: 9800,
    description: "Parcelhus med luft-til-vand varmepumpe",
    highlight: "Tung vintervægt – ekstra følsom over for vinterpriser",
  },
];

const PROFILE_LABEL_MAP = new Map(
  DEMO_PROFILE_META.map((meta) => [meta.id, meta.name]),
);

const WEEKDAY_HOUSEHOLD_SHAPE = [
  0.44, 0.41, 0.4, 0.4, 0.44, 0.56, 0.92, 1.24, 1.05, 0.78, 0.72, 0.74, 0.77,
  0.76, 0.82, 0.96, 1.32, 1.76, 1.86, 1.62, 1.34, 1.06, 0.76, 0.56,
] as const;

const WEEKEND_HOUSEHOLD_SHAPE = [
  0.5, 0.45, 0.42, 0.41, 0.42, 0.46, 0.58, 0.78, 1.08, 1.22, 1.18, 1.14, 1.12,
  1.06, 1.04, 1.12, 1.34, 1.64, 1.68, 1.48, 1.24, 1.02, 0.78, 0.6,
] as const;

const APARTMENT_SEASON_WEIGHTS = [
  1.12, 1.08, 1.04, 0.96, 0.92, 0.89, 0.87, 0.9, 0.95, 1.01, 1.09, 1.17,
] as const;

const HOUSE_SEASON_WEIGHTS = [
  1.18, 1.12, 1.06, 0.95, 0.89, 0.85, 0.82, 0.86, 0.93, 1.02, 1.12, 1.2,
] as const;

const HEAT_PUMP_SEASON_WEIGHTS = [
  2.05, 1.82, 1.42, 0.82, 0.34, 0.14, 0.1, 0.14, 0.38, 1.02, 1.72, 2.05,
] as const;

const HEAT_PUMP_HOUR_SHAPE = [
  0.9, 0.88, 0.87, 0.87, 0.91, 1.02, 1.12, 1.14, 1.08, 0.98, 0.94, 0.93, 0.93,
  0.94, 0.96, 1.03, 1.11, 1.16, 1.14, 1.08, 1.01, 0.97, 0.94, 0.92,
] as const;

/** Normalized EV night charging weights across 00–05 DK hours (sum = 1). */
const EV_NIGHT_WEIGHTS = [0.16, 0.19, 0.2, 0.19, 0.15, 0.11] as const;

/** Normalized EV evening charging weights across 17–21 DK hours (sum = 1). */
const EV_EVENING_WEIGHTS = [0.24, 0.28, 0.24, 0.16, 0.08] as const;

function hashSeed(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface YearDstBounds {
  year: number;
  yearStartUtcMs: number;
  yearEndUtcMs: number;
  dstStartUtcMs: number;
  dstEndUtcMs: number;
  /** Month start timestamps in local shifted epoch ms (index 0..11, plus sentinel 12). */
  monthStartsLocalMs: number[];
}

const DST_BOUNDS_CACHE = new Map<number, YearDstBounds>();

function lastSundayOfMonthUtcMs(year: number, monthIndex0: number): number {
  const lastDay = new Date(Date.UTC(year, monthIndex0 + 1, 0));
  const diffToSunday = lastDay.getUTCDay();
  const day = lastDay.getUTCDate() - diffToSunday;
  return Date.UTC(year, monthIndex0, day, 1, 0, 0, 0);
}

function getYearBounds(utcMs: number, hint: YearDstBounds | null): YearDstBounds {
  if (hint && utcMs >= hint.yearStartUtcMs && utcMs < hint.yearEndUtcMs) {
    return hint;
  }
  const year = new Date(utcMs).getUTCFullYear();
  let bounds = DST_BOUNDS_CACHE.get(year);
  if (!bounds) {
    const monthStartsLocalMs: number[] = new Array(13);
    for (let m = 0; m <= 12; m++) {
      monthStartsLocalMs[m] = Date.UTC(year, m, 1, 0, 0, 0, 0);
    }
    bounds = {
      year,
      yearStartUtcMs: Date.UTC(year, 0, 1, 0, 0, 0, 0),
      yearEndUtcMs: Date.UTC(year + 1, 0, 1, 0, 0, 0, 0),
      dstStartUtcMs: lastSundayOfMonthUtcMs(year, 2), // March
      dstEndUtcMs: lastSundayOfMonthUtcMs(year, 9), // October
      monthStartsLocalMs,
    };
    DST_BOUNDS_CACHE.set(year, bounds);
  }
  return bounds;
}

/**
 * Pure integer EU DST rule for Europe/Copenhagen (since 1996):
 * CEST (+2) runs from last Sunday of March 01:00 UTC to last Sunday of October 01:00 UTC;
 * CET (+1) otherwise. Avoids allocating Date objects inside the 26,300-point loop.
 */
function getDkLocalMonth(localMs: number, bounds: YearDstBounds): number {
  const msArr = bounds.monthStartsLocalMs;
  if (localMs < msArr[0]) {
    return 12;
  }
  if (localMs >= msArr[12]) {
    return 1;
  }
  let lo = 0;
  let hi = 11;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (msArr[mid] <= localMs) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return lo + 1;
}

function mean(values: readonly number[]): number {
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
  }
  return sum / values.length;
}

const WEEKDAY_SHAPE_MEAN = mean(WEEKDAY_HOUSEHOLD_SHAPE);
const WEEKEND_SHAPE_MEAN = mean(WEEKEND_HOUSEHOLD_SHAPE);
const BASE_SHAPE_AVG = (WEEKDAY_SHAPE_MEAN * 5 + WEEKEND_SHAPE_MEAN * 2) / 7;
const HEAT_PUMP_SHAPE_MEAN = mean(HEAT_PUMP_HOUR_SHAPE);

/**
 * Generates a deterministic synthetic Danish hourly consumption dataset spanning `[fromUtcMs, toUtcMs]`.
 * Zero `Math.random()` usage; runs 3 years (~26,300 hourly points) in < 15 ms.
 */
export function generateDemoDataset(
  profileId: DemoProfileId,
  area: PriceArea,
  fromUtcMs: number,
  toUtcMs: number,
): ConsumptionDataset {
  const startUtcMs = Math.floor(fromUtcMs / HOUR_MS) * HOUR_MS;
  const endUtcMs = Math.floor(toUtcMs / HOUR_MS) * HOUR_MS;
  const spanHours =
    endUtcMs >= startUtcMs ? Math.floor((endUtcMs - startUtcMs) / HOUR_MS) + 1 : 0;

  const seed = hashSeed(`${profileId}:${startUtcMs}:${endUtcMs}`);
  const rand = mulberry32(seed);

  const baseAnnualKwh = profileId === "lejlighed" ? 2200 : 4500;
  const baseHourlyAvg = baseAnnualKwh / (365 * 24);
  const heatAnnualKwh = profileId === "varmepumpe" ? 5300 : 0;
  const heatHourlyAvg = heatAnnualKwh / (365 * 24);
  const evAnnualKwh =
    profileId === "elbil_nat" || profileId === "elbil_aften" ? 2800 : 0;
  // Average ~4 charging sessions per week (~13.4 kWh/session -> ~2,800 kWh/yr).
  const evChargeProbability = 4 / 7;
  const evSessionAvgKwh = evAnnualKwh / (365 * evChargeProbability);

  const seasonWeights =
    profileId === "lejlighed" ? APARTMENT_SEASON_WEIGHTS : HOUSE_SEASON_WEIGHTS;

  const points: ConsumptionPoint[] = new Array(spanHours);
  let lastDayIndex = -999_999;
  let dayChargesEv = false;
  let dayEvKwh = 0;
  let firstDayIndex = 0;
  let lastSeenDayIndex = 0;

  let yearBounds: YearDstBounds | null = null;

  for (let i = 0; i < spanHours; i++) {
    const ts = startUtcMs + i * HOUR_MS;
    yearBounds = getYearBounds(ts, yearBounds);
    const offsetMs =
      ts >= yearBounds.dstStartUtcMs && ts < yearBounds.dstEndUtcMs
        ? 2 * HOUR_MS
        : HOUR_MS;
    const localMs = ts + offsetMs;
    const localHourTotal = Math.floor(localMs / HOUR_MS);
    const dayIndex = Math.floor(localMs / DAY_MS);
    const hour = ((localHourTotal % 24) + 24) % 24;
    // Unix epoch 1970-01-01 was Thursday (4)
    const weekday = (((dayIndex + 4) % 7) + 7) % 7;
    const month = getDkLocalMonth(localMs, yearBounds);

    if (i === 0) {
      firstDayIndex = dayIndex;
    }
    lastSeenDayIndex = dayIndex;

    if (dayIndex !== lastDayIndex) {
      lastDayIndex = dayIndex;
      if (evAnnualKwh > 0) {
        dayChargesEv = rand() < evChargeProbability;
        dayEvKwh = dayChargesEv ? evSessionAvgKwh * (0.78 + rand() * 0.44) : 0;
      }
    }

    const isWeekend = weekday === 0 || weekday === 6;
    const shapeVal = isWeekend
      ? WEEKEND_HOUSEHOLD_SHAPE[hour]
      : WEEKDAY_HOUSEHOLD_SHAPE[hour];
    const mIdx = month - 1;

    let kwh =
      baseHourlyAvg * (shapeVal / BASE_SHAPE_AVG) * seasonWeights[mIdx];

    if (heatHourlyAvg > 0) {
      kwh +=
        heatHourlyAvg *
        (HEAT_PUMP_HOUR_SHAPE[hour] / HEAT_PUMP_SHAPE_MEAN) *
        HEAT_PUMP_SEASON_WEIGHTS[mIdx];
    }

    // Subtle realistic hourly noise (±14%) before adding discrete EV blocks.
    kwh *= 0.86 + rand() * 0.28;

    if (dayChargesEv) {
      if (profileId === "elbil_nat" && hour >= 0 && hour <= 5) {
        kwh += dayEvKwh * EV_NIGHT_WEIGHTS[hour] * (0.94 + rand() * 0.12);
      } else if (profileId === "elbil_aften" && hour >= 17 && hour <= 21) {
        kwh += dayEvKwh * EV_EVENING_WEIGHTS[hour - 17] * (0.94 + rand() * 0.12);
      }
    }

    // Keep positive, finite, and realistic 3-decimal kWh resolution.
    const clampedKwh = Math.max(0.01, Math.round(kwh * 1000) / 1000);
    points[i] = { utcMs: ts, kwh: clampedKwh };
  }

  const coveredDays =
    spanHours > 0 ? Math.max(1, lastSeenDayIndex - firstDayIndex + 1) : 0;
  const label = PROFILE_LABEL_MAP.get(profileId) ?? profileId;

  return {
    id: `demo-${profileId}-${area.toLowerCase()}`,
    label: `Demo: ${label} (${area})`,
    source: "demo",
    priceArea: area,
    points,
    resolution: "hour",
    fromUtcMs: startUtcMs,
    toUtcMs: spanHours > 0 ? startUtcMs + (spanHours - 1) * HOUR_MS : startUtcMs,
    quality: {
      totalPoints: spanHours,
      coveredDays,
      expectedHours: spanHours,
      coveragePct: spanHours > 0 ? 100 : 0,
      gapCount: 0,
      productionKwhExcluded: 0,
      resolution: "hour",
    },
  };
}
