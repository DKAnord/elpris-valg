import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import type {
  BacktestResult,
  BillViewMode,
  ConsumptionDataset,
  DemoProfileId,
  ElectricityProduct,
  EloverblikMeteringPoint,
  EloverblikTimeSeriesResponse,
  EloverblikTokenResponse,
  FixedContractConfig,
  ForecastResult,
  GridOperatorId,
  PriceArea,
  ProductsApiResponse,
  RiskProfile,
  SpotPriceSeries,
  VariableContractConfig,
  VatMode,
  WhatIfModifiers,
  WindowYears,
} from "../types/domain";
import { runBacktest } from "../lib/engine/backtest";
import { computeRegimeAwareAnchor } from "../lib/engine/anchor";
import { DEMO_PROFILE_META, generateDemoDataset } from "../lib/engine/demo-profiles";
import { getGridTariffPreset } from "../lib/engine/dk-rates";
import { runForecast } from "../lib/engine/forecast";
import { normalizeConsumptionPoints } from "../lib/parsers/normalize";
import { dkLocalToUtcMs } from "../lib/parsers/numbers-dates";
import {
  formatIsoDateLocalDk,
  latestPeriodAmount,
  shiftYearsIsoDate,
} from "../components/uiHelpers";
import {
  RECOMPUTE_DEBOUNCE_MS,
  buildDefaultFixedContract,
  buildDefaultVariableContract,
  computeTrailingSpotAvg,
  estimateAnnualKwh,
  isAbortError,
  isSessionExpired,
  isUnauthorizedError,
  pickCheapestRealFixed,
  pickDefaultFixedContract,
  readApiError,
  readApiErrorDetail,
  readStoredSession,
  useDebouncedValue,
  writeStoredSession,
  type EloverblikSession,
} from "./elprisDataHelpers";

export {
  buildFixedContractFromProduct,
  computeAnnualFixedCostExMoms,
  effectiveProductSubscriptionExMoms,
  isIntroProduct,
  isProductEligibleForKwh,
} from "./elprisDataHelpers";

export interface UseElprisDataResult {
  // Global controls
  priceArea: PriceArea;
  setPriceArea: (area: PriceArea) => void;
  windowYears: WindowYears;
  setWindowYears: (years: WindowYears) => void;
  billView: BillViewMode;
  setBillView: (view: BillViewMode) => void;
  vatMode: VatMode;
  setVatMode: (mode: VatMode) => void;
  gridOperatorId: GridOperatorId;
  setGridOperatorId: (id: GridOperatorId) => void;
  gridOperatorAreaMismatch: boolean;

  // Spot price data
  spotSeries: SpotPriceSeries | null;
  pricesLoading: boolean;
  pricesError: string | null;
  retryPrices: () => void;
  dateRange: { fromDate: string; toDate: string };

  // Products catalog
  productsData: ProductsApiResponse | null;
  productsLoading: boolean;
  productsError: string | null;
  retryProducts: () => void;

  // Active consumption dataset
  demoProfileId: DemoProfileId;
  selectDemoProfile: (id: DemoProfileId) => void;
  customDataset: ConsumptionDataset | null;
  setUploadedDataset: (dataset: ConsumptionDataset) => void;
  clearCustomDataset: () => void;
  activeDataset: ConsumptionDataset | null;
  activeAnnualKwh: number;

  // Contracts
  variableContract: VariableContractConfig;
  setVariableContract: (cfg: VariableContractConfig) => void;
  fixedContract: FixedContractConfig;
  setFixedContract: (cfg: FixedContractConfig) => void;
  userEditedFixed: boolean;
  markFixedEdited: () => void;

  // Backtest
  backtest: BacktestResult | null;
  /** True while debounced/deferred inputs have not yet propagated into backtest/forecast. */
  analysisPending: boolean;

  // Forecast controls & output
  horizonMonths: 12 | 24;
  setHorizonMonths: (h: 12 | 24) => void;
  riskProfile: RiskProfile;
  setRiskProfile: (rp: RiskProfile) => void;
  expectedSpotAnchorDkkExMoms: number;
  setExpectedSpotAnchorDkkExMoms: (val: number) => void;
  recommendedAnchorExMoms: number;
  anchorExplanationDa: string;
  trailing12mSpotAvgExMoms: number;
  trailing36mSpotAvgExMoms: number;
  cheapestFixedTermProduct: ElectricityProduct | null;
  modifiers: WhatIfModifiers;
  toggleModifier: (key: keyof WhatIfModifiers) => void;
  forecast: ForecastResult | null;

  // Eloverblik session & sync
  eloverblikSession: EloverblikSession | null;
  eloverblikMeteringPoints: EloverblikMeteringPoint[];
  eloverblikLoading: boolean;
  eloverblikSyncing: boolean;
  eloverblikError: string | null;
  connectEloverblik: (refreshToken: string) => Promise<void>;
  refreshEloverblikMeteringPoints: () => Promise<void>;
  syncMeteringPoint: (mpId: string, years: WindowYears) => Promise<boolean>;
  clearEloverblikSession: () => void;
}

function isoDayStartDkUtcMs(isoDate: string): number {
  const [y, m, d] = isoDate.split("-").map(Number);
  return dkLocalToUtcMs(y, m, d, 0, 0);
}

function isoDayEndHourDkUtcMs(isoDate: string): number {
  const [y, m, d] = isoDate.split("-").map(Number);
  return dkLocalToUtcMs(y, m, d, 23, 0);
}

export function useElprisData(): UseElprisDataResult {
  const [todayIso, setTodayIso] = useState<string>(() =>
    formatIsoDateLocalDk(new Date()),
  );
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState !== "visible") return;
      const nowIso = formatIsoDateLocalDk(new Date());
      setTodayIso((prev) => (prev === nowIso ? prev : nowIso));
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  const dateRange = useMemo(() => {
    const fromDate = shiftYearsIsoDate(todayIso, -3);
    return { fromDate, toDate: todayIso };
  }, [todayIso]);

  const [priceArea, setPriceAreaState] = useState<PriceArea>("DK1");
  const [windowYears, setWindowYears] = useState<WindowYears>(3);
  const [billView, setBillView] = useState<BillViewMode>("energy");
  const [vatMode, setVatMode] = useState<VatMode>("incl");
  const [gridOperatorId, setGridOperatorId] = useState<GridOperatorId>("avg_dk1");

  const priceAreaRef = useRef<PriceArea>(priceArea);
  useEffect(() => {
    priceAreaRef.current = priceArea;
  }, [priceArea]);

  const spotCacheRef = useRef<Map<PriceArea, SpotPriceSeries>>(new Map());
  // Spot series is stored together with the area it belongs to, so a stale DK1 series is never
  // exposed (or computed against) while DK2 is loading or after a failed DK2 fetch.
  const [loadedSpot, setLoadedSpot] = useState<{
    area: PriceArea;
    series: SpotPriceSeries;
  } | null>(null);
  const spotSeries =
    loadedSpot && loadedSpot.area === priceArea ? loadedSpot.series : null;
  const [pricesLoading, setPricesLoading] = useState<boolean>(true);
  const [pricesError, setPricesError] = useState<string | null>(null);
  const [pricesReloadNonce, setPricesReloadNonce] = useState<number>(0);

  const [productsData, setProductsData] = useState<ProductsApiResponse | null>(null);
  const [productsLoading, setProductsLoading] = useState<boolean>(true);
  const [productsError, setProductsError] = useState<string | null>(null);
  const [productsReloadNonce, setProductsReloadNonce] = useState<number>(0);

  const [demoProfileId, setDemoProfileId] = useState<DemoProfileId>("parcelhus");
  const [customDataset, setCustomDataset] = useState<ConsumptionDataset | null>(null);

  const [variableContract, setVariableContract] = useState<VariableContractConfig>(
    buildDefaultVariableContract,
  );
  const [fixedContract, setFixedContractState] = useState<FixedContractConfig>(
    buildDefaultFixedContract,
  );
  const userEditedFixedRef = useRef<boolean>(false);
  const [userEditedFixed, setUserEditedFixed] = useState<boolean>(false);

  const [horizonMonths, setHorizonMonths] = useState<12 | 24>(12);
  const [riskProfile, setRiskProfile] = useState<RiskProfile>("balanced");
  const [expectedSpotAnchorDkkExMoms, setExpectedSpotAnchorState] = useState<number>(0.62);
  // Tracks manual slider/preset overrides independently of priceArea switches.
  const anchorUserEditedRef = useRef<boolean>(false);
  const [modifiers, setModifiers] = useState<WhatIfModifiers>({
    evSmartNight: false,
    evEveningUncontrolled: false,
    heatPump: false,
    solarBattery: false,
    elafgift2028: false,
  });

  // Eloverblik state (token kept strictly in sessionStorage)
  const [eloverblikSession, setEloverblikSession] = useState<EloverblikSession | null>(
    readStoredSession,
  );
  const [eloverblikMeteringPoints, setEloverblikMeteringPoints] = useState<
    EloverblikMeteringPoint[]
  >([]);
  const [eloverblikLoading, setEloverblikLoading] = useState<boolean>(false);
  const [eloverblikSyncing, setEloverblikSyncing] = useState<boolean>(false);
  const [eloverblikError, setEloverblikError] = useState<string | null>(null);

  // Request-id + AbortController guards for both Eloverblik auth/session and sync flows so
  // stale responses or 401s can never undo a newer connect/clear/demo/upload choice.
  const authRequestIdRef = useRef<number>(0);
  const authAbortRef = useRef<AbortController | null>(null);
  const invalidateAuthRef = useRef<() => void>(() => {
    authRequestIdRef.current += 1;
    if (authAbortRef.current) {
      authAbortRef.current.abort();
      authAbortRef.current = null;
    }
    setEloverblikLoading(false);
  });

  const syncRequestIdRef = useRef<number>(0);
  const syncAbortRef = useRef<AbortController | null>(null);
  const invalidateSyncRef = useRef<() => void>(() => {
    syncRequestIdRef.current += 1;
    if (syncAbortRef.current) {
      syncAbortRef.current.abort();
      syncAbortRef.current = null;
      setEloverblikSyncing(false);
    }
  });

  useEffect(() => {
    const authRef = authAbortRef;
    const authIdRef = authRequestIdRef;
    const syncRef = syncAbortRef;
    const syncIdRef = syncRequestIdRef;
    return () => {
      authIdRef.current += 1;
      authRef.current?.abort();
      authRef.current = null;
      syncIdRef.current += 1;
      syncRef.current?.abort();
      syncRef.current = null;
    };
  }, []);

  const markFixedEdited = useCallback(() => {
    userEditedFixedRef.current = true;
    setUserEditedFixed(true);
  }, []);

  const setFixedContract = useCallback((cfg: FixedContractConfig) => {
    setFixedContractState(cfg);
  }, []);

  const setExpectedSpotAnchorDkkExMoms = useCallback((val: number) => {
    anchorUserEditedRef.current = true;
    setExpectedSpotAnchorState(Math.max(0.2, Math.min(2.0, val)));
  }, []);

  // Load 3-year SpotPriceSeries with in-memory Map caching per area
  useEffect(() => {
    // retryPrices deletes the current area's cache entry, so cache hits stay valid after a retry.
    const cached = spotCacheRef.current.get(priceArea);
    if (cached) {
      setLoadedSpot({ area: priceArea, series: cached });
      setPricesLoading(false);
      setPricesError(null);
      return;
    }

    const controller = new AbortController();
    let active = true;
    setPricesLoading(true);
    setPricesError(null);

    const url = `/api/prices?area=${encodeURIComponent(priceArea)}&from=${encodeURIComponent(dateRange.fromDate)}&to=${encodeURIComponent(dateRange.toDate)}&resolution=hour`;

    fetch(url, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(
            await readApiError(res, "Kunne ikke hente historiske spotpriser"),
          );
        }
        return (await res.json()) as SpotPriceSeries;
      })
      .then((data) => {
        if (!active) return;
        spotCacheRef.current.set(priceArea, data);
        setLoadedSpot({ area: priceArea, series: data });
        setPricesLoading(false);
        setPricesError(null);
      })
      .catch((err: unknown) => {
        if (!active) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        setPricesError(
          err instanceof Error
            ? err.message
            : "Netværksfejl ved hentning af spotpriser.",
        );
        setPricesLoading(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [priceArea, dateRange.fromDate, dateRange.toDate, pricesReloadNonce]);

  // Load products catalog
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

        // Apply default fixed product if user hasn't edited the fixed contract. Read the *current*
        // area from a ref: the user may have switched area while the catalog was loading.
        if (!userEditedFixedRef.current) {
          const def = pickDefaultFixedContract(
            data,
            priceAreaRef.current,
            activeAnnualKwhRef.current,
          );
          if (def) setFixedContractState(def);
        }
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

  // Compute regime-aware default anchor from the loaded spot series for the active area.
  const trailing12mSpotAvgExMoms = useMemo(
    () => computeTrailingSpotAvg(spotSeries, 365),
    [spotSeries],
  );
  const trailing36mSpotAvgExMoms = useMemo(
    () => computeTrailingSpotAvg(spotSeries),
    [spotSeries],
  );
  const anchorBreakdown = useMemo(
    () => computeRegimeAwareAnchor(spotSeries),
    [spotSeries],
  );
  const recommendedAnchorExMoms = useMemo(
    () =>
      Math.round(
        Math.max(0.2, Math.min(2.0, anchorBreakdown.anchorDkkExMoms)) * 100,
      ) / 100,
    [anchorBreakdown.anchorDkkExMoms],
  );

  useEffect(() => {
    if (spotSeries && !anchorUserEditedRef.current) {
      setExpectedSpotAnchorState(recommendedAnchorExMoms);
    }
  }, [spotSeries, recommendedAnchorExMoms]);

  // Build deterministic demo dataset aligned to whole Copenhagen calendar days
  const demoDataset = useMemo<ConsumptionDataset>(() => {
    const fromUtcMs = spotSeries?.fromUtcMs ?? isoDayStartDkUtcMs(dateRange.fromDate);
    const toUtcMs = spotSeries?.toUtcMs ?? isoDayEndHourDkUtcMs(dateRange.toDate);
    const ds = generateDemoDataset(demoProfileId, priceArea, fromUtcMs, toUtcMs);
    const meta = DEMO_PROFILE_META.find((m) => m.id === demoProfileId);
    return meta ? { ...ds, label: meta.name } : ds;
  }, [demoProfileId, priceArea, spotSeries?.fromUtcMs, spotSeries?.toUtcMs, dateRange.fromDate, dateRange.toDate]);

  const activeDataset = customDataset ?? demoDataset;
  const activeAnnualKwh = useMemo(
    () => estimateAnnualKwh(activeDataset),
    [activeDataset],
  );
  const activeAnnualKwhRef = useRef<number>(activeAnnualKwh);
  useEffect(() => {
    activeAnnualKwhRef.current = activeAnnualKwh;
  }, [activeAnnualKwh]);

  const cheapestFixedTermProduct = useMemo<ElectricityProduct | null>(
    () => pickCheapestRealFixed(productsData?.products ?? [], priceArea, activeAnnualKwh),
    [productsData, priceArea, activeAnnualKwh],
  );

  // Price area switch with automatic default grid operator switch + benchmark/default update
  const setPriceArea = useCallback(
    (nextArea: PriceArea) => {
      priceAreaRef.current = nextArea;
      setPriceAreaState(nextArea);
      setGridOperatorId((prev) => {
        if (prev === "avg_dk1" && nextArea === "DK2") return "avg_dk2";
        if (prev === "avg_dk2" && nextArea === "DK1") return "avg_dk1";
        return prev;
      });
      // Keep custom uploaded dataset tagged with user's selected zone
      setCustomDataset((prev) =>
        prev ? { ...prev, priceArea: nextArea } : prev,
      );
      // If using the auto-selected default, re-pick the default for the new area
      if (productsData && !userEditedFixedRef.current) {
        const def = pickDefaultFixedContract(
          productsData,
          nextArea,
          activeAnnualKwhRef.current,
        );
        if (def) setFixedContractState(def);
      } else {
        setFixedContractState((prev) => {
          if (prev.mode === "product" && prev.product) {
            return {
              ...prev,
              fixedPriceDkkExMoms: latestPeriodAmount(
                prev.product.fixedPricePeriods,
                nextArea,
                prev.fixedPriceDkkExMoms,
              ),
            };
          }
          return prev;
        });
      }
      setVariableContract((prev) => {
        if (prev.mode === "product" && prev.product) {
          return {
            ...prev,
            surchargeDkkExMoms: latestPeriodAmount(
              prev.product.surchargePeriods,
              nextArea,
              prev.surchargeDkkExMoms,
            ),
          };
        }
        return prev;
      });
    },
    [productsData],
  );

  const gridOperatorAreaMismatch = useMemo(() => {
    const preset = getGridTariffPreset(gridOperatorId);
    return preset.area !== "BOTH" && preset.area !== priceArea;
  }, [gridOperatorId, priceArea]);

  const selectDemoProfile = useCallback((id: DemoProfileId) => {
    invalidateSyncRef.current();
    setDemoProfileId(id);
    setCustomDataset(null);
  }, []);

  const setUploadedDataset = useCallback((dataset: ConsumptionDataset) => {
    invalidateSyncRef.current();
    setCustomDataset(dataset);
  }, []);

  const clearCustomDataset = useCallback(() => {
    invalidateSyncRef.current();
    setCustomDataset(null);
  }, []);

  // Debounce typed/slid inputs (~150 ms) and defer the heavy engine work so typing and
  // slider dragging stay responsive. Area switches bypass the debounce (resetKey).
  const debouncedVariable = useDebouncedValue(variableContract, RECOMPUTE_DEBOUNCE_MS, priceArea);
  const debouncedFixed = useDebouncedValue(fixedContract, RECOMPUTE_DEBOUNCE_MS, priceArea);
  const debouncedAnchor = useDebouncedValue(
    expectedSpotAnchorDkkExMoms,
    RECOMPUTE_DEBOUNCE_MS,
    priceArea,
  );
  const engineInputs = useMemo(
    () => ({
      spotSeries,
      activeDataset,
      variableContract: debouncedVariable,
      fixedContract: debouncedFixed,
      gridOperatorId,
      windowYears,
      horizonMonths,
      expectedSpotAnchorDkkExMoms: debouncedAnchor,
      riskProfile,
      modifiers,
    }),
    [
      spotSeries,
      activeDataset,
      debouncedVariable,
      debouncedFixed,
      gridOperatorId,
      windowYears,
      horizonMonths,
      debouncedAnchor,
      riskProfile,
      modifiers,
    ],
  );
  // Defer the whole snapshot at once so backtest/forecast always see a consistent set of inputs
  // (never e.g. a new area's spot prices combined with the previous area's contract prices).
  const deferred = useDeferredValue(engineInputs);
  const analysisPending =
    deferred !== engineInputs ||
    debouncedVariable !== variableContract ||
    debouncedFixed !== fixedContract ||
    debouncedAnchor !== expectedSpotAnchorDkkExMoms;

  // Backtest sliced to selected windowYears ending at dataset.toUtcMs
  const dSpot = deferred.spotSeries;
  const dDataset = deferred.activeDataset;
  const dVariable = deferred.variableContract;
  const dFixed = deferred.fixedContract;
  const dGrid = deferred.gridOperatorId;
  const dWindowYears = deferred.windowYears;
  const backtest = useMemo<BacktestResult | null>(() => {
    if (!dSpot || !dDataset || dDataset.points.length === 0) {
      return null;
    }
    const endUtcMs = Math.min(dDataset.toUtcMs, dSpot.toUtcMs);
    const endDkDate = formatIsoDateLocalDk(new Date(endUtcMs));
    const windowStartIso = shiftYearsIsoDate(endDkDate, -dWindowYears);
    const startUtcMs = Math.max(
      dDataset.fromUtcMs,
      dSpot.fromUtcMs,
      isoDayStartDkUtcMs(windowStartIso),
    );
    return runBacktest({
      dataset: dDataset,
      spotSeries: dSpot,
      variableContract: dVariable,
      fixedContract: dFixed,
      gridOperatorId: dGrid,
      fromUtcMs: startUtcMs,
      toUtcMs: endUtcMs,
    });
  }, [dSpot, dDataset, dVariable, dFixed, dGrid, dWindowYears]);

  // Forward Monte Carlo scenario forecast
  const dHorizon = deferred.horizonMonths;
  const dAnchor = deferred.expectedSpotAnchorDkkExMoms;
  const dRisk = deferred.riskProfile;
  const dModifiers = deferred.modifiers;
  const forecast = useMemo<ForecastResult | null>(() => {
    if (!dSpot || !dDataset || dDataset.points.length === 0) {
      return null;
    }
    return runForecast({
      dataset: dDataset,
      spotSeries: dSpot,
      variableContract: dVariable,
      fixedContract: dFixed,
      gridOperatorId: dGrid,
      horizonMonths: dHorizon,
      expectedSpotAnchorDkkExMoms: dAnchor,
      riskProfile: dRisk,
      modifiers: dModifiers,
    });
  }, [dSpot, dDataset, dVariable, dFixed, dGrid, dHorizon, dAnchor, dRisk, dModifiers]);

  const toggleModifier = useCallback((key: keyof WhatIfModifiers) => {
    setModifiers((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      // Prevent conflicting EV night + evening toggles from being confusing? Keep composable but allow toggling off easily.
      return next;
    });
  }, []);

  const retryPrices = useCallback(() => {
    spotCacheRef.current.delete(priceArea);
    setPricesReloadNonce((n) => n + 1);
  }, [priceArea]);

  const retryProducts = useCallback(() => {
    setProductsReloadNonce((n) => n + 1);
  }, []);

  const fetchMeteringPointsWithToken = useCallback(
    async (
      accessToken: string,
      signal?: AbortSignal,
    ): Promise<EloverblikMeteringPoint[]> => {
      const res = await fetch("/api/eloverblik/metering-points", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accessToken }),
        signal,
      });
      if (!res.ok) {
        throw await readApiErrorDetail(res, "Kunne ikke hente målepunkter fra Eloverblik");
      }
      const data = (await res.json()) as {
        meteringPoints: EloverblikMeteringPoint[];
      };
      return data.meteringPoints ?? [];
    },
    [],
  );

  // If a valid session token already sits in sessionStorage on mount, load metering points once.
  const didMountRestoreRef = useRef(false);
  useEffect(() => {
    if (didMountRestoreRef.current) return;
    didMountRestoreRef.current = true;
    const stored = readStoredSession();
    if (!stored) return;
    const requestId = ++authRequestIdRef.current;
    const controller = new AbortController();
    authAbortRef.current = controller;
    setEloverblikLoading(true);
    fetchMeteringPointsWithToken(stored.accessToken, controller.signal)
      .then((points) => {
        if (authRequestIdRef.current !== requestId) return;
        setEloverblikMeteringPoints(points);
        setEloverblikLoading(false);
        authAbortRef.current = null;
      })
      .catch((err: unknown) => {
        if (isAbortError(err) || authRequestIdRef.current !== requestId) return;
        if (isUnauthorizedError(err)) {
          // Expired or revoked session: clear quietly when still current.
          writeStoredSession(null);
          setEloverblikSession(null);
        }
        setEloverblikLoading(false);
        authAbortRef.current = null;
      });
  }, [fetchMeteringPointsWithToken]);

  /** Drop a dead/expired Eloverblik session (401) so the UI asks for a new refresh-token. */
  const expireEloverblikSession = useCallback((message?: string) => {
    invalidateAuthRef.current();
    invalidateSyncRef.current();
    writeStoredSession(null);
    setEloverblikSession(null);
    setEloverblikMeteringPoints([]);
    setEloverblikError(
      message ??
        "Din Eloverblik-session er udløbet. Indsæt din refresh-token igen for at fortsætte.",
    );
  }, []);

  const connectEloverblik = useCallback(
    async (refreshToken: string) => {
      const trimmed = refreshToken.trim();
      if (!trimmed) {
        setEloverblikError("Indtast din refresh-token fra Eloverblik først.");
        return;
      }
      // Supersede any in-flight mount restore, connect, or refresh request.
      authAbortRef.current?.abort();
      const controller = new AbortController();
      authAbortRef.current = controller;
      const requestId = ++authRequestIdRef.current;
      const isCurrent = () => authRequestIdRef.current === requestId;

      setEloverblikLoading(true);
      setEloverblikError(null);
      try {
        const tokenRes = await fetch("/api/eloverblik/token", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ refreshToken: trimmed }),
          signal: controller.signal,
        });
        if (!tokenRes.ok) {
          throw await readApiErrorDetail(
            tokenRes,
            "Kunne ikke logge ind med refresh-token hos Eloverblik",
          );
        }
        const tokenData = (await tokenRes.json()) as EloverblikTokenResponse;
        if (!isCurrent()) return;
        const session: EloverblikSession = {
          accessToken: tokenData.accessToken,
          expiresAtIso: tokenData.expiresAtIso,
        };

        // Fetch metering points before persisting the session so partial failures leave no stale token.
        const points = await fetchMeteringPointsWithToken(
          session.accessToken,
          controller.signal,
        );
        if (!isCurrent()) return;
        writeStoredSession(session);
        setEloverblikSession(session);
        setEloverblikMeteringPoints(points);
        if (points.length === 0) {
          setEloverblikError(
            "Der blev ikke fundet nogen aktive elforbrugsmålepunkter på kontoen.",
          );
        }
      } catch (err: unknown) {
        if (isAbortError(err) || !isCurrent()) return;
        if (isUnauthorizedError(err)) {
          writeStoredSession(null);
          setEloverblikSession(null);
          setEloverblikMeteringPoints([]);
        }
        setEloverblikError(
          err instanceof Error
            ? err.message
            : "Uventet fejl ved forbindelse til Eloverblik.",
        );
      } finally {
        if (isCurrent()) {
          setEloverblikLoading(false);
          authAbortRef.current = null;
        }
      }
    },
    [fetchMeteringPointsWithToken],
  );

  const refreshEloverblikMeteringPoints = useCallback(async () => {
    if (!eloverblikSession) return;
    if (isSessionExpired(eloverblikSession)) {
      expireEloverblikSession();
      return;
    }
    authAbortRef.current?.abort();
    const controller = new AbortController();
    authAbortRef.current = controller;
    const requestId = ++authRequestIdRef.current;
    const isCurrent = () => authRequestIdRef.current === requestId;

    setEloverblikLoading(true);
    setEloverblikError(null);
    try {
      const points = await fetchMeteringPointsWithToken(
        eloverblikSession.accessToken,
        controller.signal,
      );
      if (!isCurrent()) return;
      setEloverblikMeteringPoints(points);
    } catch (err: unknown) {
      if (isAbortError(err) || !isCurrent()) return;
      if (isUnauthorizedError(err)) {
        expireEloverblikSession();
      } else {
        setEloverblikError(
          err instanceof Error
            ? err.message
            : "Kunne ikke opdatere målepunkter.",
        );
      }
    } finally {
      if (isCurrent()) {
        setEloverblikLoading(false);
        authAbortRef.current = null;
      }
    }
  }, [eloverblikSession, fetchMeteringPointsWithToken, expireEloverblikSession]);

  // Latest-value refs so a slow sync resolves against current state, not its start-time closure
  const setPriceAreaRef = useRef(setPriceArea);
  useEffect(() => {
    setPriceAreaRef.current = setPriceArea;
  }, [setPriceArea]);
  const meteringPointsRef = useRef(eloverblikMeteringPoints);
  useEffect(() => {
    meteringPointsRef.current = eloverblikMeteringPoints;
  }, [eloverblikMeteringPoints]);

  const syncMeteringPoint = useCallback(
    async (mpId: string, years: WindowYears): Promise<boolean> => {
      if (!eloverblikSession) {
        setEloverblikError("Forbind til Eloverblik først.");
        return false;
      }
      if (isSessionExpired(eloverblikSession)) {
        expireEloverblikSession();
        return false;
      }
      // Newer sync (or a demo/upload choice) supersedes this one: abort + ignore its result.
      syncAbortRef.current?.abort();
      const controller = new AbortController();
      syncAbortRef.current = controller;
      const requestId = ++syncRequestIdRef.current;
      const isCurrent = () => syncRequestIdRef.current === requestId;

      setEloverblikSyncing(true);
      setEloverblikError(null);
      try {
        const toDate = formatIsoDateLocalDk(new Date());
        const fromDate = shiftYearsIsoDate(toDate, -years);
        const res = await fetch("/api/eloverblik/timeseries", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            accessToken: eloverblikSession.accessToken,
            meteringPointId: mpId,
            fromDate,
            toDate,
            resolution: "hour",
          }),
          signal: controller.signal,
        });
        if (!res.ok) {
          throw await readApiErrorDetail(
            res,
            "Kunne ikke hente forbrugsdata fra Eloverblik",
          );
        }
        const payload = (await res.json()) as EloverblikTimeSeriesResponse;
        if (!isCurrent()) return false;
        if (!payload.points || payload.points.length === 0) {
          throw new Error(
            "Eloverblik returnerede ingen forbrugsdata for den valgte periode.",
          );
        }
        const mp = meteringPointsRef.current.find(
          (p) => p.meteringPointId === mpId,
        );
        const currentArea = priceAreaRef.current;
        const targetArea = mp?.priceArea ?? currentArea;
        const label = mp?.streetName
          ? `Eloverblik · ${mp.streetName}${mp.cityName ? `, ${mp.cityName}` : ""}`
          : `Eloverblik · Målepunkt …${mpId.slice(-6)}`;

        const normalized = normalizeConsumptionPoints(payload.points, {
          id: `eloverblik-${mpId}`,
          label,
          source: "eloverblik",
          priceArea: targetArea,
          meteringPointId: mpId,
          gridOperatorName: mp?.gridOperatorName,
          maxYears: 3,
          inputResolution: payload.resolution,
        });
        if (!isCurrent()) return false;
        setCustomDataset(normalized);
        if (targetArea !== currentArea) {
          setPriceAreaRef.current(targetArea);
        }
        setWindowYears(years);
        return true;
      } catch (err: unknown) {
        if (isAbortError(err) || !isCurrent()) return false;
        if (isUnauthorizedError(err)) {
          expireEloverblikSession();
        } else {
          setEloverblikError(
            err instanceof Error
              ? err.message
              : "Fejl under synkronisering med Eloverblik.",
          );
        }
        return false;
      } finally {
        if (isCurrent()) {
          setEloverblikSyncing(false);
          syncAbortRef.current = null;
        }
      }
    },
    [eloverblikSession, expireEloverblikSession],
  );

  const clearEloverblikSession = useCallback(() => {
    invalidateAuthRef.current();
    invalidateSyncRef.current();
    writeStoredSession(null);
    setEloverblikSession(null);
    setEloverblikMeteringPoints([]);
    setEloverblikError(null);
  }, []);

  return {
    priceArea,
    setPriceArea,
    windowYears,
    setWindowYears,
    billView,
    setBillView,
    vatMode,
    setVatMode,
    gridOperatorId,
    setGridOperatorId,
    gridOperatorAreaMismatch,
    spotSeries,
    pricesLoading,
    pricesError,
    retryPrices,
    dateRange,
    productsData,
    productsLoading,
    productsError,
    retryProducts,
    demoProfileId,
    selectDemoProfile,
    customDataset,
    setUploadedDataset,
    clearCustomDataset,
    activeDataset,
    activeAnnualKwh,
    variableContract,
    setVariableContract,
    fixedContract,
    setFixedContract,
    userEditedFixed,
    markFixedEdited,
    backtest,
    analysisPending,
    horizonMonths,
    setHorizonMonths,
    riskProfile,
    setRiskProfile,
    expectedSpotAnchorDkkExMoms,
    setExpectedSpotAnchorDkkExMoms,
    recommendedAnchorExMoms,
    anchorExplanationDa: anchorBreakdown.explanationDa,
    trailing12mSpotAvgExMoms,
    trailing36mSpotAvgExMoms,
    cheapestFixedTermProduct,
    modifiers,
    toggleModifier,
    forecast,
    eloverblikSession,
    eloverblikMeteringPoints,
    eloverblikLoading,
    eloverblikSyncing,
    eloverblikError,
    connectEloverblik,
    refreshEloverblikMeteringPoints,
    syncMeteringPoint,
    clearEloverblikSession,
  };
}
