import type { VatMode } from "../../types/domain.ts";

export {
  getGridMonthlySubscriptionExMoms,
  getGridTariffExMoms,
  getGridTariffPreset,
  getGridTariffPresetsForYear,
  GRID_TARIFF_PRESETS,
  GRID_TARIFF_PRESETS_2027,
  isPeakHour,
  isWinterMonth,
  matchGridOperatorPresetId,
  resolveGridPresetForYear,
  resolveTariffScheduleYear,
} from "./dk-grid-tariffs.ts";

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
 * - <= 2024: 12,5 øre
 * - 2025: 13,5 øre (nettarif 6,1 + systemtarif 7,4)
 * - 2026: 11,5 øre (nettarif 4,3 + systemtarif 7,2)
 * - 2027+: 10,5 øre (nettarif 5,6 + systemtarif 4,9; DatahubPricelist 40000 + 41000)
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
 * Energinet `TSO - System Abonnement` (DatahubPricelist GLN `5790000432752` charge code `41004`,
 * DKK/month ekskl. moms). Verified directly from `DatahubPricelist`:
 * - <= 2023: 0,00 kr./md. (`2023-09-01..2024-01-01` = 0)
 * - 2024: 15,00 kr./md.
 * - 2025: 15,17 kr./md. (`15.166666`)
 * - 2026: 15,58 kr./md. (`15.583333`)
 * - 2027+: 15,83 kr./md. (`15.833333`, held flat beyond 2027)
 */
export function getEnerginetMonthlySubscriptionExMoms(utcMs: number): number {
  const { year } = getDkTimeParts(utcMs);
  return getEnerginetMonthlySubscriptionForYearExMoms(year);
}

/** Year-keyed variant of {@link getEnerginetMonthlySubscriptionExMoms}. */
export function getEnerginetMonthlySubscriptionForYearExMoms(year: number): number {
  if (year <= 2023) {
    return 0;
  }
  if (year === 2024) {
    return 15;
  }
  if (year === 2025) {
    return 15.17;
  }
  if (year === 2026) {
    return 15.58;
  }
  return 15.83;
}

/** Absolute tie threshold for "too close to call" verdicts, in DKK ekskl. moms. */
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
 * - <= 2024: 0.761 (95.125 øre inkl. moms)
 * - 2025: 0.720 (90.0 øre inkl. moms)
 * - 2026–2027: 0.008 (1.0 øre inkl. moms — EU minimum rate)
 * - 2028+ (or override2028 === true): 0.720 (90.0 øre inkl. moms)
 */
export function getElafgiftExMoms(utcMs: number, override2028?: boolean): number {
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

/** Applies 25% Danish moms when `vatMode === "incl"`. */
export function withVat(amountExMoms: number, vatMode: VatMode): number {
  return vatMode === "incl" ? amountExMoms * VAT_MULTIPLIER : amountExMoms;
}

function normalizeZero(value: number): number {
  return Math.abs(value) < 1e-12 ? 0 : value;
}

/** Replaces leading ASCII hyphen-minus with Unicode minus (`−`, U+2212) and strips `-0`. */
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
export function formatDkk(amountExMoms: number, vatMode: VatMode, decimals = 0): string {
  const value = normalizeZero(withVat(amountExMoms, vatMode));
  const formatted = normalizeDaMinus(getDaFormatter(DKK_FORMATTERS, decimals).format(value));
  return `${formatted}\u00a0kr.`;
}

/** Formats a DKK/kWh unit price as øre/kWh in Danish locale (e.g. `72,4 øre/kWh`). */
export function formatOre(amountExMoms: number, vatMode: VatMode, decimals = 1): string {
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
