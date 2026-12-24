import type {
  ConsumptionPoint,
  EloverblikMeteringPoint,
  EloverblikTimeSeriesResponse,
  PriceArea,
  Resolution,
} from "../src/types/domain.ts";
import { addCalendarDays, diffCalendarDays, parseUtcIsoTimestamp } from "./dk-date.ts";
import {
  isRecordObject,
  isTimeoutError,
  readJsonWithByteLimit,
  readString,
  ResponseTooLargeError,
} from "./utils.ts";

const ELOVERBLIK_BASE_URL = "https://api.eloverblik.dk/customerapi/api";
const MAX_CHUNK_DAYS = 700;
const HOUR_MS = 3_600_000;
const QUARTER_MS = 900_000;
const CONSUMPTION_PRODUCT_CODE = "8716867000030";
const DEFAULT_TOKEN_TTL_MS = 23 * HOUR_MS;
/** Per-call upstream timeout. Eloverblik is often slow; a 3-year sync makes 2 sequential calls. */
export const ELOVERBLIK_TIMEOUT_MS = 20_000;
const ELOVERBLIK_MAX_RESPONSE_BYTES = 32 * 1024 * 1024;
const MAX_UPSTREAM_ERROR_TEXT = 160;
const SAFE_ERROR_CODE_RE = /^[A-Za-z0-9._-]{1,32}$/;
const MAX_DATE_MS = 8.64e15;

export interface EloverblikClientOptions {
  fetchFn?: typeof fetch;
  nowMs?: number;
  /** Override the per-call upstream timeout (tests). */
  timeoutMs?: number;
}

export interface EloverblikChargeEntry {
  name?: string;
  description?: string;
  type?: string;
  periodType?: string;
  quantity?: number;
  price?: number;
  transparentInvoicing?: boolean;
  validFromDate?: string;
  validToDate?: string;
  owner?: string;
}

export interface EloverblikChargeResult {
  meteringPointId: string;
  subscriptions: EloverblikChargeEntry[];
  tariffs: EloverblikChargeEntry[];
  fees: EloverblikChargeEntry[];
}

export class EloverblikError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = "EloverblikError";
    this.status = status;
    this.code = code;
  }
}

function readFiniteNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string") {
    const normalized = value.trim().replace(",", ".");
    if (!normalized) {
      return null;
    }
    const parsed = Number.parseFloat(normalized);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/** Logs a non-sensitive diagnostic code only (never tokens, URLs with secrets, or raw messages). */
function logUpstreamIssue(code: string, detail?: string): void {
  console.warn(JSON.stringify({ source: "eloverblik", code, ...(detail ? { detail } : {}) }));
}

/** Sanitizes upstream-provided error text for display (strip control chars, secrets, and IDs; truncate). */
function sanitizeUpstreamText(text: string): string {
  return text
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\bBearer\s+\S+/gi, "Bearer [skjult]")
    .replace(/[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}(?:\.[A-Za-z0-9_-]+)?/g, "[skjult]")
    .replace(/[A-Za-z0-9+/=_-]{32,}/g, "[skjult]")
    .replace(/\b\d{18}\b/g, "[målepunkt]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_UPSTREAM_ERROR_TEXT);
}

interface UpstreamItemError {
  errorCode?: string;
  errorText?: string;
}

/** Reads Eloverblik per-item `success=false` / `errorCode` / `errorText` (returned inside HTTP 200). */
function readItemError(item: Record<string, unknown>): UpstreamItemError | null {
  if (item.success !== false) {
    return null;
  }
  const rawCode = item.errorCode;
  const candidate =
    typeof rawCode === "number" && Number.isFinite(rawCode)
      ? String(rawCode)
      : typeof rawCode === "string"
        ? rawCode.trim()
        : undefined;
  const errorCode = candidate && SAFE_ERROR_CODE_RE.test(candidate) ? candidate : undefined;
  const rawText = readString(item, "errorText");
  return { errorCode, errorText: rawText ? sanitizeUpstreamText(rawText) : undefined };
}

function buildItemErrorException(errors: UpstreamItemError[], what: string): EloverblikError {
  const first = errors[0] ?? {};
  const detailParts: string[] = [];
  if (first.errorText) detailParts.push(first.errorText);
  if (first.errorCode) detailParts.push(`kode ${first.errorCode}`);
  const detail = detailParts.length > 0 ? ` Eloverblik svarede: ${detailParts.join(", ")}.` : "";
  logUpstreamIssue("ELOVERBLIK_ITEM_ERROR", first.errorCode);
  return new EloverblikError(
    `Eloverblik kunne ikke levere ${what} for målepunktet.${detail} Tjek at nøglen giver adgang til målepunktet, og at der findes data i perioden.`,
    422,
    "ELOVERBLIK_ITEM_ERROR",
  );
}

function mapHttpError(status: number, context: "token" | "api"): EloverblikError {
  if (status === 401 || (status === 403 && context === "token")) {
    return new EloverblikError(
      context === "token"
        ? "Eloverblik afviste din fornyelsesnøgle. Tjek at nøglen er aktiv og ikke udløbet på eloverblik.dk."
        : "Eloverblik afviste adgangsnøglen. Forbind igen med en gyldig fornyelsesnøgle.",
      401,
      "ELOVERBLIK_UNAUTHORIZED",
    );
  }
  if (status === 403) {
    return new EloverblikError(
      "Eloverblik gav ikke adgang til målepunktet. Kontrollér, at din adgangsnøgle har rettigheder til det valgte målepunkt.",
      403,
      "ELOVERBLIK_FORBIDDEN",
    );
  }
  if (status === 429) {
    return new EloverblikError(
      "For mange forespørgsler til Eloverblik. Bemærk, at fornyelse af adgangsnøgle højst må ske 2 gange pr. minut — vent lidt, og prøv igen.",
      429,
      "ELOVERBLIK_RATE_LIMITED",
    );
  }
  if (status === 404) {
    return new EloverblikError(
      "Målepunktet eller dataene blev ikke fundet hos Eloverblik.",
      404,
      "ELOVERBLIK_NOT_FOUND",
    );
  }
  if (status >= 400 && status < 500) {
    return new EloverblikError(
      `Eloverblik afviste forespørgslen (HTTP ${status}). Kontrollér målepunkt og datointerval.`,
      400,
      "ELOVERBLIK_BAD_REQUEST",
    );
  }
  return new EloverblikError(
    `Eloverblik har et midlertidigt driftsproblem (HTTP ${status}). Prøv igen om lidt.`,
    502,
    "ELOVERBLIK_UPSTREAM_ERROR",
  );
}

function decodeBase64Url(segment: string): string | null {
  try {
    const padded = segment
      .replace(/-/g, "+")
      .replace(/_/g, "/")
      .padEnd(Math.ceil(segment.length / 4) * 4, "=");
    return atob(padded);
  } catch {
    return null;
  }
}

/** Parses JWT `exp` claim safely without trusting or logging the token. */
export function parseJwtExpiryIso(accessToken: string, nowMs = Date.now()): string {
  const parts = accessToken.split(".");
  if (parts.length === 3) {
    const decoded = decodeBase64Url(parts[1]);
    if (decoded) {
      try {
        const claims: unknown = JSON.parse(decoded);
        if (isRecordObject(claims) && typeof claims.exp === "number" && Number.isFinite(claims.exp)) {
          const expMs = claims.exp * 1000;
          if (Number.isFinite(expMs) && Math.abs(expMs) <= MAX_DATE_MS) {
            return new Date(expMs).toISOString();
          }
        }
      } catch {
        // Fall through to default TTL.
      }
    }
  }
  return new Date(nowMs + DEFAULT_TOKEN_TTL_MS).toISOString();
}

function inferPriceArea(postcode: string | undefined): PriceArea {
  if (!postcode) {
    return "DK1";
  }
  const numeric = Number.parseInt(postcode.replace(/\D/g, ""), 10);
  if (!Number.isFinite(numeric)) {
    return "DK1";
  }
  return numeric >= 5000 ? "DK1" : "DK2";
}

/**
 * Splits an inclusive `[fromDate, toDate]` range into Eloverblik half-open `[dateFrom, dateTo)`
 * slices of at most `700` days (API hard limit is 730 days, and `dateFrom === dateTo` errors).
 */
export function buildEloverblikDateChunks(
  fromDate: string,
  toDate: string,
): Array<{ dateFrom: string; dateTo: string }> {
  const endExclusive = addCalendarDays(toDate, 1);
  const chunks: Array<{ dateFrom: string; dateTo: string }> = [];
  let cursor = fromDate;

  while (cursor < endExclusive) {
    const remainingDays = diffCalendarDays(cursor, endExclusive);
    const stepDays = Math.min(remainingDays, MAX_CHUNK_DAYS);
    const nextDate = addCalendarDays(cursor, stepDays);
    chunks.push({ dateFrom: cursor, dateTo: nextDate });
    cursor = nextDate;
  }

  return chunks;
}

async function eloverblikFetchJson(
  path: string,
  init: RequestInit,
  token: string,
  context: "token" | "api",
  fetchFn: typeof fetch,
  timeoutMs: number = ELOVERBLIK_TIMEOUT_MS,
): Promise<unknown> {
  let response: Response;
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    response = await fetchFn(`${ELOVERBLIK_BASE_URL}${path}`, {
      ...init,
      signal,
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${token}`,
        ...(init.headers ?? {}),
      },
    });
  } catch (err) {
    if (isTimeoutError(err) || signal.aborted) {
      logUpstreamIssue("ELOVERBLIK_TIMEOUT");
      throw new EloverblikError(
        "Eloverblik svarede ikke i tide. Tjenesten er ofte langsom – prøv igen om lidt.",
        504,
        "ELOVERBLIK_TIMEOUT",
      );
    }
    // Never echo the raw network error to users (may contain hostnames/internal details).
    logUpstreamIssue("ELOVERBLIK_NETWORK_ERROR", err instanceof Error ? err.name : undefined);
    throw new EloverblikError(
      "Kunne ikke oprette forbindelse til Eloverblik lige nu. Prøv igen om lidt.",
      502,
      "ELOVERBLIK_NETWORK_ERROR",
    );
  }

  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    logUpstreamIssue("ELOVERBLIK_HTTP_ERROR", String(response.status));
    throw mapHttpError(response.status, context);
  }

  try {
    return await readJsonWithByteLimit(response, ELOVERBLIK_MAX_RESPONSE_BYTES);
  } catch (err) {
    if (err instanceof ResponseTooLargeError) {
      logUpstreamIssue("ELOVERBLIK_RESPONSE_TOO_LARGE");
      throw new EloverblikError(
        "Svaret fra Eloverblik var uventet stort.",
        502,
        "ELOVERBLIK_RESPONSE_TOO_LARGE",
      );
    }
    if (isTimeoutError(err) || signal.aborted) {
      logUpstreamIssue("ELOVERBLIK_TIMEOUT");
      throw new EloverblikError(
        "Eloverblik svarede ikke i tide. Tjenesten er ofte langsom – prøv igen om lidt.",
        504,
        "ELOVERBLIK_TIMEOUT",
      );
    }
    throw new EloverblikError(
      "Eloverblik returnerede et ugyldigt JSON-svar.",
      502,
      "ELOVERBLIK_INVALID_JSON",
    );
  }
}

/** Exchanges a user-supplied refresh token for a short-lived Eloverblik access token. */
export async function exchangeRefreshToken(
  refreshToken: string,
  options: EloverblikClientOptions = {},
): Promise<{ accessToken: string; expiresAtIso: string }> {
  const fetchFn = options.fetchFn ?? fetch;
  const nowMs = options.nowMs ?? Date.now();
  const payload = await eloverblikFetchJson(
    "/token",
    { method: "GET" },
    refreshToken,
    "token",
    fetchFn,
    options.timeoutMs,
  );

  if (!isRecordObject(payload) || typeof payload.result !== "string" || !payload.result.trim()) {
    throw new EloverblikError(
      "Eloverblik returnerede ikke et gyldigt adgangstoken.",
      502,
      "ELOVERBLIK_INVALID_TOKEN_RESPONSE",
    );
  }

  const accessToken = payload.result.trim();
  return {
    accessToken,
    expiresAtIso: parseJwtExpiryIso(accessToken, nowMs),
  };
}

/** Lists active metering points via `/meteringpoints/meteringpoints?includeAll=false`. */
export async function fetchMeteringPoints(
  accessToken: string,
  options: EloverblikClientOptions = {},
): Promise<EloverblikMeteringPoint[]> {
  const fetchFn = options.fetchFn ?? fetch;
  const payload = await eloverblikFetchJson(
    "/meteringpoints/meteringpoints?includeAll=false",
    { method: "GET" },
    accessToken,
    "api",
    fetchFn,
    options.timeoutMs,
  );

  if (!isRecordObject(payload) || !Array.isArray(payload.result)) {
    throw new EloverblikError(
      "Uventet svarformat ved hentning af målepunkter fra Eloverblik.",
      502,
      "ELOVERBLIK_INVALID_RESPONSE",
    );
  }

  const meteringPoints: EloverblikMeteringPoint[] = [];

  for (const item of payload.result) {
    if (!isRecordObject(item)) {
      continue;
    }
    const meteringPointId = readString(item, "meteringPointId");
    if (!meteringPointId) {
      continue;
    }
    const postcode = readString(item, "postcode");
    const streetBase = readString(item, "streetName");
    const buildingNumber = readString(item, "buildingNumber");
    const streetName = streetBase
      ? buildingNumber
        ? `${streetBase} ${buildingNumber}`
        : streetBase
      : undefined;
    const cityName = readString(item, "cityName");
    const gridOperatorName =
      readString(item, "gridOperatorName") ?? readString(item, "gridAccessProvider");
    const typeOfMP = readString(item, "typeOfMP");
    const hasChildren = Array.isArray(item.childMeteringPoints) && item.childMeteringPoints.length > 0;

    meteringPoints.push({
      meteringPointId,
      priceArea: inferPriceArea(postcode),
      postcode,
      streetName,
      cityName,
      gridOperatorName,
      typeOfMP,
      hasChildren,
    });
  }

  return meteringPoints;
}

function getResolutionStepMs(resolutionCode: string | undefined): number | null {
  switch (resolutionCode) {
    case "PT1H":
    case "PT60M":
      return HOUR_MS;
    case "PT15M":
      return QUARTER_MS;
    default:
      return null;
  }
}

function getUnitMultiplier(series: Record<string, unknown>): number {
  const unitObj = series["quantity_Measure_Unit.name"];
  const raw = typeof unitObj === "string" ? unitObj.trim().toUpperCase() : "KWH";
  if (raw === "MWH") return 1000;
  if (raw === "WH") return 0.001;
  return 1;
}

function parseTimeSeriesDocument(
  payload: unknown,
  pointsMap: Map<number, number>,
): { sawQuarter: boolean; itemErrors: UpstreamItemError[] } {
  let sawQuarter = false;
  const itemErrors: UpstreamItemError[] = [];
  if (!isRecordObject(payload) || !Array.isArray(payload.result)) {
    return { sawQuarter, itemErrors };
  }

  for (const entry of payload.result) {
    if (!isRecordObject(entry)) {
      continue;
    }
    const itemError = readItemError(entry);
    if (itemError) {
      itemErrors.push(itemError);
      continue;
    }
    const doc = entry.MyEnergyData_MarketDocument;
    if (!isRecordObject(doc) || !Array.isArray(doc.TimeSeries)) {
      continue;
    }

    const candidates = doc.TimeSeries.filter(isRecordObject);
    // Prefer explicit consumption (A04) or active electricity product (8716867000030), excluding export (A01).
    const consumptionSeries = candidates.filter((s) => s.businessType === "A04");
    const productSeries = candidates.filter(
      (s) => s.businessType !== "A01" && s.product === CONSUMPTION_PRODUCT_CODE,
    );
    const nonExportSeries = candidates.filter((s) => s.businessType !== "A01");
    const selectedSeries =
      consumptionSeries.length > 0
        ? consumptionSeries
        : productSeries.length > 0
          ? productSeries
          : nonExportSeries;

    for (const series of selectedSeries) {
      if (!Array.isArray(series.Period)) {
        continue;
      }
      const unitMultiplier = getUnitMultiplier(series);

      for (const period of series.Period) {
        if (!isRecordObject(period)) {
          continue;
        }
        const stepMs = getResolutionStepMs(readString(period, "resolution"));
        if (stepMs === null) {
          continue;
        }
        if (stepMs === QUARTER_MS) {
          sawQuarter = true;
        }
        const timeInterval = period.timeInterval;
        if (!isRecordObject(timeInterval)) {
          continue;
        }
        const startRaw = readString(timeInterval, "start");
        if (!startRaw) {
          continue;
        }
        const startMs = parseUtcIsoTimestamp(startRaw);
        if (!Number.isFinite(startMs) || !Array.isArray(period.Point)) {
          continue;
        }

        for (const point of period.Point) {
          if (!isRecordObject(point)) {
            continue;
          }
          const positionRaw = readFiniteNumber(point.position);
          const qtyRaw = readFiniteNumber(point["out_Quantity.quantity"]);
          if (positionRaw === null || qtyRaw === null || positionRaw < 1) {
            continue;
          }
          const kwh = qtyRaw * unitMultiplier;
          if (!Number.isFinite(kwh) || kwh < 0) {
            continue;
          }
          const positionIndex = Math.round(positionRaw) - 1;
          const utcMs = startMs + positionIndex * stepMs;
          pointsMap.set(utcMs, kwh);
        }
      }
    }
  }

  return { sawQuarter, itemErrors };
}

/**
 * Fetches metering point consumption time series for up to 3 years by chunking requests
 * into `<= 700`-day half-open slices.
 */
export async function fetchEloverblikTimeSeries(
  params: {
    accessToken: string;
    meteringPointId: string;
    fromDate: string;
    toDate: string;
    resolution: Resolution;
  },
  options: EloverblikClientOptions = {},
): Promise<EloverblikTimeSeriesResponse> {
  const fetchFn = options.fetchFn ?? fetch;
  const aggregation = params.resolution === "quarter" ? "Quarter" : "Hour";
  const chunks = buildEloverblikDateChunks(params.fromDate, params.toDate);
  const body = JSON.stringify({
    meteringPoints: {
      meteringPoint: [params.meteringPointId],
    },
  });

  const pointsMap = new Map<number, number>();
  let sawQuarter = false;
  const itemErrors: UpstreamItemError[] = [];

  for (const chunk of chunks) {
    const path = `/meterdata/gettimeseries/${chunk.dateFrom}/${chunk.dateTo}/${aggregation}`;
    const payload = await eloverblikFetchJson(
      path,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      },
      params.accessToken,
      "api",
      fetchFn,
      options.timeoutMs,
    );
    const parsed = parseTimeSeriesDocument(payload, pointsMap);
    if (parsed.sawQuarter) {
      sawQuarter = true;
    }
    itemErrors.push(...parsed.itemErrors);
  }

  if (pointsMap.size === 0 && itemErrors.length > 0) {
    throw buildItemErrorException(itemErrors, "forbrugsdata");
  }

  const points: ConsumptionPoint[] = Array.from(pointsMap.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([utcMs, kwh]) => ({ utcMs, kwh }));

  return {
    meteringPointId: params.meteringPointId,
    resolution: params.resolution === "quarter" && sawQuarter ? "quarter" : "hour",
    points,
    chunksFetched: chunks.length,
    fromDate: params.fromDate,
    toDate: params.toDate,
  };
}

function parseChargeEntries(rawList: unknown): EloverblikChargeEntry[] {
  if (!Array.isArray(rawList)) {
    return [];
  }
  const entries: EloverblikChargeEntry[] = [];
  for (const item of rawList) {
    if (!isRecordObject(item)) {
      continue;
    }
    const price = readFiniteNumber(item.price);
    const quantity = readFiniteNumber(item.quantity);
    entries.push({
      name: readString(item, "name"),
      description: readString(item, "description"),
      type: readString(item, "type"),
      periodType: readString(item, "periodType"),
      quantity: quantity ?? undefined,
      price: price ?? undefined,
      transparentInvoicing:
        typeof item.transparentInvoicing === "boolean" ? item.transparentInvoicing : undefined,
      validFromDate: readString(item, "validFromDate"),
      validToDate: readString(item, "validToDate"),
      owner: readString(item, "owner"),
    });
  }
  return entries;
}

/** Fetches optional grid tariffs, fees, and subscriptions bound to a metering point. */
export async function fetchEloverblikCharges(
  params: {
    accessToken: string;
    meteringPointId: string;
  },
  options: EloverblikClientOptions = {},
): Promise<EloverblikChargeResult[]> {
  const fetchFn = options.fetchFn ?? fetch;
  const payload = await eloverblikFetchJson(
    "/meteringpoints/meteringpoint/getcharges",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        meteringPoints: {
          meteringPoint: [params.meteringPointId],
        },
      }),
    },
    params.accessToken,
    "api",
    fetchFn,
    options.timeoutMs,
  );

  if (!isRecordObject(payload) || !Array.isArray(payload.result)) {
    return [];
  }

  const results: EloverblikChargeResult[] = [];
  const itemErrors: UpstreamItemError[] = [];
  for (const item of payload.result) {
    if (!isRecordObject(item)) {
      continue;
    }
    const itemError = readItemError(item);
    if (itemError) {
      itemErrors.push(itemError);
      continue;
    }
    const nested = isRecordObject(item.result) ? item.result : item;
    const meteringPointId =
      readString(nested, "meteringPointId") ??
      readString(item, "meteringPointId") ??
      params.meteringPointId;
    results.push({
      meteringPointId,
      subscriptions: parseChargeEntries(nested.subscriptions),
      tariffs: parseChargeEntries(nested.tariffs),
      fees: parseChargeEntries(nested.fees),
    });
  }

  if (results.length === 0 && itemErrors.length > 0) {
    throw buildItemErrorException(itemErrors, "tariffer");
  }

  return results;
}
