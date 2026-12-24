/**
 * Danish number parsing and Europe/Copenhagen timestamp utilities.
 *
 * Uses a module-level cached `Intl.DateTimeFormat` so thousands of hourly rows
 * convert quickly without external date libraries.
 */

const DK_TIMEZONE = "Europe/Copenhagen";

const DK_PARTS_FORMATTER = new Intl.DateTimeFormat("en-GB", {
  timeZone: DK_TIMEZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 3_600_000;

/** Days between Excel's 1900 epoch (with Lotus 1-2-3 leap bug) and Unix epoch 1970-01-01. */
const EXCEL_UNIX_EPOCH_OFFSET_DAYS = 25_569;

/** Plausible Excel serial range (~1954 to ~2119) to avoid misreading years or IDs. */
const EXCEL_SERIAL_MIN = 20_000;
const EXCEL_SERIAL_MAX = 80_000;

const NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const UNIT_SUFFIX_RE = /(?:k\s*w\s*h|m\s*w\s*h|w\s*h|dkk|kr\.?)$/i;
/** Matches 5-digit Excel serial numbers or scientific-notation serials (validated by range later). */
export const EXCEL_SERIAL_RE = /^(?:\d{5}(?:[.,]\d+)?|\d+(?:[.,]\d+)?[eE][+-]?\d+)$/;

export interface LocalDateTimeParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

/**
 * Cache of Europe/Copenhagen UTC offsets keyed by UTC hour index. Danish DST transitions
 * always happen on whole UTC hours, so the offset is constant within one UTC hour. This
 * turns ~100k `Intl.formatToParts` calls for a 3-year quarter-hour file into ~26k.
 */
const OFFSET_BY_UTC_HOUR = new Map<number, number>();
const OFFSET_CACHE_MAX = 400_000;

function computeDkOffsetMsUncached(utcMs: number): number {
  const parts = DK_PARTS_FORMATTER.formatToParts(new Date(utcMs));
  let year = 0;
  let month = 0;
  let day = 0;
  let hour = 0;
  let minute = 0;
  let second = 0;
  for (const part of parts) {
    if (part.type === "year") year = Number(part.value);
    else if (part.type === "month") month = Number(part.value);
    else if (part.type === "day") day = Number(part.value);
    else if (part.type === "hour") hour = Number(part.value) % 24;
    else if (part.type === "minute") minute = Number(part.value);
    else if (part.type === "second") second = Number(part.value);
  }
  const flooredSecond = Math.floor(utcMs / 1000) * 1000;
  const asUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  return Math.round((asUtc - flooredSecond) / MS_PER_MINUTE) * MS_PER_MINUTE;
}

function getDkOffsetMs(utcMs: number): number {
  const hourKey = Math.floor(utcMs / MS_PER_HOUR);
  const cached = OFFSET_BY_UTC_HOUR.get(hourKey);
  if (cached !== undefined) return cached;
  const offset = computeDkOffsetMsUncached(hourKey * MS_PER_HOUR);
  if (OFFSET_BY_UTC_HOUR.size >= OFFSET_CACHE_MAX) OFFSET_BY_UTC_HOUR.clear();
  OFFSET_BY_UTC_HOUR.set(hourKey, offset);
  return offset;
}

/**
 * Extracts Europe/Copenhagen local calendar components for a UTC epoch timestamp.
 */
export function getDkParts(utcMs: number): LocalDateTimeParts {
  const local = new Date(utcMs + getDkOffsetMs(utcMs));
  return {
    year: local.getUTCFullYear(),
    month: local.getUTCMonth() + 1,
    day: local.getUTCDate(),
    hour: local.getUTCHours(),
    minute: local.getUTCMinutes(),
    second: local.getUTCSeconds(),
  };
}

/**
 * Formats a UTC epoch timestamp as a `YYYY-MM-DD` calendar key in Europe/Copenhagen time.
 */
export function getDkDateKey(utcMs: number): string {
  const p = getDkParts(utcMs);
  return `${String(p.year).padStart(4, "0")}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

function matchesLocalParts(utcMs: number, target: LocalDateTimeParts): boolean {
  const p = getDkParts(utcMs);
  return (
    p.year === target.year &&
    p.month === target.month &&
    p.day === target.day &&
    p.hour === target.hour &&
    p.minute === target.minute &&
    p.second === target.second
  );
}

/** Per local calendar day: fixed UTC offset, or `null` when the day contains a DST transition. */
const STABLE_DAY_OFFSET = new Map<number, number | null>();

/**
 * Returns all valid UTC epoch timestamps matching a Copenhagen wall-clock time.
 *
 * - Normal hour: 1 candidate
 * - DST fall-back repeated hour (e.g. `2025-10-26 02:00`): 2 candidates `[CEST, CET]`
 * - DST spring-forward skipped hour (e.g. `2025-03-30 02:00`): 0 candidates
 */
export function dkLocalToUtcCandidates(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute = 0,
  second = 0,
): number[] {
  const normalized = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  const target: LocalDateTimeParts = {
    year: normalized.getUTCFullYear(),
    month: normalized.getUTCMonth() + 1,
    day: normalized.getUTCDate(),
    hour: normalized.getUTCHours(),
    minute: normalized.getUTCMinutes(),
    second: normalized.getUTCSeconds(),
  };

  const asUtc = normalized.getTime();

  // Fast path: a local calendar day without a DST transition has one fixed offset.
  const dayKey = target.year * 10_000 + target.month * 100 + target.day;
  let stableOffset = STABLE_DAY_OFFSET.get(dayKey);
  if (stableOffset === undefined) {
    const dayStartAsUtc = Date.UTC(target.year, target.month - 1, target.day);
    const offA = getDkOffsetMs(dayStartAsUtc - 3 * MS_PER_HOUR);
    const offB = getDkOffsetMs(dayStartAsUtc + 27 * MS_PER_HOUR);
    stableOffset = offA === offB ? offA : null;
    if (STABLE_DAY_OFFSET.size >= 50_000) STABLE_DAY_OFFSET.clear();
    STABLE_DAY_OFFSET.set(dayKey, stableOffset);
  }
  if (stableOffset !== null) {
    return [asUtc - stableOffset];
  }

  // DST transition day: sample offsets on both sides of the transition.
  const offsetBefore = getDkOffsetMs(asUtc - 24 * MS_PER_HOUR);
  const offsetAfter = getDkOffsetMs(asUtc + 24 * MS_PER_HOUR);
  const offsetMid = getDkOffsetMs(asUtc);

  const uniqueOffsets = new Set<number>([offsetBefore, offsetMid, offsetAfter]);
  const candidates: number[] = [];

  for (const offset of uniqueOffsets) {
    const candidate = asUtc - offset;
    if (matchesLocalParts(candidate, target) && !candidates.includes(candidate)) {
      candidates.push(candidate);
    }
  }

  candidates.sort((a, b) => a - b);
  return candidates;
}

/**
 * Converts a Europe/Copenhagen local wall-clock time to UTC epoch milliseconds.
 *
 * Handles CET (+01:00) and CEST (+02:00) transitions cleanly:
 * - On fall-back repeated hours (`2025-10-26 02:00`), returns the first (CEST) occurrence.
 * - On spring-forward nonexistent hours (`2025-03-30 02:00`), maps using the pre-transition
 *   offset (landing cleanly at `2025-03-30T01:00:00Z`, i.e. `03:00` CEST).
 */
export function dkLocalToUtcMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute = 0,
): number {
  const candidates = dkLocalToUtcCandidates(year, month, day, hour, minute, 0);
  if (candidates.length > 0) {
    return candidates[0];
  }

  const normalizedUtc = Date.UTC(year, month - 1, day, hour, minute, 0);
  const offsetBefore = getDkOffsetMs(normalizedUtc - 6 * MS_PER_HOUR);
  return normalizedUtc - offsetBefore;
}

/**
 * Extracts a trailing unit multiplier keyword (`kwh`, `mwh`, `wh`) if present in text.
 */
export function detectEnergyUnit(raw: string | undefined): "kwh" | "mwh" | "wh" | null {
  if (!raw) return null;
  const cleaned = raw.toLowerCase().replace(/[\s[\](){}_\-./]/g, "");
  if (cleaned === "mwh" || /(?:^|[^a-z])mwh(?:[^a-z]|$)/i.test(raw)) return "mwh";
  if (cleaned === "kwh" || /(?:^|[^a-z])kwh(?:[^a-z]|$)/i.test(raw)) return "kwh";
  if (cleaned === "wh" || /(?:^|[^a-z])wh(?:[^a-z]|$)/i.test(raw)) return "wh";
  return null;
}

/**
 * Parses a Danish or international numeric string into a JavaScript number.
 *
 * Handles:
 * - Danish thousands + decimal: `"1.234,56"` -> `1234.56`
 * - English thousands + decimal: `"1,234.56"` -> `1234.56`
 * - Single decimal separator: `"0,45"` -> `0.45`, `"0.45"` -> `0.45`, `"1,234"` -> `1.234`
 * - Whitespace, NBSP (`\u00A0`), narrow NBSP (`\u202F`), Unicode minus (`−`)
 * - Unit suffixes such as `kWh`, `MWh`, `Wh` (strips the suffix; does not scale units)
 */
export interface ParseNumberOptions {
  /**
   * Column-level decision (see `detectDotThousandsColumn`): a single `.` followed by exactly
   * three digits is a Danish thousands separator (`"1.234"` -> `1234`) instead of a decimal point.
   */
  dotIsThousands?: boolean;
}

export function parseDanishNumber(raw: string | undefined, options?: ParseNumberOptions): number {
  if (raw === undefined || raw === null) return Number.NaN;

  let s = String(raw)
    .replace(/\uFEFF/g, "")
    .replace(/[\u2212\u2013\u2014]/g, "-")
    .replace(/[\s\u00A0\u202F\u2009']/g, "")
    .trim();

  if (!s) return Number.NaN;

  // Strip trailing unit or currency labels if attached directly to the number.
  s = s.replace(UNIT_SUFFIX_RE, "");
  if (!s) return Number.NaN;

  // Scientific notation without grouping separators.
  if (/[eE]/.test(s) && !s.includes(",")) {
    if (!NUMBER_RE.test(s)) return Number.NaN;
    const parsed = Number(s);
    return Number.isFinite(parsed) ? parsed : Number.NaN;
  }

  const lastComma = s.lastIndexOf(",");
  const lastDot = s.lastIndexOf(".");

  if (lastComma !== -1 && lastDot !== -1) {
    if (lastComma > lastDot) {
      // Danish style: 1.234,56
      s = s.replace(/\./g, "").replace(",", ".");
    } else {
      // English style: 1,234.56
      s = s.replace(/,/g, "");
    }
  } else if (lastComma !== -1) {
    const commaCount = (s.match(/,/g) ?? []).length;
    if (commaCount > 1) {
      // Multiple commas must represent thousands grouping (e.g. 1,234,567).
      if (/^[+-]?\d{1,3}(?:,\d{3})+$/.test(s)) {
        s = s.replace(/,/g, "");
      } else {
        return Number.NaN;
      }
    } else {
      // Single comma is treated as Danish decimal separator (e.g. 0,45 or 1,250 kWh).
      s = s.replace(",", ".");
    }
  } else if (lastDot !== -1) {
    const dotCount = (s.match(/\./g) ?? []).length;
    if (dotCount > 1) {
      // Multiple dots represent thousands grouping (e.g. 1.234.567).
      if (/^[+-]?\d{1,3}(?:\.\d{3})+$/.test(s)) {
        s = s.replace(/\./g, "");
      } else {
        return Number.NaN;
      }
    } else if (options?.dotIsThousands && /^[+-]?[1-9]\d{0,2}\.\d{3}$/.test(s)) {
      // Column was detected as Danish thousands grouping (e.g. Wh files: 1.234 = 1234).
      s = s.replace(".", "");
    }
    // Otherwise a single dot is kept as decimal separator (e.g. 0.45 or 1.234 kWh).
  }

  if (!NUMBER_RE.test(s)) return Number.NaN;
  const parsed = Number(s);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (year < 1970 || year > 2200 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const probe = new Date(Date.UTC(year, month - 1, day));
  return (
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() + 1 === month &&
    probe.getUTCDate() === day
  );
}

function isValidTime(hour: number, minute: number, second: number): boolean {
  if (minute < 0 || minute > 59 || second < 0 || second > 59) return false;
  if (hour === 24) return minute === 0 && second === 0;
  return hour >= 0 && hour <= 23;
}

interface ParsedTimeRange {
  startHour: number;
  startMinute: number;
  startSecond: number;
  endHour?: number;
  endMinute?: number;
  endSecond?: number;
}

function parseTimeOrRange(raw: string): ParsedTimeRange | null {
  const cleaned = raw
    .replace(/[\u00A0\u202F]/g, " ")
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/^kl\.?\s*/i, "")
    .trim();

  if (!cleaned) return null;

  const rangeMatch = cleaned.match(
    /^(\d{1,2})(?:[:.](\d{2})(?:[:.](\d{2}))?)?\s*-\s*(\d{1,2})(?:[:.](\d{2})(?:[:.](\d{2}))?)?$/,
  );
  if (rangeMatch) {
    const startHour = Number(rangeMatch[1]);
    const startMinute = Number(rangeMatch[2] ?? "0");
    const startSecond = Number(rangeMatch[3] ?? "0");
    const endHour = Number(rangeMatch[4]);
    const endMinute = Number(rangeMatch[5] ?? "0");
    const endSecond = Number(rangeMatch[6] ?? "0");
    if (!isValidTime(startHour, startMinute, startSecond)) return null;
    if (!isValidTime(endHour, endMinute, endSecond)) return null;
    return { startHour, startMinute, startSecond, endHour, endMinute, endSecond };
  }

  const singleMatch = cleaned.match(/^(\d{1,2})(?:[:.](\d{2})(?:[:.](\d{2}))?(?:\.\d+)?)?$/);
  if (singleMatch) {
    const startHour = Number(singleMatch[1]);
    const startMinute = Number(singleMatch[2] ?? "0");
    const startSecond = Number(singleMatch[3] ?? "0");
    if (!isValidTime(startHour, startMinute, startSecond)) return null;
    return { startHour, startMinute, startSecond };
  }

  return null;
}

function resolveLocalOrUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  timezone: "dk" | "utc",
): number | null {
  if (!isValidCalendarDate(year, month, day) || !isValidTime(hour, minute, second)) {
    return null;
  }

  if (timezone === "utc") {
    return Date.UTC(year, month - 1, day, hour, minute, second);
  }

  // Handle second precision cleanly while preserving DST rules via minute-level helper.
  return dkLocalToUtcMs(year, month, day, hour, minute) + second * 1000;
}

function parseTimezoneOffsetMs(offsetRaw: string): number | null {
  if (offsetRaw === "Z" || offsetRaw === "z") return 0;
  const m = offsetRaw.match(/^([+-])(\d{2}):?(\d{2})?$/);
  if (!m) return null;
  const sign = m[1] === "+" ? 1 : -1;
  const hours = Number(m[2]);
  const minutes = Number(m[3] ?? "0");
  if (hours > 23 || minutes > 59) return null;
  return sign * (hours * MS_PER_HOUR + minutes * MS_PER_MINUTE);
}

/**
 * Converts an Excel serial date number to its naive wall-clock components.
 *
 * Excel stores no timezone: `45658.041667` simply means "2025-01-01 01:00" in whatever
 * clock the exporting system used. Danish utility exports use Danish local time, so callers
 * must resolve the returned parts with `dkLocalToUtcCandidates` (DST aware) — NOT treat the
 * serial as UTC. Rounded to the nearest second so `0.041666…` yields exactly 01:00:00.
 */
export function excelSerialToLocalParts(
  serial: number,
  date1904OffsetDays = 0,
): LocalDateTimeParts | null {
  const adjusted = serial + date1904OffsetDays;
  if (!Number.isFinite(adjusted) || adjusted < EXCEL_SERIAL_MIN || adjusted > EXCEL_SERIAL_MAX) {
    return null;
  }
  const d = new Date(Math.round((adjusted - EXCEL_UNIX_EPOCH_OFFSET_DAYS) * 86_400) * 1000);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
    second: d.getUTCSeconds(),
  };
}

/** Matches Excel time-of-day fractions such as `0.041666666`, `0,5`, `4.166E-2`, `1`, `1.0`, or a full serial. */
const EXCEL_TIME_FRACTION_RE =
  /^(?:0(?:[.,]\d+)?|[.,]\d+|1(?:[.,]0+)?|\d{5}(?:[.,]\d+)?|\d+(?:[.,]\d+)?[eE][+-]?\d+)$/;

export interface ExcelTimeFraction {
  hour: number;
  minute: number;
  second: number;
  /** `1` when the fraction represents `24:00` (`"1"` / `"1.0"`) or rounds up to next midnight (`0.9999999`). */
  dayCarry: number;
}

/**
 * Parses an Excel time cell stored as a fraction of a day (`0.041666` -> 01:00:00).
 * - `"1"` / `"1.0"` means 24:00 -> `{ hour: 0, minute: 0, second: 0, dayCarry: 1 }`.
 * - `"0.9999999"` rounds to next midnight -> `{ hour: 0, minute: 0, second: 0, dayCarry: 1 }`.
 * - Scientific notation (`4.1666666666666664E-2`) is supported.
 * - A full serial (`45658.5`) contributes only its fractional time part.
 */
export function parseExcelTimeFraction(raw: string): ExcelTimeFraction | null {
  const trimmed = raw.trim();
  if (!EXCEL_TIME_FRACTION_RE.test(trimmed)) return null;
  const value = Number(trimmed.replace(",", "."));
  if (!Number.isFinite(value) || value < 0) return null;

  if (value === 1) {
    return { hour: 0, minute: 0, second: 0, dayCarry: 1 };
  }
  if (value > 1 && value < EXCEL_SERIAL_MIN) {
    // Reject unrelated integers/sci values like "1e5" that are neither fractions nor serials.
    return null;
  }

  const fraction = value >= 1 ? value - Math.floor(value) : value;
  const totalSeconds = Math.round(fraction * 86_400);
  if (totalSeconds >= 86_400) {
    return { hour: 0, minute: 0, second: 0, dayCarry: 1 };
  }
  return {
    hour: Math.floor(totalSeconds / 3600),
    minute: Math.floor((totalSeconds % 3600) / 60),
    second: totalSeconds % 60,
    dayCarry: 0,
  };
}

function applyExcelTime(parts: LocalDateTimeParts, time: ExcelTimeFraction): LocalDateTimeParts {
  if (time.dayCarry === 0) {
    return { ...parts, hour: time.hour, minute: time.minute, second: time.second };
  }
  const rolled = new Date(
    Date.UTC(parts.year, parts.month - 1, parts.day + time.dayCarry, time.hour, time.minute, time.second),
  );
  return {
    year: rolled.getUTCFullYear(),
    month: rolled.getUTCMonth() + 1,
    day: rolled.getUTCDate(),
    hour: rolled.getUTCHours(),
    minute: rolled.getUTCMinutes(),
    second: rolled.getUTCSeconds(),
  };
}

/**
 * Converts an Excel serial date number (1900 date system) to a UTC epoch timestamp,
 * interpreting the wall-clock value as UTC. Only used for range validation / UTC-mode files;
 * Danish files go through `excelSerialToLocalParts` + `dkLocalToUtcCandidates`.
 */
export function excelSerialToUtcMs(serial: number): number | null {
  if (!Number.isFinite(serial) || serial < EXCEL_SERIAL_MIN || serial > EXCEL_SERIAL_MAX) {
    return null;
  }
  return Math.round((serial - EXCEL_UNIX_EPOCH_OFFSET_DAYS) * 86_400) * 1000;
}

/**
 * Extracts raw calendar date + time components when a string has no explicit timezone offset.
 * Used internally to disambiguate consecutive DST fall-back hours in Danish CSV exports.
 */
export function parseNaiveLocalParts(
  raw: string,
  options?: { timeRaw?: string; isEndInterval?: boolean; date1904OffsetDays?: number },
): LocalDateTimeParts | null {
  const s = raw
    .replace(/\uFEFF/g, "")
    .replace(/[\u00A0\u202F]/g, " ")
    .replace(/[\u2013\u2014]/g, "-")
    .trim();
  if (!s) return null;

  // Excel serial date (optionally with fraction = time of day) in the date cell.
  if (EXCEL_SERIAL_RE.test(s)) {
    const serial = Number(s.replace(",", "."));
    const timeRaw = (options?.timeRaw ?? "").trim();
    const parts = excelSerialToLocalParts(
      timeRaw ? Math.floor(serial) : serial,
      options?.date1904OffsetDays ?? 0,
    );
    if (!parts) return null;
    if (!timeRaw) return parts;
    const time = parseExcelTimeFraction(timeRaw);
    if (time) return applyExcelTime(parts, time);
    const range = parseTimeOrRange(timeRaw);
    if (!range) return null;
    return applyExcelTime(parts, {
      hour: range.startHour === 24 ? 0 : range.startHour,
      minute: range.startMinute,
      second: range.startSecond,
      dayCarry: range.startHour === 24 ? 1 : 0,
    });
  }

  let year = 0;
  let month = 0;
  let day = 0;
  let timeSection = "";

  // ISO-ordered date: YYYY-MM-DD or YYYY/MM/DD
  const isoMatch = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s]+(.*))?$/);
  // Danish/European date: DD-MM-YYYY, DD.MM.YYYY, or DD/MM/YYYY
  const dkMatch = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})(?:[T\s]+(.*))?$/);

  if (isoMatch) {
    year = Number(isoMatch[1]);
    month = Number(isoMatch[2]);
    day = Number(isoMatch[3]);
    timeSection = (isoMatch[4] ?? "").trim();
  } else if (dkMatch) {
    day = Number(dkMatch[1]);
    month = Number(dkMatch[2]);
    year = Number(dkMatch[3]);
    timeSection = (dkMatch[4] ?? "").trim();
  } else {
    return null;
  }

  if (!isValidCalendarDate(year, month, day)) return null;

  // Reject strings carrying explicit ISO offsets — those are unambiguous.
  if (/(?:Z|z|[+-]\d{2}:?\d{2})$/.test(timeSection)) {
    return null;
  }

  const combinedTimeRaw = timeSection || (options?.timeRaw ?? "").trim();
  if (!combinedTimeRaw) {
    return { year, month, day, hour: 0, minute: 0, second: 0 };
  }

  // With text dates, a bare integer "1" means hour 01:00, not Excel day fraction 1.0 (24:00).
  if (!timeSection && combinedTimeRaw !== "1") {
    const fraction = parseExcelTimeFraction(combinedTimeRaw);
    if (fraction) return applyExcelTime({ year, month, day, hour: 0, minute: 0, second: 0 }, fraction);
  }

  const range = parseTimeOrRange(combinedTimeRaw);
  if (!range) return null;

  if (options?.isEndInterval && range.endHour !== undefined) {
    let endHour = range.endHour;
    if (endHour < range.startHour) {
      endHour += 24;
    }
    const rolled = new Date(
      Date.UTC(year, month - 1, day, endHour, range.endMinute ?? 0, range.endSecond ?? 0),
    );
    return {
      year: rolled.getUTCFullYear(),
      month: rolled.getUTCMonth() + 1,
      day: rolled.getUTCDate(),
      hour: rolled.getUTCHours(),
      minute: rolled.getUTCMinutes(),
      second: rolled.getUTCSeconds(),
    };
  }

  return applyExcelTime(
    { year, month, day, hour: 0, minute: 0, second: 0 },
    {
      hour: range.startHour === 24 ? 0 : range.startHour,
      minute: range.startMinute,
      second: range.startSecond,
      dayCarry: range.startHour === 24 ? 1 : 0,
    },
  );
}

/**
 * Parses a wide range of Danish utility, ISO 8601, Home Assistant, and Excel timestamps
 * into UTC epoch milliseconds. Returns `null` if the value cannot be parsed cleanly.
 */
export function parseFlexibleTimestamp(
  raw: string,
  options?: {
    timeRaw?: string;
    timezone?: "dk" | "utc";
    isEndInterval?: boolean;
    date1904OffsetDays?: number;
  },
): number | null {
  if (raw === undefined || raw === null) return null;

  const s = String(raw)
    .replace(/\uFEFF/g, "")
    .replace(/[\u00A0\u202F]/g, " ")
    .replace(/[\u2013\u2014]/g, "-")
    .trim();

  if (!s) return null;

  const timezone = options?.timezone ?? "dk";

  // ISO 8601 with explicit timezone designator (Z, +HH:MM, -HHMM, etc.).
  const isoWithTz = s.match(
    /^(\d{4})-(\d{1,2})-(\d{1,2})[T\s](\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?\s*(Z|z|[+-]\d{2}:?\d{2})$/,
  );
  if (isoWithTz) {
    const year = Number(isoWithTz[1]);
    const month = Number(isoWithTz[2]);
    const day = Number(isoWithTz[3]);
    const hour = Number(isoWithTz[4]);
    const minute = Number(isoWithTz[5]);
    const second = Number(isoWithTz[6] ?? "0");
    const offsetMs = parseTimezoneOffsetMs(isoWithTz[8]);
    if (offsetMs === null || !isValidCalendarDate(year, month, day) || !isValidTime(hour, minute, second)) {
      return null;
    }
    return Date.UTC(year, month - 1, day, hour, minute, second) - offsetMs;
  }

  // Danish/European date with explicit timezone offset (e.g. "26-10-2025 02:00+01:00").
  const dkWithTz = s.match(
    /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})[T\s](\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?\s*(Z|z|[+-]\d{2}:?\d{2})$/,
  );
  if (dkWithTz) {
    const day = Number(dkWithTz[1]);
    const month = Number(dkWithTz[2]);
    const year = Number(dkWithTz[3]);
    const hour = Number(dkWithTz[4]);
    const minute = Number(dkWithTz[5]);
    const second = Number(dkWithTz[6] ?? "0");
    const offsetMs = parseTimezoneOffsetMs(dkWithTz[8]);
    if (offsetMs === null || !isValidCalendarDate(year, month, day) || !isValidTime(hour, minute, second)) {
      return null;
    }
    return Date.UTC(year, month - 1, day, hour, minute, second) - offsetMs;
  }

  // Naive ISO or Danish/European date (+ optional embedded or separate time/range).
  // Excel serials ("45658.041667") are handled here too: they are naive wall-clock values.
  const naive = parseNaiveLocalParts(s, {
    timeRaw: options?.timeRaw,
    isEndInterval: options?.isEndInterval,
    date1904OffsetDays: options?.date1904OffsetDays,
  });
  if (naive) {
    return resolveLocalOrUtc(
      naive.year,
      naive.month,
      naive.day,
      naive.hour,
      naive.minute,
      naive.second,
      timezone,
    );
  }

  return null;
}

/**
 * Shared DST-aware timestamp resolver for both CSV/XLSX and JSON parsers.
 * - Fall-back repeated hour (`02:00` CEST vs CET): disambiguated using per-stream order + last UTC.
 * - Spring-forward nonexistent hour (`02:00`–`02:59`): flagged as `{ utcMs: null, nonexistent: true }`.
 */
export function resolveRowTimestamp(
  dateRaw: string,
  timeRaw: string | undefined,
  timezone: "dk" | "utc",
  date1904OffsetDays: number,
  lastUtc: number | undefined,
  descending: boolean,
): { utcMs: number | null; nonexistent: boolean } {
  if (timezone === "dk") {
    const naive = parseNaiveLocalParts(dateRaw, { timeRaw, date1904OffsetDays });
    if (naive) {
      const candidates = dkLocalToUtcCandidates(
        naive.year,
        naive.month,
        naive.day,
        naive.hour,
        naive.minute,
        naive.second,
      );
      if (candidates.length === 0) return { utcMs: null, nonexistent: true };
      if (candidates.length === 1) return { utcMs: candidates[0], nonexistent: false };
      const [cest, cet] = candidates;
      if (descending) {
        return { utcMs: lastUtc !== undefined && cet >= lastUtc ? cest : cet, nonexistent: false };
      }
      return { utcMs: lastUtc !== undefined && cest <= lastUtc ? cet : cest, nonexistent: false };
    }
  }
  return {
    utcMs: parseFlexibleTimestamp(dateRaw, { timeRaw, timezone, date1904OffsetDays }),
    nonexistent: false,
  };
}
