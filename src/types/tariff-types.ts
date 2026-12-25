/**
 * Grid tariff, Eloverblik proxy, and catalog API types extracted to keep domain modules concise.
 */

import type { ConsumptionPoint, ElectricityProduct, PriceArea, Resolution } from "./domain.ts";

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

/** Supported effective-year schedules for built-in Danish DSO C-tariff presets. */
export type TariffScheduleYear = 2026 | 2027;

/** Inclusive local Danish hour window `[start, end]` (0–23), e.g. `{ start: 3, end: 5 }` for 03:00–06:00. */
export interface TariffHourWindow {
  start: number;
  end: number;
}

/**
 * Seasonal Time-of-Use grid tariff rates (DKK/kWh excluding moms).
 * Standard C-tarif 3.0: low 00–05 (or 03–05 for TREFOR winter 2027+), high 06–16 & 21–23, peak 17–20.
 */
export interface TariffSeason {
  low: number;
  high: number;
  peak: number;
}

/** Static/preset or Eloverblik-synced grid operator tariff schedule used for full-bill estimates. */
export interface GridTariffPreset {
  id: GridOperatorId;
  name: string;
  area: PriceArea | "BOTH";
  gln?: string;
  scheduleYear?: TariffScheduleYear;
  winter: TariffSeason;
  summer: TariffSeason;
  /** Optional override for winter low-load hours (defaults to `{ start: 0, end: 5 }`). */
  winterLowHours?: TariffHourWindow;
  /** Optional override for summer low-load hours (defaults to `{ start: 0, end: 5 }`). */
  summerLowHours?: TariffHourWindow;
  /** Optional exact 24-hour winter DSO tariff array (DK hours 0..23) from Eloverblik charges. */
  winterHourlyRates?: readonly number[];
  /** Optional exact 24-hour summer DSO tariff array (DK hours 0..23) from Eloverblik charges. */
  summerHourlyRates?: readonly number[];
  /** True when derived from live `POST /api/eloverblik/charges` rather than a static year preset. */
  isCustomCharges?: boolean;
  monthlySubscriptionDkkExMoms: number;
  /** True when the preset values are an unverified approximation (not sourced per GLN). */
  approximate?: boolean;
  /** Human-readable source / validity note for the preset (e.g. "DatahubPricelist 2027"). */
  sourceNote?: string;
}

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

/** 1-indexed hourly tariff price point (`position` 1..24) from Eloverblik `getcharges`. */
export interface EloverblikTariffPricePoint {
  position: number;
  price: number;
}

/** Single subscription, tariff, or fee entry returned by Eloverblik `getcharges`. */
export interface EloverblikChargeEntry {
  priceId?: string;
  name?: string;
  description?: string;
  type?: string;
  periodType?: string;
  quantity?: number;
  price?: number;
  prices?: EloverblikTariffPricePoint[];
  transparentInvoicing?: boolean;
  validFromDate?: string;
  validToDate?: string;
  owner?: string;
}

/** Charges grouped by type for one metering point from `POST /api/eloverblik/charges`. */
export interface EloverblikChargeResult {
  meteringPointId: string;
  subscriptions: EloverblikChargeEntry[];
  tariffs: EloverblikChargeEntry[];
  fees: EloverblikChargeEntry[];
}

/** JSON response payload from `POST /api/eloverblik/charges`. */
export interface EloverblikChargesResponse {
  charges: EloverblikChargeResult[];
}

/** Parsed & normalized DSO grid charges applied after an Eloverblik metering-point sync. */
export interface ResolvedEloverblikCharges {
  meteringPointId: string;
  matchedOperatorId: GridOperatorId | null;
  ownerGln?: string;
  operatorLabel: string;
  /** 24-element hourly DSO grid tariff (DKK/kWh ex. moms, DK hours 0..23) when tariffs were found. */
  hourlyRatesExMoms: number[] | null;
  /** Monthly DSO grid subscription (DKK/month ex. moms) when subscriptions were found. */
  monthlySubscriptionDkkExMoms: number | null;
  summaryRatesExMoms: TariffSeason | null;
  /** Ready-to-use `GridTariffPreset` combining synced DataHub tariffs/subscription with safe seasonal fallback. */
  customPreset: GridTariffPreset | null;
  tariffCount: number;
  subscriptionCount: number;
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
