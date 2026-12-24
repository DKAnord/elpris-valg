import type {
  GridOperatorId,
  GridTariffPreset,
  VatMode,
} from "../../types/domain";

/** Danish standard VAT (moms) multiplier (25%). */
export const VAT_MULTIPLIER = 1.25;

export interface DkTimeParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  weekday: number;
  monthKey: string;
}

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

const DA_MONTH_SHORT = [
  "jan.",
  "feb.",
  "mar.",
  "apr.",
  "maj",
  "jun.",
  "jul.",
  "aug.",
  "sep.",
  "okt.",
  "nov.",
  "dec.",
] as const;

/**
 * Single module-level Intl.DateTimeFormat for Europe/Copenhagen.
 * Never instantiate Intl.DateTimeFormat inside per-hour loops.
 */
const DK_DATE_FORMATTER = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Copenhagen",
  weekday: "short",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  hourCycle: "h23",
});

const HOUR_PARTS_CACHE = new Map<number, DkTimeParts>();
const MAX_HOUR_CACHE_SIZE = 65_000;

const DKK_FORMATTERS = new Map<number, Intl.NumberFormat>();
const ORE_FORMATTERS = new Map<number, Intl.NumberFormat>();

function getDaFormatter(
  cache: Map<number, Intl.NumberFormat>,
  decimals: number,
): Intl.NumberFormat {
  let formatter = cache.get(decimals);
  if (!formatter) {
    formatter = new Intl.NumberFormat("da-DK", {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    });
    cache.set(decimals, formatter);
  }
  return formatter;
}

/**
 * Danish grid operator C-tarif 3.0 presets (DKK/kWh **ekskl. moms**; moms is added once on the
 * total bill via `withVat`, never here).
 * Low load: 00–05, high load: 06–16 & 21–23, peak load: 17–20 (Danish local time).
 * Winter: Oct–Mar, summer: Apr–Sep.
 *
 * Source: Energi Data Service `DatahubPricelist` (ChargeType D03 "Nettarif C" + D01
 * "Net abo C forbrug" per GLN), fetched 2026-12-23. Winter = rates valid from 2026-10-01
 * (winter 2026/27), summer = rates valid summer 2026. Konstant values are net of its published
 * "Rabat på Nettarif C / Net abo C". Presets are not year-versioned: earlier years in a backtest
 * use these 2026 rates (grid cost is identical on both sides, so the variable-vs-fixed diff is
 * unaffected; only the "Fuld elregning" view is approximate for 2024–2025).
 * The two "Gennemsnit" presets are unweighted means of the listed operators → `approximate`.
 *
 * Known 2027-01-01 `DatahubPricelist` changes (verified 2026-12-24; not yet switched into these 2026 presets):
 * - Radius: winter peak 0.9556 → 1.0434 (+9.2%), sub 40.84 → 42.63
 * - N1: winter peak 0.7907 → 0.8849 (+11.9%), sub 28.12 → 27.74
 * - Cerius: winter peak 1.0380 → 1.1099 (+6.9%), sub 48.25 → 48.87
 * - TREFOR El-net: winter peak 0.3863 → 0.5994 (+55.2%), low 0.0429 → 0.0666, high 0.1288 → 0.1998,
 *   sub 44 → 45, AND low-load window shifts from 00–06 to 03–06
 * - Dinel: winter peak 0.5539 → 0.6188 (+11.7%), sub 44.17 → 50.00 (+13.2%)
 * - Vores Elnet: winter peak 0.6922 → 0.7203 (+4.1%), sub 48.00 → 51.00
 * - Konstant Net: Jan 2027 rebate slightly reduced (C_FBTNTR_R peak −0.0996 → −0.0890, C_FBAHM__R −6.75 → −6.03)
 */
export const GRID_TARIFF_PRESETS: GridTariffPreset[] = [
  {
    id: "avg_dk1",
    name: "Gennemsnit DK1 (Jylland/Fyn)",
    area: "DK1",
    winter: { low: 0.0637, high: 0.1912, peak: 0.5737 },
    summer: { low: 0.0611, high: 0.0917, peak: 0.2383 },
    monthlySubscriptionDkkExMoms: 38.9,
    approximate: true,
    sourceNote: "Uvægtet gennemsnit af N1, Konstant, TREFOR, Vores Elnet og Dinel (2026)",
  },
  {
    id: "avg_dk2",
    name: "Gennemsnit DK2 (Sjælland/Øer)",
    area: "DK2",
    winter: { low: 0.1108, high: 0.3323, peak: 0.9968 },
    summer: { low: 0.1108, high: 0.1661, peak: 0.432 },
    monthlySubscriptionDkkExMoms: 44.5,
    approximate: true,
    sourceNote: "Uvægtet gennemsnit af Radius og Cerius (2026)",
  },
  {
    id: "radius",
    name: "Radius Elnet",
    area: "DK2",
    gln: "5790000705689",
    winter: { low: 0.1062, high: 0.3185, peak: 0.9556 },
    summer: { low: 0.1062, high: 0.1593, peak: 0.4141 },
    monthlySubscriptionDkkExMoms: 40.84,
    sourceNote: "DatahubPricelist DT_C_01 / DA_C_F_01, 2026",
  },
  {
    id: "n1",
    name: "N1",
    area: "DK1",
    gln: "5790001089030",
    winter: { low: 0.0879, high: 0.2636, peak: 0.7907 },
    summer: { low: 0.0879, high: 0.1318, peak: 0.3426 },
    monthlySubscriptionDkkExMoms: 28.12,
    sourceNote: "DatahubPricelist CD (Nettarif C / Net abo C forbrug), 2026",
  },
  {
    id: "konstant",
    name: "Konstant Net",
    area: "DK1",
    gln: "5790000704842",
    winter: { low: 0.0494, high: 0.1484, peak: 0.4453 },
    summer: { low: 0.0494, high: 0.0742, peak: 0.1929 },
    monthlySubscriptionDkkExMoms: 30.17,
    sourceNote: "DatahubPricelist C_FBTNTR_B minus rabat C_FBTNTR_R, 2026",
  },
  {
    id: "cerius",
    name: "Cerius",
    area: "DK2",
    gln: "5790000705184",
    winter: { low: 0.1153, high: 0.346, peak: 1.038 },
    summer: { low: 0.1153, high: 0.173, peak: 0.4498 },
    monthlySubscriptionDkkExMoms: 48.25,
    sourceNote: "DatahubPricelist 30TR_C_ET / 30AB_CT, 2026",
  },
  {
    id: "trefor",
    name: "TREFOR El-net",
    area: "DK1",
    gln: "5790000392261",
    winter: { low: 0.0429, high: 0.1288, peak: 0.3863 },
    summer: { low: 0.0429, high: 0.0644, peak: 0.1674 },
    monthlySubscriptionDkkExMoms: 44,
    sourceNote: "DatahubPricelist C / E-51, 2026",
  },
  {
    id: "vores_elnet",
    name: "Vores Elnet",
    area: "DK1",
    gln: "5790000610976",
    winter: { low: 0.0769, high: 0.2307, peak: 0.6922 },
    summer: { low: 0.0638, high: 0.0957, peak: 0.2487 },
    monthlySubscriptionDkkExMoms: 48,
    sourceNote: "DatahubPricelist TNT1009 / AB1013, 2026",
  },
  {
    id: "dinel",
    name: "Dinel",
    area: "DK1",
    gln: "5790000610099",
    winter: { low: 0.0615, high: 0.1846, peak: 0.5539 },
    summer: { low: 0.0615, high: 0.0923, peak: 0.24 },
    monthlySubscriptionDkkExMoms: 44.17,
    sourceNote: "DatahubPricelist TCL<100_02 / ACL<100_01, 2026",
  },
];

const PRESET_MAP = new Map<GridOperatorId, GridTariffPreset>(
  GRID_TARIFF_PRESETS.map((preset) => [preset.id, preset]),
);

/** Returns the preset grid tariff schedule for an operator ID (defaults to `avg_dk1`). */
export function getGridTariffPreset(id: GridOperatorId): GridTariffPreset {
  return PRESET_MAP.get(id) ?? GRID_TARIFF_PRESETS[0];
}

/**
 * Converts a UTC epoch timestamp to Europe/Copenhagen calendar/clock fields.
 * Uses a single module-level `Intl.DateTimeFormat` plus a bounded per-UTC-hour cache,
 * because Copenhagen DST transitions always fall on UTC hour boundaries (01:00 UTC).
 */
export function getDkTimeParts(utcMs: number): DkTimeParts {
  const hourBucket = Math.floor(utcMs / 3_600_000);
  const cached = HOUR_PARTS_CACHE.get(hourBucket);
  if (cached) {
    return cached;
  }

  const parts = DK_DATE_FORMATTER.formatToParts(hourBucket * 3_600_000);
  let year = 1970;
  let month = 1;
  let day = 1;
  let hour = 0;
  let weekday = 0;

  for (const part of parts) {
    switch (part.type) {
      case "year":
        year = Number.parseInt(part.value, 10);
        break;
      case "month":
        month = Number.parseInt(part.value, 10);
        break;
      case "day":
        day = Number.parseInt(part.value, 10);
        break;
      case "hour": {
        const parsedHour = Number.parseInt(part.value, 10);
        hour = parsedHour === 24 ? 0 : parsedHour;
        break;
      }
      case "weekday":
        weekday = WEEKDAY_MAP[part.value] ?? 0;
        break;
      default:
        break;
    }
  }

  const monthStr = String(month).padStart(2, "0");
  const result: DkTimeParts = {
    year,
    month,
    day,
    hour,
    weekday,
    monthKey: `${year}-${monthStr}`,
  };

  if (HOUR_PARTS_CACHE.size >= MAX_HOUR_CACHE_SIZE) {
    HOUR_PARTS_CACHE.clear();
  }
  HOUR_PARTS_CACHE.set(hourBucket, result);
  return result;
}

/**
 * Combined Energinet system + transmission net tariff schedule (DKK/kWh ekskl. moms).
 * - 2024: 12,5 øre
 * - 2025: 13,5 øre (nettarif 6,1 + systemtarif 7,4)
 * - 2026: 11,5 øre (nettarif 4,3 + systemtarif 7,2)
 * - 2027+: 10,5 øre (nettarif 5,6 + systemtarif 4,9) — held flat beyond 2027 (assumption).
 * Sources (checked 2026-12): energinet.dk tarifmeddelelser via danskerhverv.dk / ritzau.dk (2025),
 * elselskaber.dk / watt-e.dk (2026), selectra.dk "Energinets tariffer 2026 og 2027".
 */
export function getEnerginetTariffExMoms(utcMs: number): number {
  const { year } = getDkTimeParts(utcMs);
  return getEnerginetTariffForYearExMoms(year);
}

/** Year-keyed variant of {@link getEnerginetTariffExMoms}. */
export function getEnerginetTariffForYearExMoms(year: number): number {
  if (year <= 2024) {
    return 0.125;
  }
  if (year === 2025) {
    return 0.135;
  }
  if (year === 2026) {
    return 0.115;
  }
  return 0.105;
}

/**
 * Energinet `TSO - System Abonnement` (DatahubPricelist charge code `41004`, DKK/month ekskl. moms).
 * Verified 2026-12-24: 2025 = 15,17 kr./md., 2026 = 15,58 kr./md., 2027 = 15,83 kr./md. (held flat beyond 2027).
 * Note: 2024 falls back to the 2025 rate; not added to full-bill totals yet until historical pre-2025 rates are verified.
 */
export function getEnerginetMonthlySubscriptionExMoms(utcMs: number): number {
  const { year } = getDkTimeParts(utcMs);
  return getEnerginetMonthlySubscriptionForYearExMoms(year);
}

/** Year-keyed variant of {@link getEnerginetMonthlySubscriptionExMoms}. */
export function getEnerginetMonthlySubscriptionForYearExMoms(year: number): number {
  if (year <= 2025) {
    return 15.17;
  }
  if (year === 2026) {
    return 15.58;
  }
  return 15.83;
}

/**
 * Absolute tie threshold for "too close to call" verdicts, in DKK **ekskl. moms**
 * (applied to `diffExMoms`, which is always ex moms). Use {@link getTieThresholdDkk}
 * to display the equivalent amount in the user's selected VAT mode.
 */
export const TIE_THRESHOLD_DKK_EX_MOMS = 25;
/** Alias of {@link TIE_THRESHOLD_DKK_EX_MOMS} (DKK ekskl. moms). */
export const TIE_THRESHOLD = TIE_THRESHOLD_DKK_EX_MOMS;

/** Tie threshold expressed in the display VAT basis (25 kr. ekskl. moms = 31,25 kr. inkl. moms). */
export function getTieThresholdDkk(vatMode: VatMode): number {
  return withVat(TIE_THRESHOLD_DKK_EX_MOMS, vatMode);
}

/** Returns true when a 2028+ elafgift rate (0,72 kr. ekskl. moms) is an assumption, not enacted law. */
export function isElafgiftAssumption(year: number): boolean {
  return year >= 2028;
}

/**
 * Danish electricity tax (`elafgift`) schedule in DKK/kWh ex. moms.
 * - 2024: 0.761 (95.125 øre inkl. moms)
 * - 2025: 0.720 (90.0 øre inkl. moms)
 * - 2026–2027: 0.008 (1.0 øre inkl. moms — EU minimum rate)
 * - 2028+ (or override2028 === true): 0.720 (90.0 øre inkl. moms)
 */
export function getElafgiftExMoms(
  utcMs: number,
  override2028?: boolean,
): number {
  if (override2028 === true) {
    return 0.72;
  }
  const { year } = getDkTimeParts(utcMs);
  if (year <= 2024) {
    return 0.761;
  }
  if (year === 2025) {
    return 0.72;
  }
  if (year <= 2027) {
    return 0.008;
  }
  return 0.72;
}

/** Returns true for Danish C-tarif 3.0 peak hours (17:00–20:59 local time). */
export function isPeakHour(hour: number): boolean {
  return hour >= 17 && hour <= 20;
}

/** Returns true for Danish winter tariff months (October–March). */
export function isWinterMonth(month: number): boolean {
  return month >= 10 || month <= 3;
}

/** Returns the grid operator energy tariff (DKK/kWh ex. moms) for a DK month (1–12) and hour (0–23). */
export function getGridTariffExMoms(
  preset: GridTariffPreset,
  month: number,
  hour: number,
): number {
  const season = isWinterMonth(month) ? preset.winter : preset.summer;
  if (hour >= 0 && hour <= 5) {
    return season.low;
  }
  if (isPeakHour(hour)) {
    return season.peak;
  }
  return season.high;
}

/** Applies 25% Danish moms when `vatMode === "incl"`. */
export function withVat(amountExMoms: number, vatMode: VatMode): number {
  return vatMode === "incl" ? amountExMoms * VAT_MULTIPLIER : amountExMoms;
}

function normalizeZero(value: number): number {
  return Math.abs(value) < 1e-12 ? 0 : value;
}

/**
 * Replaces a leading ASCII hyphen-minus from `Intl.NumberFormat("da-DK")` with
 * the typographic Unicode minus (`−`, U+2212) and strips negative zero signs.
 */
export function normalizeDaMinus(formatted: string): string {
  if (!formatted.startsWith("-")) {
    return formatted;
  }
  if (/^-(?:0(?:,0+)?)$/.test(formatted)) {
    return formatted.slice(1);
  }
  return `\u2212${formatted.slice(1)}`;
}

/** Formats a DKK amount in Danish locale (e.g. `1.234 kr.`, `−25 kr.`). */
export function formatDkk(
  amountExMoms: number,
  vatMode: VatMode,
  decimals = 0,
): string {
  const value = normalizeZero(withVat(amountExMoms, vatMode));
  const formatted = normalizeDaMinus(getDaFormatter(DKK_FORMATTERS, decimals).format(value));
  return `${formatted}\u00a0kr.`;
}

/** Formats a DKK/kWh unit price as øre/kWh in Danish locale (e.g. `72,4 øre/kWh`, `−5,0 øre/kWh`). */
export function formatOre(
  amountExMoms: number,
  vatMode: VatMode,
  decimals = 1,
): string {
  const ore = normalizeZero(withVat(amountExMoms, vatMode) * 100);
  const formatted = normalizeDaMinus(getDaFormatter(ORE_FORMATTERS, decimals).format(ore));
  return `${formatted}\u00a0øre/kWh`;
}

/** Formats a `YYYY-MM` key to a compact Danish label such as `jan. 25`. */
export function formatMonthLabelDa(monthKey: string): string {
  const [yearStr, monthStr] = monthKey.split("-");
  const monthIdx = Number.parseInt(monthStr ?? "1", 10) - 1;
  const monthLabel = DA_MONTH_SHORT[monthIdx] ?? monthStr;
  const shortYear = (yearStr ?? "").slice(-2);
  return `${monthLabel} ${shortYear}`;
}

/** Returns the exact UTC start timestamp of `year-month-01 00:00` in Europe/Copenhagen. */
export function getDkMonthStartUtcMs(year: number, month: number): number {
  const utcMidnight = Date.UTC(year, month - 1, 1, 0, 0, 0, 0);
  // Copenhagen is UTC+1 (winter) or UTC+2 (summer).
  for (const offsetHours of [2, 1]) {
    const candidate = utcMidnight - offsetHours * 3_600_000;
    const parts = getDkTimeParts(candidate);
    if (parts.year === year && parts.month === month && parts.day === 1 && parts.hour === 0) {
      return candidate;
    }
  }
  return utcMidnight - 3_600_000;
}

/** Returns the exact number of real UTC hours in a Danish calendar month (handles 23h/25h DST days). */
export function getHoursInDkMonth(year: number, month: number): number {
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  const startMs = getDkMonthStartUtcMs(year, month);
  const endMs = getDkMonthStartUtcMs(nextYear, nextMonth);
  return Math.round((endMs - startMs) / 3_600_000);
}
