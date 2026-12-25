import type {
  BacktestResult,
  BillViewMode,
  ConsumptionDataset,
  DemoProfileId,
  ElectricityProduct,
  EloverblikMeteringPoint,
  FixedContractConfig,
  ForecastResult,
  GridOperatorId,
  GridTariffPreset,
  PriceArea,
  ProductsApiResponse,
  ResolvedEloverblikCharges,
  RiskProfile,
  SpotPriceSeries,
  TariffScheduleYear,
  VariableContractConfig,
  VatMode,
  WhatIfModifiers,
  WindowYears,
} from "../types/domain.ts";
import type { EloverblikChargesSyncStatus } from "./eloverblikSyncFlow.ts";
import type { EloverblikSession } from "./elprisDataHelpers.ts";

export type TariffScheduleMode = "auto" | TariffScheduleYear;

export interface UseElprisDataResult {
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
  tariffScheduleMode: TariffScheduleMode;
  setTariffScheduleMode: (mode: TariffScheduleMode) => void;
  activeGridPreset: GridTariffPreset;

  spotSeries: SpotPriceSeries | null;
  pricesLoading: boolean;
  pricesError: string | null;
  retryPrices: () => void;
  dateRange: { fromDate: string; toDate: string };

  productsData: ProductsApiResponse | null;
  productsLoading: boolean;
  productsError: string | null;
  retryProducts: () => void;

  demoProfileId: DemoProfileId;
  selectDemoProfile: (id: DemoProfileId) => void;
  customDataset: ConsumptionDataset | null;
  setUploadedDataset: (dataset: ConsumptionDataset) => void;
  clearCustomDataset: () => void;
  activeDataset: ConsumptionDataset | null;
  activeAnnualKwh: number;

  variableContract: VariableContractConfig;
  setVariableContract: (cfg: VariableContractConfig) => void;
  fixedContract: FixedContractConfig;
  setFixedContract: (cfg: FixedContractConfig) => void;
  userEditedFixed: boolean;
  markFixedEdited: () => void;

  backtest: BacktestResult | null;
  analysisPending: boolean;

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

  eloverblikSession: EloverblikSession | null;
  eloverblikMeteringPoints: EloverblikMeteringPoint[];
  eloverblikLoading: boolean;
  eloverblikSyncing: boolean;
  eloverblikError: string | null;
  eloverblikCharges: ResolvedEloverblikCharges | null;
  eloverblikChargesStatus: EloverblikChargesSyncStatus | null;
  eloverblikChargesNoticeDa: string | null;
  dismissEloverblikChargesOverride: () => void;
  connectEloverblik: (refreshToken: string) => Promise<void>;
  refreshEloverblikMeteringPoints: () => Promise<void>;
  syncMeteringPoint: (mpId: string, years: WindowYears) => Promise<boolean>;
  clearEloverblikSession: () => void;
}
