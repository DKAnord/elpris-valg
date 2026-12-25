import { shiftYearsIsoDate } from "../components/uiHelpers.ts";
import { matchGridOperatorPresetId } from "../lib/engine/dk-rates.ts";
import { resolveEloverblikCharges } from "../lib/engine/eloverblik-charges.ts";
import { normalizeConsumptionPoints } from "../lib/parsers/normalize.ts";
import type {
  ConsumptionDataset,
  EloverblikChargesResponse,
  EloverblikMeteringPoint,
  EloverblikTimeSeriesResponse,
  GridOperatorId,
  PriceArea,
  ResolvedEloverblikCharges,
  WindowYears,
} from "../types/domain.ts";
import { isAbortError, readApiErrorDetail } from "./elprisDataHelpers.ts";

export type EloverblikChargesSyncStatus = "ok" | "empty" | "error";

export interface EloverblikSyncFlowOutput {
  dataset: ConsumptionDataset;
  targetArea: PriceArea;
  matchedOperatorId: GridOperatorId | null;
  resolvedCharges: ResolvedEloverblikCharges | null;
  chargesStatus: EloverblikChargesSyncStatus;
}

/**
 * Pure async workflow for syncing an Eloverblik metering point:
 * fetches `POST /api/eloverblik/timeseries` and `POST /api/eloverblik/charges` concurrently,
 * parses real DSO grid tariffs & subscription when returned, and falls back gracefully to
 * operator/area presets if `charges` errors or returns empty.
 */
export async function syncEloverblikMeteringPointFlow(params: {
  accessToken: string;
  mpId: string;
  years: WindowYears;
  todayIso: string;
  meteringPoints: EloverblikMeteringPoint[];
  currentArea: PriceArea;
  fetchFn?: typeof fetch;
  signal?: AbortSignal;
}): Promise<EloverblikSyncFlowOutput> {
  const fetchImpl = params.fetchFn ?? fetch;
  const toDate = params.todayIso;
  const fromDate = shiftYearsIsoDate(toDate, -params.years);

  const mp = params.meteringPoints.find((p) => p.meteringPointId === params.mpId);
  const targetArea = mp?.priceArea ?? params.currentArea;

  const timeseriesPromise = fetchImpl("/api/eloverblik/timeseries", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      accessToken: params.accessToken,
      meteringPointId: params.mpId,
      fromDate,
      toDate,
      resolution: "hour",
    }),
    signal: params.signal,
  }).then(async (res) => {
    if (!res.ok) {
      throw await readApiErrorDetail(res, "Kunne ikke hente forbrugsdata fra Eloverblik");
    }
    return (await res.json()) as EloverblikTimeSeriesResponse;
  });

  const chargesPromise = fetchImpl("/api/eloverblik/charges", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      accessToken: params.accessToken,
      meteringPointId: params.mpId,
    }),
    signal: params.signal,
  })
    .then(
      async (
        res,
      ): Promise<{
        status: EloverblikChargesSyncStatus;
        resolved: ResolvedEloverblikCharges | null;
      }> => {
        if (!res.ok) {
          await res.body?.cancel().catch(() => {});
          return { status: "error", resolved: null };
        }
        const data = (await res.json()) as Partial<EloverblikChargesResponse>;
        const list = Array.isArray(data.charges) ? data.charges : [];
        const resolved = resolveEloverblikCharges({
          charges: list,
          meteringPointId: params.mpId,
          priceArea: targetArea,
          gridOperatorName: mp?.gridOperatorName,
          referenceDateIso: toDate,
        });
        return {
          status: resolved ? "ok" : "empty",
          resolved,
        };
      },
    )
    .catch((err: unknown) => {
      if (isAbortError(err)) throw err;
      return { status: "error" as const, resolved: null };
    });

  const [payload, chargesOutcome] = await Promise.all([timeseriesPromise, chargesPromise]);

  if (!payload.points || payload.points.length === 0) {
    throw new Error("Eloverblik returnerede ingen forbrugsdata for den valgte periode.");
  }

  const label = mp?.streetName
    ? `Eloverblik · ${mp.streetName}${mp.cityName ? `, ${mp.cityName}` : ""}`
    : `Eloverblik · Målepunkt …${params.mpId.slice(-6)}`;

  const dataset = normalizeConsumptionPoints(payload.points, {
    id: `eloverblik-${params.mpId}`,
    label,
    source: "eloverblik",
    priceArea: targetArea,
    meteringPointId: params.mpId,
    gridOperatorName: mp?.gridOperatorName,
    maxYears: 3,
    inputResolution: payload.resolution,
  });

  const matchedOperatorId =
    chargesOutcome.resolved?.matchedOperatorId ??
    matchGridOperatorPresetId({ gridOperatorName: mp?.gridOperatorName });

  return {
    dataset,
    targetArea,
    matchedOperatorId,
    resolvedCharges: chargesOutcome.resolved,
    chargesStatus: chargesOutcome.status,
  };
}
