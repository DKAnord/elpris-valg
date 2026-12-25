import type {
  ConsumptionPoint,
  EloverblikChargeEntry,
  EloverblikChargeResult,
  EloverblikMeteringPoint,
  EloverblikTariffPricePoint,
  EloverblikTimeSeriesResponse,
  Resolution,
} from "../src/types/domain.ts";
import { parseUtcIsoTimestamp } from "./dk-date.ts";
import { fetchEloverblikCharges } from "./eloverblik-charges.ts";
import {
  buildEloverblikDateChunks,
  buildItemErrorException,
  ELOVERBLIK_TIMEOUT_MS,
  EloverblikError,
  eloverblikFetchJson,
  inferPriceArea,
  parseJwtExpiryIso,
  readFiniteNumber,
  readItemError,
  type EloverblikClientOptions,
  type UpstreamItemError,
} from "./eloverblik-http.ts";
import { isRecordObject, readString } from "./utils.ts";

export {
  buildEloverblikDateChunks,
  ELOVERBLIK_TIMEOUT_MS,
  EloverblikError,
  fetchEloverblikCharges,
  parseJwtExpiryIso,
  type EloverblikChargeEntry,
  type EloverblikChargeResult,
  type EloverblikClientOptions,
  type EloverblikTariffPricePoint,
};

const HOUR_MS = 3_600_000;
const QUARTER_MS = 900_000;
const CONSUMPTION_PRODUCT_CODE = "8716867000030";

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
    if (!isRecordObject(item)) continue;
    const meteringPointId = readString(item, "meteringPointId");
    if (!meteringPointId) continue;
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
    if (!isRecordObject(entry)) continue;
    const itemError = readItemError(entry);
    if (itemError) {
      itemErrors.push(itemError);
      continue;
    }
    const doc = entry.MyEnergyData_MarketDocument;
    if (!isRecordObject(doc) || !Array.isArray(doc.TimeSeries)) continue;

    const candidates = doc.TimeSeries.filter(isRecordObject);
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
      if (!Array.isArray(series.Period)) continue;
      const unitMultiplier = getUnitMultiplier(series);

      for (const period of series.Period) {
        if (!isRecordObject(period)) continue;
        const stepMs = getResolutionStepMs(readString(period, "resolution"));
        if (stepMs === null) continue;
        if (stepMs === QUARTER_MS) sawQuarter = true;
        const timeInterval = period.timeInterval;
        if (!isRecordObject(timeInterval)) continue;
        const startRaw = readString(timeInterval, "start");
        if (!startRaw) continue;
        const startMs = parseUtcIsoTimestamp(startRaw);
        if (!Number.isFinite(startMs) || !Array.isArray(period.Point)) continue;

        for (const point of period.Point) {
          if (!isRecordObject(point)) continue;
          const positionRaw = readFiniteNumber(point.position);
          const qtyRaw = readFiniteNumber(point["out_Quantity.quantity"]);
          if (positionRaw === null || qtyRaw === null || positionRaw < 1) continue;
          const kwh = qtyRaw * unitMultiplier;
          if (!Number.isFinite(kwh) || kwh < 0) continue;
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
    if (parsed.sawQuarter) sawQuarter = true;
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
