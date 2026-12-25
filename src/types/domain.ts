/**
 * Canonical shared domain contracts for Elpris Valg.
 *
 * Monetary values are stored in DKK excluding 25% Danish VAT (`exMoms`) unless
 * explicitly stated otherwise. Timestamps are Unix epoch milliseconds in UTC.
 */

import type { GridOperatorId, GridTariffPreset } from "./tariff-types.ts";

export type {
  ApiErrorResponse,
  CatalogExcludedProduct,
  DemoProfileId,
  EloverblikChargeEntry,
  EloverblikChargeResult,
  EloverblikChargesResponse,
  EloverblikMeteringPoint,
  EloverblikTariffPricePoint,
  EloverblikTimeSeriesResponse,
  EloverblikTokenResponse,
  GridOperatorId,
  GridTariffPreset,
  ProductsApiResponse,
  ResolvedEloverblikCharges,
  TariffHourWindow,
  TariffScheduleYear,
  TariffSeason,
} from "./tariff-types.ts";

/** Danish bidding zone / price area (West vs. East of Storebælt). */
export type PriceArea = "DK1" | "DK2";

/** Time-series aggregation resolution supported across consumption and prices. */
export type Resolution = "hour" | "quarter";

/** Whether comparisons display energy-only costs or the full electricity bill. */
export type BillViewMode = "energy" | "full";

/** Whether displayed amounts include or exclude 25% Danish moms (VAT). */
export type VatMode = "incl" | "excl";

/** User risk preference used when interpreting forward scenarios. */
export type RiskProfile = "cautious" | "balanced" | "opportunistic";

/** Historical backtest lookback window in years. */
export type WindowYears = 1 | 2 | 3;

/** A single consumption measurement bucket anchored at its UTC interval start. */
export interface ConsumptionPoint {
  /** UTC epoch milliseconds at the start of the interval. */
  utcMs: number;
  /** Consumed electricity in kWh for the interval. */
  kwh: number;
}

/** Data completeness and hygiene diagnostics for a parsed consumption series. */
export interface ConsumptionQuality {
  totalPoints: number;
  coveredDays: number;
  expectedHours: number;
  coveragePct: number;
  gapCount: number;
  productionKwhExcluded: number;
  resolution: Resolution | "day" | "mixed";
  warning?: string;
  notices?: string[];
  meteringPointIds?: string[];
}

/** Normalized electricity consumption dataset from demo, file upload, or Eloverblik. */
export interface ConsumptionDataset {
  id: string;
  label: string;
  source: "demo" | "upload" | "eloverblik";
  priceArea: PriceArea;
  meteringPointId?: string;
  gridOperatorName?: string;
  points: ConsumptionPoint[];
  resolution: Resolution;
  fromUtcMs: number;
  toUtcMs: number;
  quality: ConsumptionQuality;
}

/** Historical spot price time series fetched from Energi Data Service. */
export interface SpotPriceSeries {
  area: PriceArea;
  fromUtcMs: number;
  toUtcMs: number;
  resolution: Resolution;
  /** Array of `[utcMs, dkkPerKwhExMoms]` tuples sorted ascending by timestamp. */
  points: Array<[number, number]>;
  sourceStats: {
    elspotPoints: number;
    dayAheadPoints: number;
    chunksCached: number;
    chunksFetched: number;
    fetchedAtIso: string;
  };
  /** True when the response fell back to bundled snapshot data instead of live upstream prices. */
  degraded?: boolean;
}

/** Time- and/or region-scoped rate entry for product surcharges or fixed prices. */
export interface PricePeriod {
  /** Unit price or surcharge in DKK/kWh excluding moms. */
  amountDkkExMoms: number;
  region?: PriceArea;
  fromUtcMs?: number;
  toUtcMs?: number;
  label?: string;
}

/** Electricity retail product definition from Strømligning, curated fallback, or user input. */
export interface ElectricityProduct {
  id: string;
  company: string;
  name: string;
  productType: "variable" | "fixed";
  subscriptionMonthlyDkkExMoms: number;
  surchargePeriods: PricePeriod[];
  fixedPricePeriods: PricePeriod[];
  bindingMonths: number | null;
  link?: string;
  companyLink?: string;
  updatedAtIso?: string;
  source: "stromligning" | "curated" | "custom";
  unverified?: boolean;
  exitFeeDkk?: number | null;
  minConsumptionKwh?: number | null;
  maxConsumptionKwh?: number | null;
  rateLockType?: "fixed_term" | "quarterly" | "monthly" | "benchmark";
  paymentConditions?: string;
  paymentFeeMonthlyDkkExMoms?: number;
  isIntro?: boolean;
  introMonths?: number | null;
  regularSubscriptionDkkMonth?: number | null;
  introSubscriptionDkkMonth?: number | null;
  fixedPriceKind?: "signup" | "period";
  fixedTermMonths?: number | null;
  bindingExceedsConsumerLimit?: boolean;
  isEstimate?: boolean;
}

/** Configuration for the variable (spot + surcharge) contract side. */
export interface VariableContractConfig {
  mode: "product" | "custom";
  productId?: string;
  product?: ElectricityProduct;
  surchargeDkkExMoms: number;
  subscriptionMonthlyDkkExMoms: number;
  label: string;
}

/** Configuration for the fixed-price contract side. */
export interface FixedContractConfig {
  mode: "product" | "custom";
  productId?: string;
  product?: ElectricityProduct;
  fixedPriceDkkExMoms: number;
  subscriptionMonthlyDkkExMoms: number;
  label: string;
  useHistoricalPeriods: boolean;
}

/** Monthly aggregated comparison row returned by the historical backtest engine. */
export interface MonthlyComparisonRow {
  monthKey: string;
  label: string;
  kwh: number;
  variableEnergyExMoms: number;
  fixedEnergyExMoms: number;
  gridAndTaxExMoms: number;
  variableFullExMoms: number;
  fixedFullExMoms: number;
  /** Cumulative `fixed - variable` savings; positive means variable was cheaper. */
  cumulativeDiffExMoms: number;
  avgSpotExMoms: number;
  weightedSpotExMoms: number;
  avgFixedExMoms: number;
  elafgiftExMoms: number;
}

/** Average consumption, price, and cost breakdown by Danish hour-of-day (0–23). */
export interface DiurnalHourRow {
  dkHour: number;
  avgKwh: number;
  totalKwh: number;
  avgSpotExMoms: number;
  avgGridTariffExMoms: number;
  isPeak: boolean;
  variableCostExMoms: number;
  fixedCostExMoms: number;
}

/** Winter vs. summer cost and volume split across the backtest window. */
export interface SeasonSplitRow {
  season: "winter" | "summer";
  label: string;
  kwh: number;
  variableEnergyExMoms: number;
  fixedEnergyExMoms: number;
  gridAndTaxExMoms: number;
  avgSpotExMoms: number;
}

/** Rolling fixed-contract lock-in window outcome across 6 or 12 months. */
export interface LockInWindow {
  startMonth: string;
  endMonth: string;
  durationMonths: 6 | 12;
  kwh: number;
  variableEnergyExMoms: number;
  fixedEnergyExMoms: number;
  /** `fixed - variable`; positive means variable was cheaper in this window. */
  diffExMoms: number;
  winner: "variable" | "fixed" | "tie";
  lockedFixedRateExMoms?: number;
}

/** Complete output from comparing variable vs. fixed contracts over historical data. */
export interface BacktestResult {
  fromUtcMs: number;
  toUtcMs: number;
  matchedPoints: number;
  totalConsumptionPoints: number;
  totalKwh: number;
  monthsCount: number;
  variableEnergyExMoms: number;
  fixedEnergyExMoms: number;
  gridExMoms: number;
  energinetExMoms: number;
  elafgiftExMoms: number;
  variableFullExMoms: number;
  fixedFullExMoms: number;
  /** `fixed - variable`; positive means variable saved money. */
  diffExMoms: number;
  diffPctEnergy: number;
  diffPctFull: number;
  winner: "variable" | "fixed" | "tie";
  unweightedAvgSpotExMoms: number;
  weightedAvgSpotExMoms: number;
  captureRatioPct: number;
  captureRatioValid?: boolean;
  breakEvenFixedPriceExMoms: number;
  effectiveVariableRateExMoms: number;
  effectiveFixedRateExMoms: number;
  monthly: MonthlyComparisonRow[];
  diurnal: DiurnalHourRow[];
  seasons: SeasonSplitRow[];
  lockIn6m: LockInWindow[];
  lockIn12m: LockInWindow[];
  warnings: string[];
  fixedPriceSource?: "periods" | "flat";
  fixedEffectiveAvgRateExMoms?: number;
  breakEvenEnergyRateExMoms?: number;
  variableAvgPriceInclSubExMoms?: number;
  variableAvgPriceExclSubExMoms?: number;
  fixedAvgPriceInclSubExMoms?: number;
  fixedAvgPriceExclSubExMoms?: number;
  fixedLockMonths?: number | null;
}

/** Forward-looking lifestyle and tax toggle flags for what-if scenario simulation. */
export interface WhatIfModifiers {
  evSmartNight: boolean;
  evEveningUncontrolled: boolean;
  heatPump: boolean;
  solarBattery: boolean;
  elafgift2028: boolean;
}

/** Input payload for the forward scenario simulation engine. */
export interface ForecastInput {
  dataset: ConsumptionDataset;
  spotSeries: SpotPriceSeries;
  variableContract: VariableContractConfig;
  fixedContract: FixedContractConfig;
  gridOperatorId: GridOperatorId;
  /** Optional Eloverblik-synced or pinned grid tariff schedule override. */
  customGridPreset?: GridTariffPreset | null;
  horizonMonths: 12 | 24;
  expectedSpotAnchorDkkExMoms: number;
  riskProfile: RiskProfile;
  modifiers: WhatIfModifiers;
}

/** Aggregate outcome for one simulated price scenario (P10/P50/P90 or 2022 stress). */
export interface ForecastScenario {
  id: "p10" | "p50" | "p90" | "stress2022";
  label: string;
  subtitle: string;
  variableEnergyExMoms: number;
  fixedEnergyExMoms: number;
  gridAndTaxExMoms: number;
  variableFullExMoms: number;
  fixedFullExMoms: number;
  /** `fixed - variable`; positive means variable is cheaper. */
  diffExMoms: number;
  avgSpotExMoms: number;
}

/** Monthly uncertainty band for forward cost projection charts. */
export interface ForecastMonthlyBand {
  monthIndex: number;
  monthKey: string;
  label: string;
  kwh: number;
  p10VarExMoms: number;
  p50VarExMoms: number;
  p90VarExMoms: number;
  stress2022VarExMoms: number;
  fixedExMoms: number;
}

/** Output from the forward-looking scenario and risk-profile evaluator. */
export interface ForecastResult {
  horizonMonths: 12 | 24;
  projectedAnnualKwh: number;
  scenarios: ForecastScenario[];
  monthlyBands: ForecastMonthlyBand[];
  probVariableWinsPct: number;
  expectedRiskPremiumDkkYrExMoms: number;
  downsideProtectionDkkYrExMoms: number;
  breakEvenFixedPriceExMoms: number;
  recommendation: "variable" | "fixed" | "neutral";
  recommendationHeadline: string;
  bullets: string[];
  projectedCaptureRatioPct?: number;
  interdayFlexPct?: number;
  meanSimulatedSpotExMoms?: number;
  verdictKind?: "variable" | "fixed" | "close";
  fixedRateUsedExMoms?: number;
  breakEvenEnergyRateExMoms?: number;
  variableAvgPriceInclSubExMoms?: number;
  variableAvgPriceExclSubExMoms?: number;
  fixedAvgPriceInclSubExMoms?: number;
  fixedAvgPriceExclSubExMoms?: number;
  avgSpotQuantilesExMoms?: { p10: number; p50: number; p90: number };
  stress2022Basis?: "historical_2022_multiples" | "hypothetical";
  warnings?: string[];
}

/** User-confirmed CSV/TSV column mapping used when auto-detection needs help. */
export interface ColumnMapping {
  dateCol: number;
  timeCol?: number;
  valueCol: number;
  endDateCol?: number;
  unit: "kwh" | "wh" | "mwh";
  timezone: "dk" | "utc";
  isEndInterval?: boolean;
  productionCol?: number;
  typeCol?: number;
  unitCol?: number;
  meteringPointCol?: number;
  meteringPointId?: string;
}

/** Discriminated union returned by consumption file parsers. */
export type ParseResult =
  | { ok: true; dataset: ConsumptionDataset }
  | {
      ok: false;
      needsMapping: true;
      filename: string;
      delimiter: string;
      headers: string[];
      previewRows: string[][];
      suggestedMapping: Partial<ColumnMapping>;
      reason: string;
    }
  | { ok: false; needsMapping: false; error: string };
