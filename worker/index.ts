import type { ApiErrorResponse, PriceArea, Resolution } from "../src/types/domain.ts";
import { fetchProductsCatalog } from "./catalog.ts";
import {
  addCalendarDays,
  diffCalendarDays,
  getCurrentDkDate,
  getEdgeCache,
  parseCalendarDate,
  subtractCalendarYears,
} from "./dk-date.ts";
import { EdsUpstreamError, fetchSpotPrices } from "./eds.ts";
import {
  EloverblikError,
  exchangeRefreshToken,
  fetchEloverblikCharges,
  fetchEloverblikTimeSeries,
  fetchMeteringPoints,
} from "./eloverblik.ts";
import {
  API_SECURITY_HEADERS,
  checkSameOriginJsonPost,
  clientIpKey,
  ELOVERBLIK_RATE_RULES,
  InMemoryRateLimiter,
  PRICES_RATE_RULE,
} from "./security.ts";
import { isRecordObject } from "./utils.ts";

const MAX_BODY_BYTES = 65_536; // 64 KB
const MAX_PRICE_RANGE_DAYS = 1462; // ~4 years incl. leap day
const MAX_ELOVERBLIK_RANGE_DAYS = 1097; // ~3 years incl. leap day
const MIN_PRICE_DATE = "2020-01-01";
const MIN_ELOVERBLIK_DATE = "2000-01-01";
const MAX_ELOVERBLIK_DATE = "2100-12-31";
const METERING_POINT_ID_RE = /^\d{18}$/;
/** Eloverblik JWTs are ~1–2 KB; anything far larger is not a token. */
const MAX_TOKEN_CHARS = 6000;
/** Printable ASCII without whitespace, CR/LF, or non-Latin1 characters safe for HTTP Authorization headers. */
const TOKEN_CHARS_RE = /^[\x21-\x7e]+$/;
const STRICT_CONTENT_LENGTH_RE = /^\d+$/;
const DAY_OR_ISO_RE =
  /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2}))?$/;
const PRICES_CACHE_ORIGIN = "https://cache.elpris-valg.internal/prices/v1";
const PRICES_OPEN_MAX_AGE_SECONDS = 900;
const PRICES_CLOSED_MAX_AGE_SECONDS = 86_400;
const PRICES_PARTIAL_MAX_AGE_SECONDS = 60;

/** Per-isolate limiters (best effort; reset when the isolate recycles). */
export const eloverblikRateLimiter = new InMemoryRateLimiter();
export const pricesRateLimiter = new InMemoryRateLimiter();

function buildHeaders(options: {
  cacheControl?: string;
  isEloverblik?: boolean;
}): Headers {
  const headers = new Headers({
    "content-type": "application/json; charset=utf-8",
    ...API_SECURITY_HEADERS,
  });
  headers.set("cache-control", options.isEloverblik ? "no-store" : (options.cacheControl ?? "no-store"));
  return headers;
}

function jsonResponse(
  body: unknown,
  status = 200,
  options: { cacheControl?: string; isEloverblik?: boolean } = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: buildHeaders(options),
  });
}

function errorResponse(
  error: string,
  status: number,
  code: string,
  isEloverblik = false,
): Response {
  const body: ApiErrorResponse = { error, code, status };
  return jsonResponse(body, status, { isEloverblik, cacheControl: "no-store" });
}

function matchRouteLabel(pathname: string): string {
  switch (pathname) {
    case "/api/health":
    case "/api/prices":
    case "/api/products":
    case "/api/eloverblik/token":
    case "/api/eloverblik/metering-points":
    case "/api/eloverblik/timeseries":
    case "/api/eloverblik/charges":
      return pathname;
    default:
      return pathname.startsWith("/api/") ? "/api/*" : "/*";
  }
}

function logRequest(method: string, route: string, status: number, startedAtMs: number): void {
  console.log(
    JSON.stringify({
      method,
      path: route,
      status,
      durationMs: Math.max(0, Date.now() - startedAtMs),
    }),
  );
}

function payloadTooLargeResponse(): Response {
  return errorResponse(
    "Forespørgslen er for stor (maks.\u00a064\u00a0KB).",
    413,
    "PAYLOAD_TOO_LARGE",
    true,
  );
}

async function readJsonBody(
  request: Request,
): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; response: Response }> {
  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader !== null) {
    const trimmedLength = contentLengthHeader.trim();
    if (!STRICT_CONTENT_LENGTH_RE.test(trimmedLength)) {
      await request.body?.cancel().catch(() => {});
      return {
        ok: false,
        response: errorResponse("Ugyldig Content-Length-header.", 400, "INVALID_BODY", true),
      };
    }
    const declaredLength = Number.parseInt(trimmedLength, 10);
    if (!Number.isSafeInteger(declaredLength) || declaredLength > MAX_BODY_BYTES) {
      await request.body?.cancel().catch(() => {});
      return {
        ok: false,
        response: payloadTooLargeResponse(),
      };
    }
  }

  if (!request.body) {
    return {
      ok: false,
      response: errorResponse("Ugyldigt JSON-format i forespørgslen.", 400, "INVALID_JSON", true),
    };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (!value || value.byteLength === 0) {
        continue;
      }
      totalBytes += value.byteLength;
      if (totalBytes > MAX_BODY_BYTES) {
        await reader.cancel().catch(() => {});
        return {
          ok: false,
          response: payloadTooLargeResponse(),
        };
      }
      chunks.push(value);
    }
  } catch {
    return {
      ok: false,
      response: errorResponse("Kunne ikke læse forespørgslen.", 400, "INVALID_BODY", true),
    };
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  let rawText: string;
  try {
    rawText = new TextDecoder("utf-8", { fatal: true }).decode(combined);
  } catch {
    return {
      ok: false,
      response: errorResponse("Ugyldig tegnkodning i forespørgslen.", 400, "INVALID_BODY", true),
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return {
      ok: false,
      response: errorResponse("Ugyldigt JSON-format i forespørgslen.", 400, "INVALID_JSON", true),
    };
  }

  if (!isRecordObject(parsed)) {
    return {
      ok: false,
      response: errorResponse("JSON-body skal være et objekt.", 400, "INVALID_BODY", true),
    };
  }

  return { ok: true, data: parsed };
}

function parseNonEmptyString(data: Record<string, unknown>, key: string): string | null {
  const val = data[key];
  if (typeof val !== "string") {
    return null;
  }
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** Accepts only non-empty, header-safe printable ASCII tokens without whitespace or control chars. */
function parseToken(data: Record<string, unknown>, key: string): string | null {
  const val = data[key];
  if (typeof val !== "string") {
    return null;
  }
  if (val.length === 0 || val.length > MAX_TOKEN_CHARS || !TOKEN_CHARS_RE.test(val)) {
    return null;
  }
  return val;
}

/** Accepts strict `YYYY-MM-DD` or valid ISO-8601 timestamp with timezone offset and normalizes to a whole calendar day. */
function normalizeDayParam(raw: string | null): string | null | undefined {
  if (raw === null) return undefined;
  const trimmed = raw.trim();
  if (!DAY_OR_ISO_RE.test(trimmed)) {
    return null;
  }
  const day = trimmed.slice(0, 10);
  if (!parseCalendarDate(day)) {
    return null;
  }
  if (trimmed.length > 10 && !Number.isFinite(Date.parse(trimmed))) {
    return null;
  }
  return day;
}

async function handlePrices(request: Request, url: URL, ctx?: ExecutionContext): Promise<Response> {
  const rateRejection = pricesRateLimiter.check(`prices:${clientIpKey(request)}`, PRICES_RATE_RULE);
  if (rateRejection) {
    const resp = errorResponse(rateRejection.message, rateRejection.status, rateRejection.code);
    if (rateRejection.retryAfterSeconds !== undefined) {
      resp.headers.set("retry-after", String(rateRejection.retryAfterSeconds));
    }
    return resp;
  }

  const rawArea = url.searchParams.get("area") ?? "DK1";
  if (rawArea !== "DK1" && rawArea !== "DK2") {
    return errorResponse("Ugyldigt prisområde. Brug DK1 eller DK2.", 400, "INVALID_AREA");
  }
  const area: PriceArea = rawArea;

  const rawResolution = url.searchParams.get("resolution") ?? "hour";
  if (rawResolution !== "hour" && rawResolution !== "quarter") {
    return errorResponse("Ugyldig opløsning. Brug hour eller quarter.", 400, "INVALID_RESOLUTION");
  }
  const resolution: Resolution = rawResolution;

  const today = getCurrentDkDate();
  // Day-ahead prices for tomorrow exist after ~13:00; never ask for anything later.
  const maxToDate = addCalendarDays(today, 1);
  const rawTo = normalizeDayParam(url.searchParams.get("to"));
  const rawFrom = normalizeDayParam(url.searchParams.get("from"));
  if (rawTo === null || rawFrom === null) {
    return errorResponse("Ugyldigt datoformat. Brug YYYY-MM-DD.", 400, "INVALID_DATE");
  }
  const toDate = rawTo === undefined ? today : rawTo > maxToDate ? maxToDate : rawTo;
  let fromDate = rawFrom ?? subtractCalendarYears(toDate, 3);
  if (fromDate < MIN_PRICE_DATE && rawFrom === undefined) {
    fromDate = MIN_PRICE_DATE;
  }
  if (fromDate > toDate) {
    return errorResponse("Startdato skal ligge før eller på slutdato.", 400, "INVALID_DATE_RANGE");
  }
  if (fromDate < MIN_PRICE_DATE) {
    return errorResponse(`Startdato skal være fra ${MIN_PRICE_DATE} eller senere.`, 400, "DATE_OUT_OF_RANGE");
  }
  const rangeDays = diffCalendarDays(fromDate, toDate) + 1;
  if (rangeDays > MAX_PRICE_RANGE_DAYS) {
    return errorResponse("Datointervallet må højst være 4\u00a0år.", 400, "RANGE_TOO_LARGE");
  }

  // Closed ranges (ending before today) are immutable; open ranges refresh every 15 min.
  const isClosedRange = toDate < today;
  const maxAge = isClosedRange ? PRICES_CLOSED_MAX_AGE_SECONDS : PRICES_OPEN_MAX_AGE_SECONDS;
  const cacheControl = `public, max-age=${maxAge}, s-maxage=${maxAge}`;
  const cache = getEdgeCache();
  const cacheKey = new Request(
    `${PRICES_CACHE_ORIGIN}?area=${area}&from=${fromDate}&to=${toDate}&resolution=${resolution}`,
    { method: "GET" },
  );
  if (cache) {
    try {
      const hit = await cache.match(cacheKey);
      if (hit) {
        const body = await hit.text();
        return new Response(body, {
          status: 200,
          headers: buildHeaders({ cacheControl }),
        });
      }
    } catch {
      // Fall through to a fresh fetch on cache errors.
    }
  }

  try {
    const series = await fetchSpotPrices(
      { area, fromDate, toDate, resolution },
      { executionCtx: ctx },
    );
    const body = JSON.stringify(series);
    const expectedPoints = rangeDays * 24 * (resolution === "quarter" ? 4 : 1);
    const isDegraded = series.degraded === true;
    const isComplete = !isDegraded && series.points.length >= expectedPoints * 0.97;
    if (!isComplete) {
      return new Response(body, {
        status: 200,
        headers: buildHeaders({
          cacheControl: isDegraded ? "no-store" : `public, max-age=${PRICES_PARTIAL_MAX_AGE_SECONDS}`,
        }),
      });
    }
    if (cache) {
      const write = cache
        .put(
          cacheKey,
          new Response(body, {
            headers: { "content-type": "application/json; charset=utf-8", "cache-control": cacheControl },
          }),
        )
        .catch(() => {
          // Ignore transient edge cache write failures.
        });
      if (ctx) ctx.waitUntil(write);
    }
    return new Response(body, { status: 200, headers: buildHeaders({ cacheControl }) });
  } catch (err) {
    if (err instanceof EdsUpstreamError) {
      const resp = errorResponse(err.message, err.status, "EDS_UPSTREAM_ERROR");
      if (err.status === 429 && err.retryAfterSeconds !== undefined) {
        resp.headers.set("retry-after", String(err.retryAfterSeconds));
      }
      return resp;
    }
    return errorResponse("Kunne ikke hente spotpriser lige nu.", 502, "EDS_UPSTREAM_ERROR");
  }
}

async function handleProducts(ctx?: ExecutionContext): Promise<Response> {
  const catalog = await fetchProductsCatalog({ executionCtx: ctx });
  const cacheControl =
    catalog.source === "stromligning" ? "public, max-age=3600" : "public, max-age=300";
  return jsonResponse(catalog, 200, { cacheControl });
}

async function handleEloverblikToken(request: Request): Promise<Response> {
  const body = await readJsonBody(request);
  if (!body.ok) {
    return body.response;
  }
  const refreshToken = parseToken(body.data, "refreshToken");
  if (!refreshToken) {
    return errorResponse("Mangler gyldig adgangsnøgle.", 400, "INVALID_REFRESH_TOKEN", true);
  }

  try {
    const result = await exchangeRefreshToken(refreshToken);
    return jsonResponse(result, 200, { isEloverblik: true });
  } catch (err) {
    if (err instanceof EloverblikError) {
      return errorResponse(err.message, err.status, err.code, true);
    }
    return errorResponse("Kunne ikke hente adgangstoken fra Eloverblik.", 502, "ELOVERBLIK_ERROR", true);
  }
}

async function handleEloverblikMeteringPoints(request: Request): Promise<Response> {
  const body = await readJsonBody(request);
  if (!body.ok) {
    return body.response;
  }
  const accessToken = parseToken(body.data, "accessToken");
  if (!accessToken) {
    return errorResponse("Mangler gyldig adgangsnøgle.", 400, "INVALID_ACCESS_TOKEN", true);
  }

  try {
    const meteringPoints = await fetchMeteringPoints(accessToken);
    return jsonResponse({ meteringPoints }, 200, { isEloverblik: true });
  } catch (err) {
    if (err instanceof EloverblikError) {
      return errorResponse(err.message, err.status, err.code, true);
    }
    return errorResponse("Kunne ikke hente målepunkter fra Eloverblik.", 502, "ELOVERBLIK_ERROR", true);
  }
}

async function handleEloverblikTimeSeries(request: Request): Promise<Response> {
  const body = await readJsonBody(request);
  if (!body.ok) {
    return body.response;
  }
  const accessToken = parseToken(body.data, "accessToken");
  const meteringPointId = parseNonEmptyString(body.data, "meteringPointId");
  const fromDate = parseNonEmptyString(body.data, "fromDate");
  const toDate = parseNonEmptyString(body.data, "toDate");
  const rawResolution = body.data.resolution;

  if (!accessToken) {
    return errorResponse("Mangler gyldig adgangsnøgle.", 400, "INVALID_ACCESS_TOKEN", true);
  }
  if (!meteringPointId || !METERING_POINT_ID_RE.test(meteringPointId)) {
    return errorResponse("Målepunkts-ID skal være præcis 18\u00a0cifre.", 400, "INVALID_METERING_POINT", true);
  }
  if (!fromDate || !toDate || !parseCalendarDate(fromDate) || !parseCalendarDate(toDate)) {
    return errorResponse("Ugyldigt datoformat. Brug YYYY-MM-DD.", 400, "INVALID_DATE", true);
  }
  if (fromDate < MIN_ELOVERBLIK_DATE || toDate > MAX_ELOVERBLIK_DATE) {
    return errorResponse("Datoer skal ligge mellem 2000-01-01 og 2100-12-31.", 400, "DATE_OUT_OF_RANGE", true);
  }
  if (fromDate > toDate) {
    return errorResponse("Startdato skal ligge før eller på slutdato.", 400, "INVALID_DATE_RANGE", true);
  }
  if (diffCalendarDays(fromDate, toDate) + 1 > MAX_ELOVERBLIK_RANGE_DAYS) {
    return errorResponse(
      "Eloverblik-hentning må højst spænde over 3\u00a0år ad gangen.",
      400,
      "RANGE_TOO_LARGE",
      true,
    );
  }

  let resolution: Resolution = "hour";
  if (rawResolution !== undefined) {
    if (rawResolution !== "hour" && rawResolution !== "quarter") {
      return errorResponse("Ugyldig opløsning. Brug hour eller quarter.", 400, "INVALID_RESOLUTION", true);
    }
    resolution = rawResolution;
  }

  try {
    const series = await fetchEloverblikTimeSeries({
      accessToken,
      meteringPointId,
      fromDate,
      toDate,
      resolution,
    });
    return jsonResponse(series, 200, { isEloverblik: true });
  } catch (err) {
    if (err instanceof EloverblikError) {
      return errorResponse(err.message, err.status, err.code, true);
    }
    return errorResponse("Kunne ikke hente forbrugsdata fra Eloverblik.", 502, "ELOVERBLIK_ERROR", true);
  }
}

async function handleEloverblikCharges(request: Request): Promise<Response> {
  const body = await readJsonBody(request);
  if (!body.ok) {
    return body.response;
  }
  const accessToken = parseToken(body.data, "accessToken");
  const meteringPointId = parseNonEmptyString(body.data, "meteringPointId");

  if (!accessToken) {
    return errorResponse("Mangler gyldig adgangsnøgle.", 400, "INVALID_ACCESS_TOKEN", true);
  }
  if (!meteringPointId || !METERING_POINT_ID_RE.test(meteringPointId)) {
    return errorResponse("Målepunkts-ID skal være præcis 18\u00a0cifre.", 400, "INVALID_METERING_POINT", true);
  }

  try {
    const charges = await fetchEloverblikCharges({ accessToken, meteringPointId });
    return jsonResponse({ charges }, 200, { isEloverblik: true });
  } catch (err) {
    if (err instanceof EloverblikError) {
      return errorResponse(err.message, err.status, err.code, true);
    }
    return errorResponse("Kunne ikke hente tariffer fra Eloverblik.", 502, "ELOVERBLIK_ERROR", true);
  }
}

/** Same-origin/JSON/rate-limit guard for POST /api/eloverblik/*; returns a rejection response or null. */
function guardEloverblikRequest(request: Request, url: URL): Response | null {
  if (request.method !== "POST") {
    return null; // Route handlers answer 405 for other methods.
  }
  const rejection =
    checkSameOriginJsonPost(request, url) ??
    eloverblikRateLimiter.check(
      `${url.pathname === "/api/eloverblik/token" ? "token" : "api"}:${clientIpKey(request)}`,
      url.pathname === "/api/eloverblik/token"
        ? ELOVERBLIK_RATE_RULES.token
        : ELOVERBLIK_RATE_RULES.default,
    );
  if (!rejection) {
    return null;
  }
  const resp = errorResponse(rejection.message, rejection.status, rejection.code, true);
  if (rejection.retryAfterSeconds !== undefined) {
    resp.headers.set("retry-after", String(rejection.retryAfterSeconds));
  }
  return resp;
}

export default {
  async fetch(request: Request, _env?: unknown, ctx?: ExecutionContext): Promise<Response> {
    const startedAtMs = Date.now();
    const url = new URL(request.url);
    const { pathname } = url;
    const routeLabel = matchRouteLabel(pathname);
    const isEloverblik = pathname === "/api/eloverblik" || pathname.startsWith("/api/eloverblik/");
    let response: Response;

    const guarded = isEloverblik ? guardEloverblikRequest(request, url) : null;
    if (guarded) {
      logRequest(request.method, routeLabel, guarded.status, startedAtMs);
      return guarded;
    }

    try {
      switch (pathname) {
        case "/api/health":
          response =
            request.method === "GET"
              ? jsonResponse({
                  ok: true,
                  service: "elpris-valg",
                  timestamp: new Date().toISOString(),
                })
              : errorResponse("Metoden er ikke tilladt.", 405, "METHOD_NOT_ALLOWED");
          break;
        case "/api/prices":
          response =
            request.method === "GET"
              ? await handlePrices(request, url, ctx)
              : errorResponse("Metoden er ikke tilladt.", 405, "METHOD_NOT_ALLOWED");
          break;
        case "/api/products":
          response =
            request.method === "GET"
              ? await handleProducts(ctx)
              : errorResponse("Metoden er ikke tilladt.", 405, "METHOD_NOT_ALLOWED");
          break;
        case "/api/eloverblik/token":
          response =
            request.method === "POST"
              ? await handleEloverblikToken(request)
              : errorResponse("Metoden er ikke tilladt.", 405, "METHOD_NOT_ALLOWED", true);
          break;
        case "/api/eloverblik/metering-points":
          response =
            request.method === "POST"
              ? await handleEloverblikMeteringPoints(request)
              : errorResponse("Metoden er ikke tilladt.", 405, "METHOD_NOT_ALLOWED", true);
          break;
        case "/api/eloverblik/timeseries":
          response =
            request.method === "POST"
              ? await handleEloverblikTimeSeries(request)
              : errorResponse("Metoden er ikke tilladt.", 405, "METHOD_NOT_ALLOWED", true);
          break;
        case "/api/eloverblik/charges":
          response =
            request.method === "POST"
              ? await handleEloverblikCharges(request)
              : errorResponse("Metoden er ikke tilladt.", 405, "METHOD_NOT_ALLOWED", true);
          break;
        default:
          response = errorResponse(
            pathname.startsWith("/api/") ? "Endepunktet blev ikke fundet." : "Ikke fundet.",
            404,
            "NOT_FOUND",
            isEloverblik,
          );
          break;
      }
    } catch {
      response = errorResponse(
        "Der opstod en uventet serverfejl.",
        500,
        "INTERNAL_ERROR",
        isEloverblik,
      );
    }

    logRequest(request.method, routeLabel, response.status, startedAtMs);
    return response;
  },
} satisfies ExportedHandler;
