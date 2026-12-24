const DK_FORMATTER = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Copenhagen",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export interface CalendarDateParts {
  year: number;
  month: number;
  day: number;
}

/** Parses a strict `YYYY-MM-DD` calendar date and rejects invalid dates like `2025-02-30`. */
export function parseCalendarDate(dateStr: string): CalendarDateParts | null {
  const match = DATE_RE.exec(dateStr);
  if (!match) {
    return null;
  }
  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

/** Formats calendar parts as `YYYY-MM-DD`. */
export function formatCalendarDate(year: number, month: number, day: number): string {
  const y = String(year).padStart(4, "0");
  const m = String(month).padStart(2, "0");
  const d = String(day).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** Adds whole calendar days to a validated `YYYY-MM-DD` string. */
export function addCalendarDays(dateStr: string, days: number): string {
  const parts = parseCalendarDate(dateStr);
  if (!parts) {
    throw new Error(`Invalid calendar date: ${dateStr}`);
  }
  const dt = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + days));
  return formatCalendarDate(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

/** Returns whole calendar days `b - a` for valid `YYYY-MM-DD` strings. */
export function diffCalendarDays(a: string, b: string): number {
  const pa = parseCalendarDate(a);
  const pb = parseCalendarDate(b);
  if (!pa || !pb) {
    throw new Error(`Invalid calendar dates: ${a}, ${b}`);
  }
  const msA = Date.UTC(pa.year, pa.month - 1, pa.day);
  const msB = Date.UTC(pb.year, pb.month - 1, pb.day);
  return Math.round((msB - msA) / 86_400_000);
}

/** Returns `dateStr` shifted back by `years`, clamping Feb 29 to Feb 28 when needed. */
export function subtractCalendarYears(dateStr: string, years: number): string {
  const parts = parseCalendarDate(dateStr);
  if (!parts) {
    throw new Error(`Invalid calendar date: ${dateStr}`);
  }
  const targetYear = parts.year - years;
  const maxDay = new Date(Date.UTC(targetYear, parts.month, 0)).getUTCDate();
  return formatCalendarDate(targetYear, parts.month, Math.min(parts.day, maxDay));
}

function getDkWallAsUtcMs(utcMs: number): number {
  const parts = DK_FORMATTER.formatToParts(new Date(utcMs));
  let year = 0;
  let month = 1;
  let day = 1;
  let hour = 0;
  let minute = 0;
  let second = 0;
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
      case "hour":
        hour = Number.parseInt(part.value, 10);
        if (hour === 24) hour = 0;
        break;
      case "minute":
        minute = Number.parseInt(part.value, 10);
        break;
      case "second":
        second = Number.parseInt(part.value, 10);
        break;
      default:
        break;
    }
  }
  return Date.UTC(year, month - 1, day, hour, minute, second);
}

/** Converts a Danish local calendar date `YYYY-MM-DD` at `00:00:00` to UTC epoch ms. */
export function parseDkDateStartUtcMs(dateStr: string): number {
  const parts = parseCalendarDate(dateStr);
  if (!parts) {
    throw new Error(`Invalid calendar date: ${dateStr}`);
  }
  const wallUtcMs = Date.UTC(parts.year, parts.month - 1, parts.day, 0, 0, 0);
  const initialOffset = getDkWallAsUtcMs(wallUtcMs) - wallUtcMs;
  const refined = wallUtcMs - initialOffset;
  const refinedOffset = getDkWallAsUtcMs(refined) - refined;
  return wallUtcMs - refinedOffset;
}

/** Returns the current Danish calendar date (`Europe/Copenhagen`) as `YYYY-MM-DD`. */
export function getCurrentDkDate(nowMs = Date.now()): string {
  const parts = DK_FORMATTER.formatToParts(new Date(nowMs));
  let year = 0;
  let month = 1;
  let day = 1;
  for (const part of parts) {
    if (part.type === "year") year = Number.parseInt(part.value, 10);
    if (part.type === "month") month = Number.parseInt(part.value, 10);
    if (part.type === "day") day = Number.parseInt(part.value, 10);
  }
  return formatCalendarDate(year, month, day);
}

/**
 * Parses an ISO timestamp as UTC.
 * Energi Data Service returns `HourUTC`/`TimeUTC` without a trailing `"Z"`.
 */
export function parseUtcIsoTimestamp(raw: string): number {
  const trimmed = raw.trim();
  if (!trimmed) {
    return Number.NaN;
  }
  const hasZone = trimmed.endsWith("Z") || /[+-]\d{2}:\d{2}$/.test(trimmed);
  return Date.parse(hasZone ? trimmed : `${trimmed}Z`);
}

/** Returns the shared Cloudflare edge cache when running in Workers, or `null` in Node tests. */
export function getEdgeCache(): Cache | null {
  if (typeof caches === "undefined") {
    return null;
  }
  return caches.default ?? null;
}

/** Parses an HTTP `Retry-After` header into milliseconds, capped to keep Worker latencies bounded. */
export function parseRetryAfterMs(headerValue: string | null, maxMs = 3000): number | null {
  if (!headerValue) {
    return null;
  }
  const trimmed = headerValue.trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const seconds = Number.parseFloat(trimmed);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.min(Math.round(seconds * 1000), maxMs);
    }
  }
  const asDate = Date.parse(trimmed);
  if (Number.isFinite(asDate)) {
    const delta = asDate - Date.now();
    return Math.min(Math.max(delta, 0), maxMs);
  }
  return null;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
