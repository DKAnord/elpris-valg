import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { formatIsoDateLocalDk, shiftYearsIsoDate } from "../components/uiHelpers.ts";
import { runBacktest } from "../lib/engine/backtest.ts";
import { runForecast } from "../lib/engine/forecast.ts";
import { dkLocalToUtcMs } from "../lib/parsers/numbers-dates.ts";
import type {
  BacktestResult,
  ConsumptionDataset,
  FixedContractConfig,
  ForecastResult,
  GridOperatorId,
  GridTariffPreset,
  PriceArea,
  ProductsApiResponse,
  RiskProfile,
  SpotPriceSeries,
  VariableContractConfig,
  WhatIfModifiers,
  WindowYears,
} from "../types/domain.ts";
import { readApiError, RECOMPUTE_DEBOUNCE_MS, useDebouncedValue } from "./elprisDataHelpers.ts";
import { buildSpotCacheKey, fetchSpotPricesWithCache } from "./spotPriceRange.ts";

export function isoDayStartDkUtcMs(isoDate: string): number {
  const [y, m, d] = isoDate.split("-").map(Number);
  return dkLocalToUtcMs(y, m, d, 0, 0);
}

export function isoDayEndHourDkUtcMs(isoDate: string): number {
  const [y, m, d] = isoDate.split("-").map(Number);
  return dkLocalToUtcMs(y, m, d, 23, 0);
}

/**
 * Manages `/api/prices` fetching with an in-memory `spotCacheRef` keyed by
 * `(priceArea, fromDate, toDate)`, skipping cache writes when `degraded: true`.
 */
export function useSpotPriceLoader(params: {
  priceArea: PriceArea;
  fromDate: string;
  toDate: string;
}) {
  const { priceArea, fromDate, toDate } = params;
  const spotCacheRef = useRef<Map<string, SpotPriceSeries>>(new Map());
  const activeSpotKey = buildSpotCacheKey(priceArea, fromDate, toDate);
  const [loadedSpot, setLoadedSpot] = useState<{
    key: string;
    series: SpotPriceSeries;
  } | null>(null);

  const spotSeries =
    loadedSpot && loadedSpot.key === activeSpotKey
      ? loadedSpot.series
      : (spotCacheRef.current.get(activeSpotKey) ?? null);
  const [pricesLoading, setPricesLoading] = useState<boolean>(true);
  const [pricesError, setPricesError] = useState<string | null>(null);
  const [pricesReloadNonce, setPricesReloadNonce] = useState<number>(0);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setPricesLoading(true);
    setPricesError(null);

    fetchSpotPricesWithCache({
      cache: spotCacheRef.current,
      area: priceArea,
      fromDate,
      toDate,
      signal: controller.signal,
    })
      .then(({ key, series }) => {
        if (!active) return;
        setLoadedSpot({ key, series });
        setPricesLoading(false);
        setPricesError(null);
      })
      .catch((err: unknown) => {
        if (!active) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        setPricesError(
          err instanceof Error ? err.message : "Netværksfejl ved hentning af spotpriser.",
        );
        setPricesLoading(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [priceArea, fromDate, toDate, pricesReloadNonce]);

  const retryPrices = useCallback(() => {
    spotCacheRef.current.delete(buildSpotCacheKey(priceArea, fromDate, toDate));
    setPricesReloadNonce((n) => n + 1);
  }, [priceArea, fromDate, toDate]);

  return { spotSeries, pricesLoading, pricesError, retryPrices };
}

/** Manages `/api/products` loading and retry lifecycle. */
export function useProductsCatalogLoader(params: {
  onInitialCatalog: (data: ProductsApiResponse) => void;
}) {
  const { onInitialCatalog } = params;
  const [productsData, setProductsData] = useState<ProductsApiResponse | null>(null);
  const [productsLoading, setProductsLoading] = useState<boolean>(true);
  const [productsError, setProductsError] = useState<string | null>(null);
  const [productsReloadNonce, setProductsReloadNonce] = useState<number>(0);
  const onCatalogRef = useRef(onInitialCatalog);
  useEffect(() => {
    onCatalogRef.current = onInitialCatalog;
  }, [onInitialCatalog]);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setProductsLoading(true);
    setProductsError(null);

    fetch("/api/products", { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(await readApiError(res, "Kunne ikke hente elprodukter"));
        }
        return (await res.json()) as ProductsApiResponse;
      })
      .then((data) => {
        if (!active) return;
        setProductsData(data);
        setProductsLoading(false);
        setProductsError(null);
        onCatalogRef.current(data);
      })
      .catch((err: unknown) => {
        if (!active) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        setProductsError(
          err instanceof Error ? err.message : "Kunne ikke indlæse produktkataloget.",
        );
        setProductsLoading(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [productsReloadNonce]);

  const retryProducts = useCallback(() => {
    setProductsReloadNonce((n) => n + 1);
  }, []);

  return { productsData, productsLoading, productsError, retryProducts };
}

/** Debounces rapid input edits and defers heavy backtest + Monte Carlo forecast calculations. */
export function useDeferredEngineEvaluation(params: {
  priceArea: PriceArea;
  spotSeries: SpotPriceSeries | null;
  activeDataset: ConsumptionDataset | null;
  variableContract: VariableContractConfig;
  fixedContract: FixedContractConfig;
  gridOperatorId: GridOperatorId;
  customGridPreset: GridTariffPreset | null;
  windowYears: WindowYears;
  horizonMonths: 12 | 24;
  expectedSpotAnchorDkkExMoms: number;
  riskProfile: RiskProfile;
  modifiers: WhatIfModifiers;
}) {
  const debouncedVariable = useDebouncedValue(
    params.variableContract,
    RECOMPUTE_DEBOUNCE_MS,
    params.priceArea,
  );
  const debouncedFixed = useDebouncedValue(
    params.fixedContract,
    RECOMPUTE_DEBOUNCE_MS,
    params.priceArea,
  );
  const debouncedAnchor = useDebouncedValue(
    params.expectedSpotAnchorDkkExMoms,
    RECOMPUTE_DEBOUNCE_MS,
    params.priceArea,
  );

  const engineInputs = useMemo(
    () => ({
      spotSeries: params.spotSeries,
      activeDataset: params.activeDataset,
      variableContract: debouncedVariable,
      fixedContract: debouncedFixed,
      gridOperatorId: params.gridOperatorId,
      customGridPreset: params.customGridPreset,
      windowYears: params.windowYears,
      horizonMonths: params.horizonMonths,
      expectedSpotAnchorDkkExMoms: debouncedAnchor,
      riskProfile: params.riskProfile,
      modifiers: params.modifiers,
    }),
    [
      params.spotSeries,
      params.activeDataset,
      debouncedVariable,
      debouncedFixed,
      params.gridOperatorId,
      params.customGridPreset,
      params.windowYears,
      params.horizonMonths,
      debouncedAnchor,
      params.riskProfile,
      modifiersKey(params.modifiers),
    ],
  );
  const deferred = useDeferredValue(engineInputs);
  const analysisPending =
    deferred !== engineInputs ||
    debouncedVariable !== params.variableContract ||
    debouncedFixed !== params.fixedContract ||
    debouncedAnchor !== params.expectedSpotAnchorDkkExMoms;

  const backtest = useMemo<BacktestResult | null>(() => {
    if (!deferred.spotSeries || !deferred.activeDataset || deferred.activeDataset.points.length === 0) {
      return null;
    }
    const endUtcMs = Math.min(deferred.activeDataset.toUtcMs, deferred.spotSeries.toUtcMs);
    const endDkDate = formatIsoDateLocalDk(new Date(endUtcMs));
    const windowStartIso = shiftYearsIsoDate(endDkDate, -deferred.windowYears);
    const startUtcMs = Math.max(
      deferred.activeDataset.fromUtcMs,
      deferred.spotSeries.fromUtcMs,
      isoDayStartDkUtcMs(windowStartIso),
    );
    return runBacktest({
      dataset: deferred.activeDataset,
      spotSeries: deferred.spotSeries,
      variableContract: deferred.variableContract,
      fixedContract: deferred.fixedContract,
      gridOperatorId: deferred.gridOperatorId,
      customGridPreset: deferred.customGridPreset,
      fromUtcMs: startUtcMs,
      toUtcMs: endUtcMs,
    });
  }, [deferred]);

  const forecast = useMemo<ForecastResult | null>(() => {
    if (!deferred.spotSeries || !deferred.activeDataset || deferred.activeDataset.points.length === 0) {
      return null;
    }
    return runForecast({
      dataset: deferred.activeDataset,
      spotSeries: deferred.spotSeries,
      variableContract: deferred.variableContract,
      fixedContract: deferred.fixedContract,
      gridOperatorId: deferred.gridOperatorId,
      customGridPreset: deferred.customGridPreset,
      horizonMonths: deferred.horizonMonths,
      expectedSpotAnchorDkkExMoms: deferred.expectedSpotAnchorDkkExMoms,
      riskProfile: deferred.riskProfile,
      modifiers: deferred.modifiers,
    });
  }, [deferred]);

  return { backtest, forecast, analysisPending };
}

function modifiersKey(m: WhatIfModifiers): string {
  return `${m.evSmartNight}|${m.evEveningUncontrolled}|${m.heatPump}|${m.solarBattery}|${m.elafgift2028}`;
}
