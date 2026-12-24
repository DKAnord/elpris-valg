/**
 * Canonical shared domain contracts for Elpris Valg.
 *
 * Monetary values are stored in DKK excluding 25% Danish VAT (`exMoms`) unless
 * explicitly stated otherwise. Timestamps are Unix epoch milliseconds in UTC.
 */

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
  /** Number of consumption points kept in the normalized series. */
  totalPoints: number;
  /** Number of distinct Danish calendar days covered by the dataset. */
  coveredDays: number;
  /** Expected number of hourly intervals over the covered span. */
  expectedHours: number;
  /** Coverage ratio expressed as a percentage in `[0, 100]` (clamped if needed). */
  coveragePct: number;
  /** Number of missing time intervals detected inside the span. */
  gapCount: number;
  /** Total solar/export production kWh ignored during import. */
  productionKwhExcluded: number;
  /** Detected source resolution prior to or after normalization. */
  resolution: Resolution | "day" | "mixed";
  /** Optional Danish user-facing quality notice. */
  warning?: string;
  /** Additional Danish parser notices (multiple metering points, meter readings, DST rows dropped …). */
  notices?: string[];
  /** All metering point / entity ids found in an uploaded file (set when more than one). */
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
  /** Optional supplier homepage URL from the catalog feed. */
  companyLink?: string;
  updatedAtIso?: string;
  source: "stromligning" | "curated" | "custom";
  /** True when the upstream catalog marks the offer as unverified. */
  unverified?: boolean;
  /** Optional early-exit / buyout fee (DKK ex. moms) reported by the supplier catalog. */
  exitFeeDkk?: number | null;
  /** Optional minimum annual consumption eligibility threshold (kWh/yr). */
  minConsumptionKwh?: number | null;
  /** Optional maximum annual consumption eligibility threshold (kWh/yr). */
  maxConsumptionKwh?: number | null;
  /** Lock classification for fixed-price grouping (optional for backwards compatibility). */
  rateLockType?: "fixed_term" | "quarterly" | "monthly" | "benchmark";
  /** Human-readable payment/billing terms from the supplier catalog, if known. */
  paymentConditions?: string;
  /** Optional monthly payment fee in DKK excluding moms. */
  paymentFeeMonthlyDkkExMoms?: number;
  /** True when the catalog entry is an introductory/campaign offer (time-limited discount). */
  isIntro?: boolean;
  /** Length of the intro discount in months, if known. */
  introMonths?: number | null;
  /** Monthly subscription after the intro period (DKK ex. moms). `subscriptionMonthlyDkkExMoms` already equals this for intro products. */
  regularSubscriptionDkkMonth?: number | null;
  /** Monthly subscription during the intro period (DKK ex. moms, may be negative = discount). Informational only. */
  introSubscriptionDkkMonth?: number | null;
  /** Strømligning fixed-price kind: `signup` = price locked at signup for `fixedTermMonths`; `period` = re-priced every period. */
  fixedPriceKind?: "signup" | "period";
  /** Length of the price lock / pricing period in months (Strømligning `durationMonths`). Not the same as binding. */
  fixedTermMonths?: number | null;
  /** True when the stated binding exceeds the 6-month max for private consumers (forbrugeraftaleloven § 28). */
  bindingExceedsConsumerLimit?: boolean;
  /** True when prices are illustrative estimates rather than a real, sourced offer (e.g. benchmarks). */
  isEstimate?: boolean;
}

/** Supported Danish grid operator tariff preset identifiers. */
export type GridOperatorId =
  | "avg_dk1"
  | "avg_dk2"
  | "radius"
  | "n1"
  | "konstant"
  | "cerius"
  | "trefor"
  | "vores_elnet"
  | "dinel";

/**
 * Seasonal Time-of-Use grid tariff rates (DKK/kWh excluding moms).
 * Low load: 00–05, high load: 06–16 & 21–23, peak load: 17–20 (Danish local time).
 */
export interface TariffSeason {
  low: number;
  high: number;
  peak: number;
}

/** Static/preset grid operator tariff schedule used for full-bill estimates. */
export interface GridTariffPreset {
  id: GridOperatorId;
  name: string;
  area: PriceArea | "BOTH";
  gln?: string;
  winter: TariffSeason;
  summer: TariffSeason;
  monthlySubscriptionDkkExMoms: number;
  /** True when the preset values are an unverified approximation (not sourced per GLN). */
  approximate?: boolean;
  /** Human-readable source / validity note for the preset (e.g. "DatahubPricelist 2026"). */
  sourceNote?: string;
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
  /** Calendar month key in `YYYY-MM` format (Danish local time). */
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
  /** Fixed energy rate (DKK/kWh ekskl. moms) locked at window start, when applicable. */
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
  /** Ratio `weighted / unweighted * 100` (defaults to `100` when `captureRatioValid` is false). */
  captureRatioPct: number;
  /** False when `totalKwh === 0` or `unweightedAvgSpotExMoms <= 0.01`, making the percentage ratio misleading. */
  captureRatioValid?: boolean;
  /** Fixed rate that breaks even with variable (incl. surcharge and subscription delta). */
  breakEvenFixedPriceExMoms: number;
  effectiveVariableRateExMoms: number;
  effectiveFixedRateExMoms: number;
  monthly: MonthlyComparisonRow[];
  diurnal: DiurnalHourRow[];
  seasons: SeasonSplitRow[];
  lockIn6m: LockInWindow[];
  lockIn12m: LockInWindow[];
  warnings: string[];
  /** `"periods"` when historical fixed-price periods priced the fixed side, `"flat"` for one rate. */
  fixedPriceSource?: "periods" | "flat";
  /** Consumption-weighted fixed energy price actually used (ex moms, DKK/kWh, excl. subscription). */
  fixedEffectiveAvgRateExMoms?: number;
  /** Fixed energy rate (DKK/kWh ex moms) at which fixed total == variable total (incl. subscription delta). */
  breakEvenEnergyRateExMoms?: number;
  /** Variable avg price per kWh incl. supplier subscription (ex moms). */
  variableAvgPriceInclSubExMoms?: number;
  /** Variable avg price per kWh excl. supplier subscription (spot + tillæg only, ex moms). */
  variableAvgPriceExclSubExMoms?: number;
  /** Fixed avg price per kWh incl. supplier subscription (ex moms). */
  fixedAvgPriceInclSubExMoms?: number;
  /** Fixed avg price per kWh excl. supplier subscription (ex moms) — same as `fixedEffectiveAvgRateExMoms`. */
  fixedAvgPriceExclSubExMoms?: number;
  /** Months each fixed-price lock segment covers in the headline total (only when `fixedPriceSource === "periods"`). */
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
  /** Time-weighted average spot price (DKK/kWh ex. moms) in this cost-sorted scenario path (or 2022 stress path). */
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
  /** Positive means fixed costs more than expected variable per year. */
  expectedRiskPremiumDkkYrExMoms: number;
  /** `P90 variable - fixed`, clamped to `>= 0`. */
  downsideProtectionDkkYrExMoms: number;
  breakEvenFixedPriceExMoms: number;
  recommendation: "variable" | "fixed" | "neutral";
  recommendationHeadline: string;
  bullets: string[];
  /** Projected kWh-weighted effective capture ratio in % (incl. interday flexibility). */
  projectedCaptureRatioPct?: number;
  /** Empirical interday smart-charging discount/premium in % (negative = cheaper than calendar avg). */
  interdayFlexPct?: number;
  /** Mean unweighted spot price across all 600 simulated paths (DKK/kWh ex. moms). */
  meanSimulatedSpotExMoms?: number;
  /**
   * Verdict aligned with `recommendation` (and therefore `riskProfile`):
   * `"variable"` | `"fixed"` | `"close"` (`"close"` when `recommendation` is `"neutral"` or consumption is zero).
   */
  verdictKind?: "variable" | "fixed" | "close";
  /** Flat fixed energy rate (DKK/kWh ex moms) used for the fixed side of the forecast. */
  fixedRateUsedExMoms?: number;
  /** Fixed energy rate (DKK/kWh ex moms) at which fixed total == mean variable total. */
  breakEvenEnergyRateExMoms?: number;
  /** Expected (mean-path) variable avg price per kWh incl. supplier subscription (ex moms). */
  variableAvgPriceInclSubExMoms?: number;
  /** Expected (mean-path) variable avg price per kWh excl. supplier subscription (ex moms). */
  variableAvgPriceExclSubExMoms?: number;
  /** Fixed avg price per kWh incl. supplier subscription (ex moms). */
  fixedAvgPriceInclSubExMoms?: number;
  /** Fixed avg price per kWh excl. supplier subscription (ex moms). */
  fixedAvgPriceExclSubExMoms?: number;
  /** P10/P50/P90 of the simulated horizon-average (time-weighted) spot price, ex moms. */
  avgSpotQuantilesExMoms?: { p10: number; p50: number; p90: number };
  /** How the 2022 stress scenario was derived. */
  stress2022Basis?: "historical_2022_multiples" | "hypothetical";
  /** Danish warnings from the forecast engine (e.g. zero consumption). */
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
  /** Date column holds interval END timestamps ("Til dato"); intervals are shifted back one step. */
  isEndInterval?: boolean;
  /** Optional auxiliary columns kept through manual mapping (production/export, row type, unit, metering point). */
  productionCol?: number;
  typeCol?: number;
  unitCol?: number;
  meteringPointCol?: number;
  /** Restrict parsing to one metering point (or HA entity) when the file holds several. */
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

/** Built-in synthetic Danish household profile identifiers. */
export type DemoProfileId =
  | "lejlighed"
  | "parcelhus"
  | "elbil_nat"
  | "elbil_aften"
  | "varmepumpe";

/** Metering point summary returned from the Eloverblik proxy endpoint. */
export interface EloverblikMeteringPoint {
  meteringPointId: string;
  priceArea: PriceArea;
  postcode?: string;
  streetName?: string;
  cityName?: string;
  gridOperatorName?: string;
  typeOfMP?: string;
  hasChildren?: boolean;
}

/** Short-lived Eloverblik access token payload returned by the Worker proxy. */
export interface EloverblikTokenResponse {
  accessToken: string;
  expiresAtIso: string;
}

/** Eloverblik consumption time-series payload returned by the Worker proxy. */
export interface EloverblikTimeSeriesResponse {
  meteringPointId: string;
  resolution: Resolution;
  points: ConsumptionPoint[];
  chunksFetched: number;
  fromDate: string;
  toDate: string;
}

/** Electricity products catalog payload from `/api/products`. */
export interface ProductsApiResponse {
  products: ElectricityProduct[];
  benchmarks: ElectricityProduct[];
  source: "stromligning" | "curated_fallback";
  companyCount: number;
  fetchedAtIso: string;
  warning?: string;
  /** Suggested default fixed product (real offer, both price areas) – fall back to benchmark if absent. */
  defaultFixedProductId?: string;
  /** Suggested default fixed product per price area. */
  defaultFixedProductIdByArea?: Partial<Record<PriceArea, string>>;
  /** Products dropped server-side (e.g. implausible prices, not available to new customers). */
  excludedProducts?: CatalogExcludedProduct[];
}

/** A catalog product that was intentionally excluded server-side. */
export interface CatalogExcludedProduct {
  company: string;
  name: string;
  reason: "price_outlier" | "not_available_to_new_customers";
  currentRateDkkExMoms?: number;
}

/** Standardized JSON error shape for all Worker `/api/*` endpoints. */
export interface ApiErrorResponse {
  error: string;
  code?: string;
  status: number;
}
