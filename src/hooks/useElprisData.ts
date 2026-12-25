import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatIsoDateLocalDk, latestPeriodAmount } from "../components/uiHelpers.ts";
import { computeRegimeAwareAnchor } from "../lib/engine/anchor.ts";
import { DEMO_PROFILE_META, generateDemoDataset } from "../lib/engine/demo-profiles.ts";
import { getGridTariffPreset } from "../lib/engine/dk-rates.ts";
import { formatEloverblikChargesNoticeDa } from "../lib/engine/eloverblik-charges.ts";
import type {
  BillViewMode,
  ConsumptionDataset,
  DemoProfileId,
  ElectricityProduct,
  FixedContractConfig,
  GridOperatorId,
  GridTariffPreset,
  PriceArea,
  ProductsApiResponse,
  ResolvedEloverblikCharges,
  RiskProfile,
  VariableContractConfig,
  VatMode,
  WhatIfModifiers,
  WindowYears,
} from "../types/domain.ts";
import {
  buildDefaultFixedContract,
  buildDefaultVariableContract,
  computeTrailingSpotAvg,
  estimateAnnualKwh,
  pickCheapestRealFixed,
  pickDefaultFixedContract,
} from "./elprisDataHelpers.ts";
import type { TariffScheduleMode, UseElprisDataResult } from "./elprisDataTypes.ts";
import { resolveSpotDateRange } from "./spotPriceRange.ts";
import {
  useEloverblikSync,
  type EloverblikChargesSyncStatus,
  type EloverblikSyncFlowOutput,
} from "./useEloverblikSync.ts";
import {
  isoDayEndHourDkUtcMs,
  isoDayStartDkUtcMs,
  useDeferredEngineEvaluation,
  useProductsCatalogLoader,
  useSpotPriceLoader,
} from "./useMarketData.ts";

export {
  buildFixedContractFromProduct,
  computeAnnualFixedCostExMoms,
  effectiveProductSubscriptionExMoms,
  isIntroProduct,
  isProductEligibleForKwh,
} from "./elprisDataHelpers.ts";
export type { TariffScheduleMode, UseElprisDataResult } from "./elprisDataTypes.ts";

export function useElprisData(): UseElprisDataResult {
  const [todayIso, setTodayIso] = useState<string>(() => formatIsoDateLocalDk(new Date()));
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState !== "visible") return;
      const nowIso = formatIsoDateLocalDk(new Date());
      setTodayIso((prev) => (prev === nowIso ? prev : nowIso));
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  const [priceArea, setPriceAreaState] = useState<PriceArea>("DK1");
  const [windowYears, setWindowYears] = useState<WindowYears>(3);
  const [billView, setBillView] = useState<BillViewMode>("energy");
  const [vatMode, setVatMode] = useState<VatMode>("incl");
  const [gridOperatorId, setGridOperatorIdState] = useState<GridOperatorId>("avg_dk1");
  const [tariffScheduleMode, setTariffScheduleMode] = useState<TariffScheduleMode>("auto");

  const [demoProfileId, setDemoProfileId] = useState<DemoProfileId>("parcelhus");
  const [customDataset, setCustomDataset] = useState<ConsumptionDataset | null>(null);
  const [eloverblikCharges, setEloverblikCharges] = useState<ResolvedEloverblikCharges | null>(null);
  const [eloverblikChargesStatus, setEloverblikChargesStatus] = useState<EloverblikChargesSyncStatus | null>(null);
  const dateRange = useMemo(() => resolveSpotDateRange(todayIso, customDataset), [todayIso, customDataset]);
  const priceAreaRef = useRef<PriceArea>(priceArea);
  useEffect(() => { priceAreaRef.current = priceArea; }, [priceArea]);

  const { spotSeries, pricesLoading, pricesError, retryPrices } = useSpotPriceLoader({
    priceArea,
    fromDate: dateRange.fromDate,
    toDate: dateRange.toDate,
  });

  const [variableContract, setVariableContract] = useState<VariableContractConfig>(buildDefaultVariableContract);
  const [fixedContract, setFixedContractState] = useState<FixedContractConfig>(buildDefaultFixedContract);
  const userEditedFixedRef = useRef<boolean>(false);
  const [userEditedFixed, setUserEditedFixed] = useState<boolean>(false);
  const activeAnnualKwhRef = useRef<number>(4_500);

  const handleInitialCatalog = useCallback((data: ProductsApiResponse) => {
    if (!userEditedFixedRef.current) {
      const def = pickDefaultFixedContract(data, priceAreaRef.current, activeAnnualKwhRef.current);
      if (def) setFixedContractState(def);
    }
  }, []);

  const { productsData, productsLoading, productsError, retryProducts } =
    useProductsCatalogLoader({ onInitialCatalog: handleInitialCatalog });

  const [horizonMonths, setHorizonMonths] = useState<12 | 24>(12);
  const [riskProfile, setRiskProfile] = useState<RiskProfile>("balanced");
  const [expectedSpotAnchorDkkExMoms, setExpectedSpotAnchorState] = useState<number>(0.62);
  const anchorUserEditedRef = useRef<boolean>(false);
  const [modifiers, setModifiers] = useState<WhatIfModifiers>({
    evSmartNight: false,
    evEveningUncontrolled: false,
    heatPump: false,
    solarBattery: false,
    elafgift2028: false,
  });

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

  const trailing12mSpotAvgExMoms = useMemo(() => computeTrailingSpotAvg(spotSeries, 365), [spotSeries]);
  const trailing36mSpotAvgExMoms = useMemo(() => computeTrailingSpotAvg(spotSeries), [spotSeries]);
  const anchorBreakdown = useMemo(() => computeRegimeAwareAnchor(spotSeries), [spotSeries]);
  const recommendedAnchorExMoms = useMemo(
    () => Math.round(Math.max(0.2, Math.min(2.0, anchorBreakdown.anchorDkkExMoms)) * 100) / 100,
    [anchorBreakdown.anchorDkkExMoms],
  );

  useEffect(() => {
    if (spotSeries && !anchorUserEditedRef.current) {
      setExpectedSpotAnchorState(recommendedAnchorExMoms);
    }
  }, [spotSeries, recommendedAnchorExMoms]);

  const demoDataset = useMemo<ConsumptionDataset>(() => {
    const fromUtcMs = spotSeries?.fromUtcMs ?? isoDayStartDkUtcMs(dateRange.fromDate);
    const toUtcMs = spotSeries?.toUtcMs ?? isoDayEndHourDkUtcMs(dateRange.toDate);
    const ds = generateDemoDataset(demoProfileId, priceArea, fromUtcMs, toUtcMs);
    const meta = DEMO_PROFILE_META.find((m) => m.id === demoProfileId);
    return meta ? { ...ds, label: meta.name } : ds;
  }, [demoProfileId, priceArea, spotSeries?.fromUtcMs, spotSeries?.toUtcMs, dateRange.fromDate, dateRange.toDate]);

  const activeDataset = customDataset ?? demoDataset;
  const activeAnnualKwh = useMemo(() => estimateAnnualKwh(activeDataset), [activeDataset]);
  useEffect(() => {
    activeAnnualKwhRef.current = activeAnnualKwh;
  }, [activeAnnualKwh]);

  const cheapestFixedTermProduct = useMemo<ElectricityProduct | null>(
    () => pickCheapestRealFixed(productsData?.products ?? [], priceArea, activeAnnualKwh),
    [productsData, priceArea, activeAnnualKwh],
  );

  const setGridOperatorId = useCallback((id: GridOperatorId) => {
    setGridOperatorIdState(id);
    setEloverblikCharges(null);
  }, []);

  const dismissEloverblikChargesOverride = useCallback(() => {
    setEloverblikCharges(null);
  }, []);

  const setPriceArea = useCallback(
    (nextArea: PriceArea) => {
      priceAreaRef.current = nextArea;
      setPriceAreaState(nextArea);
      setGridOperatorIdState((prev) => {
        if (prev === "avg_dk1" && nextArea === "DK2") return "avg_dk2";
        if (prev === "avg_dk2" && nextArea === "DK1") return "avg_dk1";
        return prev;
      });
      setCustomDataset((prev) => (prev ? { ...prev, priceArea: nextArea } : prev));
      if (productsData && !userEditedFixedRef.current) {
        const def = pickDefaultFixedContract(productsData, nextArea, activeAnnualKwhRef.current);
        if (def) setFixedContractState(def);
      } else {
        setFixedContractState((prev) =>
          prev.mode === "product" && prev.product
            ? {
                ...prev,
                fixedPriceDkkExMoms: latestPeriodAmount(
                  prev.product.fixedPricePeriods,
                  nextArea,
                  prev.fixedPriceDkkExMoms,
                ),
              }
            : prev,
        );
      }
      setVariableContract((prev) =>
        prev.mode === "product" && prev.product
          ? {
              ...prev,
              surchargeDkkExMoms: latestPeriodAmount(
                prev.product.surchargePeriods,
                nextArea,
                prev.surchargeDkkExMoms,
              ),
            }
          : prev,
      );
    },
    [productsData],
  );

  const customGridPreset = useMemo<GridTariffPreset | null>(() => {
    if (eloverblikCharges?.customPreset) return eloverblikCharges.customPreset;
    if (tariffScheduleMode !== "auto") return getGridTariffPreset(gridOperatorId, tariffScheduleMode);
    return null;
  }, [eloverblikCharges, tariffScheduleMode, gridOperatorId]);

  const activeGridPreset = useMemo<GridTariffPreset>(
    () =>
      customGridPreset ??
      getGridTariffPreset(
        gridOperatorId,
        tariffScheduleMode === "auto" ? undefined : tariffScheduleMode,
      ),
    [customGridPreset, gridOperatorId, tariffScheduleMode],
  );

  const gridOperatorAreaMismatch = useMemo(() => {
    if (eloverblikCharges?.customPreset) return false;
    const preset = getGridTariffPreset(gridOperatorId);
    return preset.area !== "BOTH" && preset.area !== priceArea;
  }, [eloverblikCharges, gridOperatorId, priceArea]);

  const handleEloverblikSynced = useCallback(
    (result: EloverblikSyncFlowOutput, years: WindowYears) => {
      setCustomDataset(result.dataset);
      if (result.targetArea !== priceAreaRef.current) setPriceArea(result.targetArea);
      if (result.matchedOperatorId) {
        setGridOperatorIdState(result.matchedOperatorId);
      } else {
        setGridOperatorIdState((prev) => {
          const curPreset = getGridTariffPreset(prev);
          if (curPreset.area !== "BOTH" && curPreset.area !== result.targetArea) {
            return result.targetArea === "DK2" ? "avg_dk2" : "avg_dk1";
          }
          return prev;
        });
      }
      setEloverblikCharges(result.resolvedCharges);
      setEloverblikChargesStatus(result.chargesStatus);
      setWindowYears(years);
    },
    [setPriceArea],
  );

  const clearChargesState = useCallback(() => {
    setEloverblikCharges(null);
    setEloverblikChargesStatus(null);
  }, []);

  const eloverblik = useEloverblikSync({
    priceAreaRef,
    onSynced: handleEloverblikSynced,
    onSessionCleared: clearChargesState,
  });

  const selectDemoProfile = useCallback(
    (id: DemoProfileId) => {
      eloverblik.invalidateSync();
      clearChargesState();
      setDemoProfileId(id);
      setCustomDataset(null);
    },
    [eloverblik, clearChargesState],
  );

  const setUploadedDataset = useCallback(
    (dataset: ConsumptionDataset) => {
      eloverblik.invalidateSync();
      clearChargesState();
      setCustomDataset(dataset);
    },
    [eloverblik, clearChargesState],
  );

  const clearCustomDataset = useCallback(() => {
    eloverblik.invalidateSync();
    clearChargesState();
    setCustomDataset(null);
  }, [eloverblik, clearChargesState]);

  const eloverblikChargesNoticeDa = useMemo(() => {
    if (customDataset?.source !== "eloverblik" || !eloverblikChargesStatus) return null;
    const fallbackPreset = getGridTariffPreset(gridOperatorId);
    return formatEloverblikChargesNoticeDa(eloverblikCharges, fallbackPreset, vatMode);
  }, [customDataset?.source, eloverblikChargesStatus, eloverblikCharges, gridOperatorId, vatMode]);

  const { backtest, forecast, analysisPending } = useDeferredEngineEvaluation({
    priceArea,
    spotSeries,
    activeDataset,
    variableContract,
    fixedContract,
    gridOperatorId,
    customGridPreset,
    windowYears,
    horizonMonths,
    expectedSpotAnchorDkkExMoms,
    riskProfile,
    modifiers,
  });

  const toggleModifier = useCallback((key: keyof WhatIfModifiers) => {
    setModifiers((prev) => ({ ...prev, [key]: !prev[key] }));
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
    tariffScheduleMode,
    setTariffScheduleMode,
    activeGridPreset,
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
    eloverblikSession: eloverblik.eloverblikSession,
    eloverblikMeteringPoints: eloverblik.eloverblikMeteringPoints,
    eloverblikLoading: eloverblik.eloverblikLoading,
    eloverblikSyncing: eloverblik.eloverblikSyncing,
    eloverblikError: eloverblik.eloverblikError,
    eloverblikCharges,
    eloverblikChargesStatus,
    eloverblikChargesNoticeDa,
    dismissEloverblikChargesOverride,
    connectEloverblik: eloverblik.connectEloverblik,
    refreshEloverblikMeteringPoints: eloverblik.refreshEloverblikMeteringPoints,
    syncMeteringPoint: eloverblik.syncMeteringPoint,
    clearEloverblikSession: eloverblik.clearEloverblikSession,
  };
}
