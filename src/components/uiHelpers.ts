import type { VatMode } from "../types/domain";
import { VAT_MULTIPLIER } from "../lib/engine/dk-rates";

const kwhFormatter0 = new Intl.NumberFormat("da-DK", {
  maximumFractionDigits: 0,
});

const kwhFormatter1 = new Intl.NumberFormat("da-DK", {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

const pctFormatter1 = new Intl.NumberFormat("da-DK", {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

const dateDkFormatter = new Intl.DateTimeFormat("da-DK", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "Europe/Copenhagen",
});

const monthLongFormatter = new Intl.DateTimeFormat("da-DK", {
  month: "short",
  year: "2-digit",
  timeZone: "Europe/Copenhagen",
});

export function formatKwh(kwh: number, decimals: 0 | 1 = 0): string {
  const safe = Number.isFinite(kwh) ? kwh : 0;
  return `${(decimals === 1 ? kwhFormatter1 : kwhFormatter0).format(safe)}\u00a0kWh`;
}

export function formatNumberDa(value: number, decimals = 0): string {
  const safe = Number.isFinite(value) ? value : 0;
  const formatted = new Intl.NumberFormat("da-DK", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(Math.abs(safe) < 1e-12 ? 0 : safe);
  const clean = /^-(?:0(?:,0+)?)$/.test(formatted) ? formatted.slice(1) : formatted;
  return clean.replace(/^-/, "\u2212");
}

export function formatPct(pct: number, decimals = 1): string {
  const safe = Number.isFinite(pct) ? pct : 0;
  const raw =
    decimals === 1
      ? pctFormatter1.format(Math.abs(safe) < 1e-12 ? 0 : safe)
      : formatNumberDa(safe, decimals);
  const clean = /^-(?:0(?:,0+)?)$/.test(raw) ? raw.slice(1) : raw;
  return `${clean.replace(/^-/, "\u2212")}\u00a0%`;
}

export function formatDateDa(utcMs: number): string {
  if (!Number.isFinite(utcMs)) return "–";
  return dateDkFormatter.format(new Date(utcMs));
}

export function formatMonthKeyDa(monthKey: string): string {
  const [yStr, mStr] = monthKey.split("-");
  const y = Number(yStr);
  const m = Number(mStr);
  if (!Number.isFinite(y) || !Number.isFinite(m) || m < 1 || m > 12) {
    return monthKey;
  }
  return monthLongFormatter
    .format(new Date(Date.UTC(y, m - 1, 15, 12, 0, 0)))
    .replace(/\.\s*/, ".\u00a0");
}

export function formatIsoDateLocalDk(date: Date): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Copenhagen",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const map: Record<string, string> = {};
  for (const p of parts) {
    map[p.type] = p.value;
  }
  return `${map.year}-${map.month}-${map.day}`;
}

export function shiftYearsIsoDate(isoDate: string, yearsDelta: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  const targetYear = y + yearsDelta;
  const maxDay = new Date(Date.UTC(targetYear, m, 0)).getUTCDate();
  const safeDay = Math.min(d, maxDay);
  return `${String(targetYear).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(safeDay).padStart(2, "0")}`;
}

/** Convert an ex-moms DKK/kWh amount into øre/kWh displayed under the active vatMode. */
export function dkkExMomsToDisplayOre(
  amountExMoms: number,
  vatMode: VatMode,
): number {
  const factor = vatMode === "incl" ? VAT_MULTIPLIER : 1;
  return amountExMoms * factor * 100;
}

/** Convert a user-entered øre/kWh value under the active vatMode back to DKK/kWh ekskl. moms. */
export function displayOreToDkkExMoms(
  oreDisplay: number,
  vatMode: VatMode,
): number {
  const factor = vatMode === "incl" ? VAT_MULTIPLIER : 1;
  return oreDisplay / 100 / factor;
}

/** Convert an ex-moms DKK amount into display DKK under the active vatMode. */
export function dkkExMomsToDisplayDkk(
  amountExMoms: number,
  vatMode: VatMode,
): number {
  return amountExMoms * (vatMode === "incl" ? VAT_MULTIPLIER : 1);
}

/** Convert a user-entered DKK amount under the active vatMode back to DKK ekskl. moms. */
export function displayDkkToDkkExMoms(
  dkkDisplay: number,
  vatMode: VatMode,
): number {
  return dkkDisplay / (vatMode === "incl" ? VAT_MULTIPLIER : 1);
}

/** Parse Danish or dot-decimal numeric input cleanly. */
export function parseLooseNumber(raw: string): number | null {
  const cleaned = raw.trim().replace(/\s+/g, "").replace(",", ".");
  if (!cleaned) return null;
  const val = Number(cleaned);
  return Number.isFinite(val) ? val : null;
}

/** Format numeric input string for controlled inputs using Danish comma. */
export function formatInputDecimal(value: number, decimals = 1): string {
  if (!Number.isFinite(value)) return "";
  return value.toFixed(decimals).replace(".", ",");
}

/** Pick the first applicable amount from PricePeriod[] for a given price area. */
export function latestPeriodAmount(
  periods: Array<{ amountDkkExMoms: number; region?: "DK1" | "DK2"; fromUtcMs?: number; toUtcMs?: number }>,
  area: "DK1" | "DK2",
  fallback: number,
): number {
  if (!periods.length) return fallback;
  const matching = periods.filter((p) => !p.region || p.region === area);
  const pool = matching.length > 0 ? matching : periods;
  const regionPreferred = pool.filter((p) => p.region === area);
  const finalPool = regionPreferred.length > 0 ? regionPreferred : pool;
  const sorted = [...finalPool].sort(
    (a, b) => (b.fromUtcMs ?? 0) - (a.fromUtcMs ?? 0),
  );
  const now = Date.now();
  const active = sorted.find(
    (p) =>
      (p.fromUtcMs === undefined || p.fromUtcMs <= now) &&
      (p.toUtcMs === undefined || p.toUtcMs > now),
  );
  return (active ?? sorted[0]).amountDkkExMoms;
}
