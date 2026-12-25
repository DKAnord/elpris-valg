import type {
  EloverblikChargeEntry,
  EloverblikChargeResult,
  EloverblikTariffPricePoint,
} from "../src/types/domain.ts";
import {
  buildItemErrorException,
  eloverblikFetchJson,
  readFiniteNumber,
  readItemError,
  type EloverblikClientOptions,
  type UpstreamItemError,
} from "./eloverblik-http.ts";
import { isRecordObject, readString } from "./utils.ts";

function parseTariffPrices(rawPrices: unknown): EloverblikTariffPricePoint[] | undefined {
  if (!Array.isArray(rawPrices)) {
    return undefined;
  }
  const points: EloverblikTariffPricePoint[] = [];
  for (const entry of rawPrices) {
    if (!isRecordObject(entry)) {
      continue;
    }
    const posRaw = readFiniteNumber(entry.position);
    const priceRaw = readFiniteNumber(entry.price);
    if (posRaw === null || priceRaw === null) {
      continue;
    }
    const position = Math.round(posRaw);
    if (position < 1 || position > 25) {
      continue;
    }
    points.push({ position, price: priceRaw });
  }
  return points.length > 0 ? points : undefined;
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
    const prices = parseTariffPrices(item.prices);
    entries.push({
      priceId: readString(item, "priceId"),
      name: readString(item, "name"),
      description: readString(item, "description"),
      type: readString(item, "type"),
      periodType: readString(item, "periodType"),
      quantity: quantity ?? undefined,
      price: price ?? undefined,
      prices,
      transparentInvoicing:
        typeof item.transparentInvoicing === "boolean" ? item.transparentInvoicing : undefined,
      validFromDate: readString(item, "validFromDate"),
      validToDate: readString(item, "validToDate"),
      owner: readString(item, "owner"),
    });
  }
  return entries;
}

/** Fetches grid tariffs, fees, and subscriptions bound to a metering point. */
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
