import type { PriceArea, Resolution, SpotPriceSeries } from "../src/types/domain.ts";
import { SPOT_SNAPSHOT } from "./data/spot-snapshot.ts";
import {
  addCalendarDays,
  formatCalendarDate,
  getEdgeCache,
  parseCalendarDate,
  parseDkDateStartUtcMs,
  parseRetryAfterMs,
  parseUtcIsoTimestamp,
  sleep,
} from "./dk-date.ts";
import {
  clampRetryAfterSeconds,
  isRecordObject,
  isTimeoutError,
  readJsonWithByteLimit,
  ResponseTooLargeError,
} from "./utils.ts";

const EDS_BASE_URL = "https://api.energidataservice.dk/dataset";
const EDS_MAX_RETRIES = 2;
const EDS_TIMEOUT_MS = 10_000;
const EDS_MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
const EDS_MAX_RETRY_AFTER_MS = 3000;
const EDS_MAX_EMITTED_RETRY_AFTER_S = 300;
const EDS_CACHE_ORIGIN = "https://cache.elpris-valg.internal/eds/v1";
const CLOSED_QUARTER_MAX_AGE_SECONDS = 31_536_000;
const CURRENT_QUARTER_MAX_AGE_SECONDS = 1800;
const PARTIAL_TAIL_MAX_AGE_SECONDS = 300;
const CLOSED_QUARTER_GRACE_MS = 86_400_000;
const HOUR_MS = 3_600_000;

/** Danish local midnight `2025-10-01T00:00` CEST (`2025-09-30T22:00:00Z`). */
export const EDS_DAYAHEAD_CUTOVER_UTC_MS = Date.parse("2025-09-30T22:00:00Z");

const DK_QUARTER_FORMATTER = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Copenhagen",
  year: "numeric",
  month: "2-digit",
});

type EdsDataset = "Elspotprices" | "DayAheadPrices";

interface EdsQuarterSlot {
  dataset: EdsDataset;
  area: PriceArea;
  /** Inclusive Danish local date `YYYY-MM-DD`. */
  startDkDate: string;
  /** Exclusive Danish local date `YYYY-MM-DD`. */
  endDkDate: string;
  startUtcMs: number;
  endUtcMs: number;
  isClosed: boolean;
  /** True when fetching only a partial tail extending past `SPOT_SNAPSHOT.endUtcMs`. */
  isTailOnly?: boolean;
}

interface CachedChunkPayload {
  dataset: EdsDataset;
  /** Raw `[utcMs, dkkPerKwhExMoms]` pairs sorted ascending. */
  points: Array<[number, number]>;
}

export interface FetchSpotPricesParams {
  area: PriceArea;
  /** Inclusive Danish calendar date `YYYY-MM-DD`. */
  fromDate: string;
  /** Inclusive Danish calendar date `YYYY-MM-DD`. */
  toDate: string;
  resolution: Resolution;
}

export interface FetchSpotPricesOptions {
  fetchFn?: typeof fetch;
  cache?: Cache | null;
  nowMs?: number;
  executionCtx?: ExecutionContext;
  /** Defaults to `true`. Set `false` in unit tests exercising live-only stitch paths. */
  useSnapshot?: boolean;
  /** Override per-attempt upstream timeout (tests). */
  timeoutMs?: number;
}

export class EdsUpstreamError extends Error {
  readonly status: number;
  readonly retryAfterSeconds?: number;

  constructor(message: string, status = 502, retryAfterSeconds?: number) {
    super(message);
    this.name = "EdsUpstreamError";
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

function getQuarterStartDate(dateStr: string): string {
  const parts = parseCalendarDate(dateStr);
  if (!parts) {
    throw new Error(`Invalid date: ${dateStr}`);
  }
  const quarterStartMonth = Math.floor((parts.month - 1) / 3) * 3 + 1;
  return formatCalendarDate(parts.year, quarterStartMonth, 1);
}

function getNextQuarterStartDate(quarterStartDate: string): string {
  const parts = parseCalendarDate(quarterStartDate);
  if (!parts) {
    throw new Error(`Invalid quarter date: ${quarterStartDate}`);
  }
  const nextMonth = parts.month + 3;
  if (nextMonth > 12) {
    return formatCalendarDate(parts.year + 1, nextMonth - 12, 1);
  }
  return formatCalendarDate(parts.year, nextMonth, 1);
}

function getQuarterStartForUtcMs(utcMs: number): string {
  const parts = DK_QUARTER_FORMATTER.formatToParts(new Date(utcMs));
  let year = 1970;
  let month = 1;
  for (const part of parts) {
    if (part.type === "year") year = Number.parseInt(part.value, 10);
    if (part.type === "month") month = Number.parseInt(part.value, 10);
  }
  const quarterStartMonth = Math.floor((month - 1) / 3) * 3 + 1;
  return formatCalendarDate(year, quarterStartMonth, 1);
}

/**
 * Splits `[fromDate, toDate]` (inclusive DK dates) into calendar-quarter slots (`<= 92` days),
 * switching cleanly from `Elspotprices` to `DayAheadPrices` at `2025-10-01T00:00` DK time.
 */
export function buildEdsQuarterChunks(
  area: PriceArea,
  fromDate: string,
  toDate: string,
  nowMs = Date.now(),
): EdsQuarterSlot[] {
  const endExclusiveDate = addCalendarDays(toDate, 1);
  const slots: EdsQuarterSlot[] = [];
  let cursor = getQuarterStartDate(fromDate);

  while (cursor < endExclusiveDate) {
    const nextQuarter = getNextQuarterStartDate(cursor);
    const dataset: EdsDataset = cursor < "2025-10-01" ? "Elspotprices" : "DayAheadPrices";
    const startUtcMs = parseDkDateStartUtcMs(cursor);
    const endUtcMs = parseDkDateStartUtcMs(nextQuarter);
    const isClosed = endUtcMs + CLOSED_QUARTER_GRACE_MS <= nowMs;
    slots.push({
      dataset,
      area,
      startDkDate: cursor,
      endDkDate: nextQuarter,
      startUtcMs,
      endUtcMs,
      isClosed,
    });
    cursor = nextQuarter;
  }

  return slots;
}

/**
 * Builds a single bulk EDS query URL per dataset fetching both DK1 and DK2 (`limit=0`).
 * Energi Data Service enforces `totalcalls: 1` per dataset per IP window, so bulk-fetching
 * once and partitioning into per-quarter edge cache entries avoids HTTP 429 failures.
 */
export function buildEdsBulkUrl(
  dataset: EdsDataset,
  startDkDate: string,
  endDkDate: string,
): string {
  const isElspot = dataset === "Elspotprices";
  const timeColumn = isElspot ? "HourUTC" : "TimeUTC";
  const priceColumn = isElspot ? "SpotPriceDKK" : "DayAheadPriceDKK";
  const params = new URLSearchParams({
    start: `${startDkDate}T00:00`,
    end: `${endDkDate}T00:00`,
    filter: JSON.stringify({ PriceArea: ["DK1", "DK2"] }),
    columns: `${timeColumn},PriceArea,${priceColumn}`,
    sort: `${timeColumn} asc`,
    limit: "0",
  });
  return `${EDS_BASE_URL}/${dataset}?${params.toString()}`;
}

function buildChunkCacheRequest(
  dataset: EdsDataset,
  area: PriceArea,
  startDkDate: string,
  endDkDate: string,
  isTailOnly = false,
): Request {
  const prefix = isTailOnly ? `${EDS_CACHE_ORIGIN}/tail` : EDS_CACHE_ORIGIN;
  const keyUrl = `${prefix}/${dataset}/${area}/${startDkDate}/${endDkDate}`;
  return new Request(keyUrl, { method: "GET" });
}

function parseRawRetryAfterSeconds(headerValue: string | null): number | undefined {
  if (!headerValue) {
    return undefined;
  }
  const trimmed = headerValue.trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const secs = Number.parseFloat(trimmed);
    if (Number.isFinite(secs) && secs >= 0) {
      return Math.ceil(secs);
    }
  }
  const asDate = Date.parse(trimmed);
  if (Number.isFinite(asDate)) {
    return Math.max(0, Math.ceil((asDate - Date.now()) / 1000));
  }
  return undefined;
}

async function fetchJsonWithRetry(
  url: string,
  fetchFn: typeof fetch,
  timeoutMs = EDS_TIMEOUT_MS,
): Promise<Record<string, unknown>> {
  let attempt = 0;

  while (true) {
    let response: Response;
    const signal = AbortSignal.timeout(timeoutMs);
    try {
      response = await fetchFn(url, {
        method: "GET",
        headers: { Accept: "application/json" },
        signal,
      });
    } catch (err) {
      if (attempt < EDS_MAX_RETRIES) {
        await sleep(250 * (attempt + 1));
        attempt += 1;
        continue;
      }
      const errName = err instanceof Error ? err.name : undefined;
      console.warn(JSON.stringify({ source: "eds", code: isTimeoutError(err) ? "EDS_TIMEOUT" : "EDS_NETWORK_ERROR", ...(errName ? { detail: errName } : {}) }));
      if (isTimeoutError(err) || signal.aborted) {
        throw new EdsUpstreamError("Energi Data Service svarede ikke i tide. Prøv igen om lidt.", 504);
      }
      throw new EdsUpstreamError("Kunne ikke hente spotpriser fra Energi Data Service lige nu.", 502);
    }

    if (response.ok) {
      let payload: unknown;
      try {
        payload = await readJsonWithByteLimit(response, EDS_MAX_RESPONSE_BYTES);
      } catch (err) {
        if (err instanceof ResponseTooLargeError) {
          throw new EdsUpstreamError("Svaret fra Energi Data Service var uventet stort.", 502);
        }
        if (attempt < EDS_MAX_RETRIES) {
          await sleep(250 * (attempt + 1));
          attempt += 1;
          continue;
        }
        if (isTimeoutError(err) || signal.aborted) {
          throw new EdsUpstreamError("Energi Data Service svarede ikke i tide. Prøv igen om lidt.", 504);
        }
        throw new EdsUpstreamError("Ugyldigt JSON-svar fra Energi Data Service.", 502);
      }
      if (!isRecordObject(payload)) {
        throw new EdsUpstreamError("Uventet svarformat fra Energi Data Service.", 502);
      }
      return payload;
    }

    const retryAfterHeader = response.headers.get("Retry-After");
    await response.body?.cancel().catch(() => {});

    if (response.status === 429) {
      const rawRetrySecs = parseRawRetryAfterSeconds(retryAfterHeader);
      const clampedRetrySecs = clampRetryAfterSeconds(rawRetrySecs, 1, EDS_MAX_EMITTED_RETRY_AFTER_S);
      const retryAfterMs = parseRetryAfterMs(retryAfterHeader, EDS_MAX_RETRY_AFTER_MS);
      if (rawRetrySecs !== undefined && rawRetrySecs * 1000 > EDS_MAX_RETRY_AFTER_MS) {
        const waitHint = clampedRetrySecs !== undefined ? ` Prøv igen om ${clampedRetrySecs} sek.` : "";
        throw new EdsUpstreamError(
          `Energi Data Service har midlertidig hastighedsbegrænsning.${waitHint}`,
          429,
          clampedRetrySecs,
        );
      }
      if (attempt < EDS_MAX_RETRIES) {
        await sleep(retryAfterMs ?? 500 * Math.pow(2, attempt));
        attempt += 1;
        continue;
      }
      throw new EdsUpstreamError(
        "Energi Data Service har midlertidig hastighedsbegrænsning. Prøv igen om et øjeblik.",
        429,
        clampedRetrySecs,
      );
    }

    const retryable5xx = response.status >= 500 && response.status <= 599;
    if (retryable5xx && attempt < EDS_MAX_RETRIES) {
      await sleep(250 * Math.pow(2, attempt));
      attempt += 1;
      continue;
    }

    throw new EdsUpstreamError(
      `Energi Data Service svarede med HTTP ${response.status}.`,
      502,
    );
  }
}

async function readCachedSlot(slot: EdsQuarterSlot, cache: Cache): Promise<CachedChunkPayload | null> {
  try {
    const cached = await cache.match(
      buildChunkCacheRequest(
        slot.dataset,
        slot.area,
        slot.startDkDate,
        slot.endDkDate,
        slot.isTailOnly,
      ),
    );
    if (!cached) {
      return null;
    }
    const parsed: unknown = await cached.json();
    if (!isRecordObject(parsed) || !Array.isArray(parsed.points)) {
      return null;
    }
    const validPoints: Array<[number, number]> = [];
    for (const tuple of parsed.points) {
      if (
        Array.isArray(tuple) &&
        tuple.length === 2 &&
        typeof tuple[0] === "number" &&
        typeof tuple[1] === "number" &&
        Number.isFinite(tuple[0]) &&
        Number.isFinite(tuple[1])
      ) {
        validPoints.push([tuple[0], tuple[1]]);
      }
    }
    return { dataset: slot.dataset, points: validPoints };
  } catch {
    return null;
  }
}

async function writeCachedBucket(
  dataset: EdsDataset,
  area: PriceArea,
  startDkDate: string,
  endDkDate: string,
  points: Array<[number, number]>,
  nowMs: number,
  cache: Cache,
  isTailOnly: boolean,
  isPartialTail: boolean,
  executionCtx?: ExecutionContext,
): Promise<void> {
  const endUtcMs = parseDkDateStartUtcMs(endDkDate);
  const isClosed = !isTailOnly && endUtcMs + CLOSED_QUARTER_GRACE_MS <= nowMs;
  const cacheControl = isClosed
    ? `public, max-age=${CLOSED_QUARTER_MAX_AGE_SECONDS}, immutable`
    : isPartialTail
      ? `public, max-age=${PARTIAL_TAIL_MAX_AGE_SECONDS}`
      : `public, max-age=${CURRENT_QUARTER_MAX_AGE_SECONDS}`;
  const payload: CachedChunkPayload = { dataset, points };
  const cacheResponse = new Response(JSON.stringify(payload), {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": cacheControl,
    },
  });
  const writePromise = cache
    .put(
      buildChunkCacheRequest(dataset, area, startDkDate, endDkDate, isTailOnly),
      cacheResponse,
    )
    .catch(() => {
      // Ignore transient edge cache write failures.
    });
  if (executionCtx) {
    executionCtx.waitUntil(writePromise);
  } else {
    await writePromise;
  }
}

async function fetchDatasetBulk(
  dataset: EdsDataset,
  missingSlots: EdsQuarterSlot[],
  fetchFn: typeof fetch,
  cache: Cache | null,
  nowMs: number,
  timeoutMs: number,
  executionCtx?: ExecutionContext,
): Promise<Map<PriceArea, Array<[number, number]>>> {
  const sortedSlots = [...missingSlots].sort((a, b) => a.startDkDate.localeCompare(b.startDkDate));
  const minStartDkDate = sortedSlots[0].startDkDate;
  const maxEndDkDate = sortedSlots.reduce(
    (max, s) => (s.endDkDate > max ? s.endDkDate : max),
    sortedSlots[0].endDkDate,
  );
  const url = buildEdsBulkUrl(dataset, minStartDkDate, maxEndDkDate);
  const json = await fetchJsonWithRetry(url, fetchFn, timeoutMs);
  const records = Array.isArray(json.records) ? json.records : [];

  const timeKey = dataset === "Elspotprices" ? "HourUTC" : "TimeUTC";
  const priceKey = dataset === "Elspotprices" ? "SpotPriceDKK" : "DayAheadPriceDKK";

  // Bucket raw points by (area, quarterStartDkDate) -> Map<utcMs, dkkPerKwhExMoms>
  const areaQuarterMaps: Record<PriceArea, Map<string, Map<number, number>>> = {
    DK1: new Map(),
    DK2: new Map(),
  };
  const tailMaps: Record<PriceArea, Map<number, number>> = {
    DK1: new Map(),
    DK2: new Map(),
  };

  for (const item of records) {
    if (!isRecordObject(item)) {
      continue;
    }
    const rawTime = item[timeKey];
    const rawPrice = item[priceKey];
    if (typeof rawTime !== "string" || typeof rawPrice !== "number" || !Number.isFinite(rawPrice)) {
      continue;
    }
    const rawArea = item.PriceArea;
    if (rawArea !== "DK1" && rawArea !== "DK2") {
      continue;
    }
    const area: PriceArea = rawArea;

    const utcMs = parseUtcIsoTimestamp(rawTime);
    if (!Number.isFinite(utcMs)) {
      continue;
    }
    if (dataset === "Elspotprices" && utcMs >= EDS_DAYAHEAD_CUTOVER_UTC_MS) {
      continue;
    }
    if (dataset === "DayAheadPrices" && utcMs < EDS_DAYAHEAD_CUTOVER_UTC_MS) {
      continue;
    }

    const priceKwh = rawPrice / 1000;
    const qStart = getQuarterStartForUtcMs(utcMs);
    let qMap = areaQuarterMaps[area].get(qStart);
    if (!qMap) {
      qMap = new Map();
      areaQuarterMaps[area].set(qStart, qMap);
    }
    qMap.set(utcMs, priceKwh);
    tailMaps[area].set(utcMs, priceKwh);
  }

  // Persist fetched buckets for both DK1 and DK2 without poisoning full-quarter caches with tail slices.
  if (cache) {
    const writes: Promise<void>[] = [];
    for (const slot of sortedSlots) {
      for (const area of ["DK1", "DK2"] as const) {
        let bucketPoints: Array<[number, number]> = [];
        if (slot.isTailOnly) {
          bucketPoints = Array.from(tailMaps[area].entries())
            .filter(([ts]) => ts >= slot.startUtcMs && ts < slot.endUtcMs)
            .sort((a, b) => a[0] - b[0]);
        } else {
          const qMap = areaQuarterMaps[area].get(slot.startDkDate);
          if (qMap && qMap.size > 0) {
            bucketPoints = Array.from(qMap.entries()).sort((a, b) => a[0] - b[0]);
          }
        }
        if (bucketPoints.length === 0) {
          continue;
        }
        const expectedQuarterPoints = Math.floor((slot.endUtcMs - slot.startUtcMs) / 900_000);
        const isPartialTail =
          Boolean(slot.isTailOnly) &&
          dataset === "DayAheadPrices" &&
          bucketPoints.length < expectedQuarterPoints;
        writes.push(
          writeCachedBucket(
            dataset,
            area,
            slot.startDkDate,
            slot.endDkDate,
            bucketPoints,
            nowMs,
            cache,
            Boolean(slot.isTailOnly),
            isPartialTail,
            executionCtx,
          ),
        );
      }
    }
    if (!executionCtx) {
      await Promise.all(writes);
    }
  }

  const out = new Map<PriceArea, Array<[number, number]>>();
  for (const area of ["DK1", "DK2"] as const) {
    const collected: Array<[number, number]> = [];
    for (const qMap of areaQuarterMaps[area].values()) {
      for (const entry of qMap.entries()) {
        collected.push(entry);
      }
    }
    out.set(area, collected);
  }
  return out;
}

function readSnapshotHours(
  area: PriceArea,
  fromUtcMs: number,
  toUtcMsExclusive: number,
  target: Map<number, number>,
): number {
  const arr = area === "DK1" ? SPOT_SNAPSHOT.dk1 : SPOT_SNAPSHOT.dk2;
  const start = Math.max(fromUtcMs, SPOT_SNAPSHOT.startUtcMs);
  const end = Math.min(toUtcMsExclusive, SPOT_SNAPSHOT.endUtcMs);
  if (start >= end) {
    return 0;
  }

  const firstIdx = Math.max(0, Math.floor((start - SPOT_SNAPSHOT.startUtcMs) / SPOT_SNAPSHOT.stepMs));
  const lastIdx = Math.min(arr.length, Math.ceil((end - SPOT_SNAPSHOT.startUtcMs) / SPOT_SNAPSHOT.stepMs));
  let loaded = 0;

  for (let i = firstIdx; i < lastIdx; i += 1) {
    const val = arr[i];
    if (val === null) {
      continue;
    }
    const ts = SPOT_SNAPSHOT.startUtcMs + i * SPOT_SNAPSHOT.stepMs;
    if (ts >= fromUtcMs && ts < toUtcMsExclusive) {
      target.set(ts, val / SPOT_SNAPSHOT.scale);
      loaded += 1;
    }
  }
  return loaded;
}

/**
 * Fetches Danish day-ahead spot prices in DKK/kWh excluding moms, seamlessly stitching
 * legacy hourly `Elspotprices` (up to `2025-09-30T23:59` DK time) with 15-minute
 * `DayAheadPrices` (from `2025-10-01T00:00` DK time onwards).
 *
 * For hourly requests inside `SPOT_SNAPSHOT`, serves directly from the bundled immutable
 * snapshot with zero upstream calls. For live ranges outside the snapshot (or `quarter`
 * resolution), queries EDS once per dataset (`limit=0`) and degrades gracefully via
 * `Promise.allSettled` whenever snapshot/cache already supplied partial data.
 */
export async function fetchSpotPrices(
  params: FetchSpotPricesParams,
  options: FetchSpotPricesOptions = {},
): Promise<SpotPriceSeries> {
  const fetchFn = options.fetchFn ?? fetch;
  const nowMs = options.nowMs ?? Date.now();
  const timeoutMs = options.timeoutMs ?? EDS_TIMEOUT_MS;
  const cache = options.cache !== undefined ? options.cache : getEdgeCache();
  const useSnapshot = options.useSnapshot !== false && params.resolution === "hour";

  const fromUtcMs = parseDkDateStartUtcMs(params.fromDate);
  const endExclusiveDkDate = addCalendarDays(params.toDate, 1);
  const toUtcMsExclusive = parseDkDateStartUtcMs(endExclusiveDkDate);
  const slots = buildEdsQuarterChunks(params.area, params.fromDate, params.toDate, nowMs);

  let chunksCached = 0;
  let chunksFetched = 0;

  const stitched = new Map<number, number>();
  const liveElspotMap = new Map<number, number>();
  const liveDayAheadMap = new Map<number, number>();
  const slotsToCheckCache: EdsQuarterSlot[] = [];

  if (useSnapshot) {
    readSnapshotHours(params.area, fromUtcMs, toUtcMsExclusive, stitched);
    const tailStartDkDate = addCalendarDays(SPOT_SNAPSHOT.lastDateDk, 1);

    for (const slot of slots) {
      const reqStart = Math.max(fromUtcMs, slot.startUtcMs);
      const reqEnd = Math.min(toUtcMsExclusive, slot.endUtcMs);
      const fullyCovered =
        reqStart >= SPOT_SNAPSHOT.startUtcMs && reqEnd <= SPOT_SNAPSHOT.endUtcMs;

      if (fullyCovered) {
        chunksCached += 1;
        continue;
      }

      // If this slot only extends beyond the snapshot end, fetch just the missing live tail.
      if (
        reqStart >= SPOT_SNAPSHOT.startUtcMs &&
        reqStart < SPOT_SNAPSHOT.endUtcMs &&
        reqEnd > SPOT_SNAPSHOT.endUtcMs
      ) {
        const tailEndDkDate =
          endExclusiveDkDate < slot.endDkDate ? endExclusiveDkDate : slot.endDkDate;
        slotsToCheckCache.push({
          dataset: slot.dataset,
          area: slot.area,
          startDkDate: tailStartDkDate,
          endDkDate: tailEndDkDate,
          startUtcMs: SPOT_SNAPSHOT.endUtcMs,
          endUtcMs: parseDkDateStartUtcMs(tailEndDkDate),
          isClosed: false,
          isTailOnly: true,
        });
        continue;
      }

      slotsToCheckCache.push(slot);
    }
  } else {
    slotsToCheckCache.push(...slots);
  }

  const missingByDataset: Record<EdsDataset, EdsQuarterSlot[]> = {
    Elspotprices: [],
    DayAheadPrices: [],
  };

  if (slotsToCheckCache.length > 0 && cache) {
    const cacheResults = await Promise.all(
      slotsToCheckCache.map((slot) => readCachedSlot(slot, cache)),
    );
    for (let i = 0; i < slotsToCheckCache.length; i += 1) {
      const hit = cacheResults[i];
      const slot = slotsToCheckCache[i];
      if (hit) {
        chunksCached += 1;
        const targetMap = slot.dataset === "Elspotprices" ? liveElspotMap : liveDayAheadMap;
        for (const [utcMs, price] of hit.points) {
          if (utcMs >= fromUtcMs && utcMs < toUtcMsExclusive) {
            targetMap.set(utcMs, price);
          }
        }
      } else {
        missingByDataset[slot.dataset].push(slot);
      }
    }
  } else {
    for (const slot of slotsToCheckCache) {
      missingByDataset[slot.dataset].push(slot);
    }
  }

  const datasetsToFetch: EdsDataset[] = [];
  if (missingByDataset.Elspotprices.length > 0) datasetsToFetch.push("Elspotprices");
  if (missingByDataset.DayAheadPrices.length > 0) datasetsToFetch.push("DayAheadPrices");

  let firstUpstreamError: EdsUpstreamError | null = null;

  if (datasetsToFetch.length > 0) {
    const settled = await Promise.allSettled(
      datasetsToFetch.map(async (dataset) => {
        const missingSlots = missingByDataset[dataset];
        const byArea = await fetchDatasetBulk(
          dataset,
          missingSlots,
          fetchFn,
          cache,
          nowMs,
          timeoutMs,
          options.executionCtx,
        );
        return { dataset, slotCount: missingSlots.length, points: byArea.get(params.area) ?? [] };
      }),
    );

    for (const outcome of settled) {
      if (outcome.status === "fulfilled") {
        chunksFetched += outcome.value.slotCount;
        const targetMap =
          outcome.value.dataset === "Elspotprices" ? liveElspotMap : liveDayAheadMap;
        for (const [utcMs, price] of outcome.value.points) {
          if (utcMs >= fromUtcMs && utcMs < toUtcMsExclusive) {
            targetMap.set(utcMs, price);
          }
        }
      } else {
        const reason = outcome.reason;
        if (!firstUpstreamError) {
          firstUpstreamError =
            reason instanceof EdsUpstreamError
              ? reason
              : new EdsUpstreamError("Kunne ikke hente spotpriser fra Energi Data Service.", 502);
        }
      }
    }
  }

  // Merge live/cached Elspot points without overriding snapshot entries.
  for (const [utcMs, price] of liveElspotMap.entries()) {
    if (utcMs < EDS_DAYAHEAD_CUTOVER_UTC_MS && !stitched.has(utcMs)) {
      stitched.set(utcMs, price);
    }
  }

  // Merge live/cached DayAhead points (averaging 15m -> 1h when resolution === "hour").
  if (params.resolution === "hour") {
    const hourlyBuckets = new Map<number, { sum: number; count: number }>();
    for (const [utcMs, price] of liveDayAheadMap.entries()) {
      if (utcMs < EDS_DAYAHEAD_CUTOVER_UTC_MS) {
        continue;
      }
      const hourUtcMs = Math.floor(utcMs / HOUR_MS) * HOUR_MS;
      const existing = hourlyBuckets.get(hourUtcMs);
      if (existing) {
        existing.sum += price;
        existing.count += 1;
      } else {
        hourlyBuckets.set(hourUtcMs, { sum: price, count: 1 });
      }
    }
    for (const [hourUtcMs, bucket] of hourlyBuckets.entries()) {
      if (!stitched.has(hourUtcMs)) {
        stitched.set(hourUtcMs, bucket.sum / bucket.count);
      }
    }
  } else {
    for (const [utcMs, price] of liveDayAheadMap.entries()) {
      if (utcMs >= EDS_DAYAHEAD_CUTOVER_UTC_MS && !stitched.has(utcMs)) {
        stitched.set(utcMs, price);
      }
    }
  }

  // Only fail with upstream error when zero data exists for the requested range.
  if (stitched.size === 0 && firstUpstreamError !== null) {
    throw firstUpstreamError;
  }

  const points = Array.from(stitched.entries()).sort((a, b) => a[0] - b[0]);
  let elspotPoints = 0;
  let dayAheadPoints = 0;
  for (const [utcMs] of points) {
    if (utcMs < EDS_DAYAHEAD_CUTOVER_UTC_MS) {
      elspotPoints += 1;
    } else {
      dayAheadPoints += 1;
    }
  }

  return {
    area: params.area,
    fromUtcMs,
    toUtcMs: toUtcMsExclusive - 1,
    resolution: params.resolution,
    points,
    ...(firstUpstreamError !== null ? { degraded: true } : {}),
    sourceStats: {
      elspotPoints,
      dayAheadPoints,
      chunksCached,
      chunksFetched,
      fetchedAtIso: new Date(nowMs).toISOString(),
    },
  };
}
