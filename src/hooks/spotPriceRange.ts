import {
  formatIsoDateLocalDk,
  readApiError,
  shiftYearsIsoDate,
} from "./spotPriceDateUtils.ts";
import type {
  ConsumptionDataset,
  PriceArea,
  SpotPriceSeries,
} from "../types/domain.ts";

/** Earliest date supported by `GET /api/prices` (`worker/index.ts` `MIN_PRICE_DATE`). */
export const MIN_SPOT_PRICE_DATE = "2020-01-01";
/** Maximum inclusive calendar day span supported by `GET /api/prices` (~4 years incl. leap day). */
export const MAX_SPOT_PRICE_RANGE_DAYS = 1462;

const MS_PER_DAY = 86_400_000;

function parseIsoDayUtcMs(isoDate: string): number {
  const [y, m, d] = isoDate.split("-").map(Number);
  return Date.UTC(y, (m ?? 1) - 1, d ?? 1);
}

function formatUtcDayIso(utcMs: number): string {
  const dt = new Date(utcMs);
  const y = String(dt.getUTCFullYear()).padStart(4, "0");
  const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function addIsoCalendarDays(isoDate: string, deltaDays: number): string {
  return formatUtcDayIso(parseIsoDayUtcMs(isoDate) + deltaDays * MS_PER_DAY);
}

export function inclusiveCalendarDays(fromDate: string, toDate: string): number {
  return Math.round((parseIsoDayUtcMs(toDate) - parseIsoDayUtcMs(fromDate)) / MS_PER_DAY) + 1;
}

function maxIsoDate(a: string, b: string): string {
  return a >= b ? a : b;
}

function minIsoDate(a: string, b: string): string {
  return a <= b ? a : b;
}

/** Canonical cache key for `spotCacheRef` combining `(priceArea, fromDate, toDate)`. */
export function buildSpotCacheKey(area: PriceArea, fromDate: string, toDate: string): string {
  return `${area}|${fromDate}|${toDate}`;
}

/**
 * Degraded fallback responses (`degraded: true`) and empty payloads must never be cached in
 * `spotCacheRef`, ensuring manual retries and midnight `todayIso` rollovers re-query `/api/prices`.
 */
export function shouldCacheSpotSeries(series: SpotPriceSeries): boolean {
  return series.degraded !== true && Array.isArray(series.points) && series.points.length > 0;
}

/**
 * Resolves the `[fromDate, toDate]` window for `GET /api/prices`.
 *
 * - Default (demo or datasets within the trailing 3-year window): `[todayIso - 3 years, todayIso]`.
 * - Uploaded historical CSVs reaching earlier than `todayIso - 3 years`: dynamically shifts/widens
 *   the query range to match the dataset's historical span (up to `MAX_SPOT_PRICE_RANGE_DAYS` = 4 years
 *   back to `2020-01-01`).
 */
export function resolveSpotDateRange(
  todayIso: string,
  customDataset: ConsumptionDataset | null,
): { fromDate: string; toDate: string } {
  const defaultFrom = maxIsoDate(MIN_SPOT_PRICE_DATE, shiftYearsIsoDate(todayIso, -3));
  const defaultTo = todayIso;

  if (
    !customDataset ||
    customDataset.points.length === 0 ||
    !Number.isFinite(customDataset.fromUtcMs) ||
    !Number.isFinite(customDataset.toUtcMs)
  ) {
    return { fromDate: defaultFrom, toDate: defaultTo };
  }

  const dsFromRaw = formatIsoDateLocalDk(new Date(customDataset.fromUtcMs));
  const dsToRaw = formatIsoDateLocalDk(new Date(customDataset.toUtcMs));

  // Datasets ending entirely before 2020-01-01 cannot match EDS prices; keep default 3y window.
  if (dsToRaw < MIN_SPOT_PRICE_DATE) {
    return { fromDate: defaultFrom, toDate: defaultTo };
  }

  const reqFrom = maxIsoDate(MIN_SPOT_PRICE_DATE, dsFromRaw);
  const reqTo = minIsoDate(defaultTo, maxIsoDate(reqFrom, dsToRaw));

  // Already covered by the default trailing 3-year window -> preserve full 36m spot context & cache hit.
  if (reqFrom >= defaultFrom && reqTo <= defaultTo) {
    return { fromDate: defaultFrom, toDate: defaultTo };
  }

  // If extending from `reqFrom` all the way to `todayIso` fits within the 4-year API limit, do so.
  if (inclusiveCalendarDays(reqFrom, defaultTo) <= MAX_SPOT_PRICE_RANGE_DAYS) {
    return { fromDate: reqFrom, toDate: defaultTo };
  }

  // Historical archive older than 4 years from today: anchor on the dataset's end date (`reqTo`).
  const toDate = reqTo;
  if (inclusiveCalendarDays(reqFrom, toDate) > MAX_SPOT_PRICE_RANGE_DAYS) {
    const clippedFrom = maxIsoDate(
      MIN_SPOT_PRICE_DATE,
      addIsoCalendarDays(toDate, -(MAX_SPOT_PRICE_RANGE_DAYS - 1)),
    );
    return { fromDate: clippedFrom, toDate };
  }

  // For sub-year historical uploads (e.g. 3 months in 2022), include up to 3 trailing years of spot
  // context (clamped to 2020-01-01) so forecast seasonality & anchor stay calibrated.
  if (inclusiveCalendarDays(reqFrom, toDate) < 365) {
    const contextFrom = maxIsoDate(MIN_SPOT_PRICE_DATE, shiftYearsIsoDate(toDate, -3));
    return { fromDate: minIsoDate(reqFrom, contextFrom), toDate };
  }

  return { fromDate: reqFrom, toDate };
}

/**
 * Fetches `/api/prices` for `(area, fromDate, toDate)` using `cache` keyed by
 * `buildSpotCacheKey(area, fromDate, toDate)` and skipping cache writes when `degraded === true`.
 */
export async function fetchSpotPricesWithCache(params: {
  cache: Map<string, SpotPriceSeries>;
  area: PriceArea;
  fromDate: string;
  toDate: string;
  fetchFn?: typeof fetch;
  signal?: AbortSignal;
}): Promise<{ key: string; series: SpotPriceSeries; fromCache: boolean }> {
  const key = buildSpotCacheKey(params.area, params.fromDate, params.toDate);
  const cached = params.cache.get(key);
  if (cached) {
    return { key, series: cached, fromCache: true };
  }

  const fetchImpl = params.fetchFn ?? fetch;
  const url = `/api/prices?area=${encodeURIComponent(params.area)}&from=${encodeURIComponent(params.fromDate)}&to=${encodeURIComponent(params.toDate)}&resolution=hour`;
  const res = await fetchImpl(url, { signal: params.signal });
  if (!res.ok) {
    throw new Error(await readApiError(res, "Kunne ikke hente historiske spotpriser"));
  }
  const series = (await res.json()) as SpotPriceSeries;
  if (shouldCacheSpotSeries(series)) {
    params.cache.set(key, series);
  }
  return { key, series, fromCache: false };
}
