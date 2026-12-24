import { useEffect, useState } from "react";
import type {
  ApiErrorResponse,
  ConsumptionDataset,
  ElectricityProduct,
  FixedContractConfig,
  PriceArea,
  ProductsApiResponse,
  SpotPriceSeries,
  VariableContractConfig,
} from "../types/domain";
import { latestPeriodAmount } from "../components/uiHelpers";

export const ELOVERBLIK_SESSION_KEY = "elpris-valg.eloverblik-session";
export const MS_PER_DAY = 86_400_000;
export const DEFAULT_ANNUAL_KWH = 4_500;

export interface EloverblikSession {
  accessToken: string;
  expiresAtIso: string;
}

export function isSessionExpired(session: EloverblikSession | null): boolean {
  if (!session) return true;
  const exp = Date.parse(session.expiresAtIso);
  return !Number.isFinite(exp) || exp <= Date.now() + 60_000;
}

export function readStoredSession(): EloverblikSession | null {
  try {
    const raw = sessionStorage.getItem(ELOVERBLIK_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<EloverblikSession>;
    if (
      typeof parsed.accessToken !== "string" ||
      typeof parsed.expiresAtIso !== "string"
    ) {
      return null;
    }
    const candidate: EloverblikSession = {
      accessToken: parsed.accessToken,
      expiresAtIso: parsed.expiresAtIso,
    };
    if (isSessionExpired(candidate)) {
      sessionStorage.removeItem(ELOVERBLIK_SESSION_KEY);
      return null;
    }
    return candidate;
  } catch {
    return null;
  }
}

export function writeStoredSession(session: EloverblikSession | null): void {
  try {
    if (!session) {
      sessionStorage.removeItem(ELOVERBLIK_SESSION_KEY);
    } else {
      sessionStorage.setItem(ELOVERBLIK_SESSION_KEY, JSON.stringify(session));
    }
  } catch {
    // Ignore storage quota/privacy mode failures cleanly
  }
}

/** Error carrying HTTP status + API error code so callers can react (e.g. clear dead tokens on 401). */
export class ApiRequestError extends Error {
  readonly status: number;
  readonly code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "ApiRequestError";
    this.status = status;
    this.code = code;
  }
}

export async function readApiErrorDetail(
  res: Response,
  fallback: string,
): Promise<ApiRequestError> {
  let code: string | undefined;
  try {
    const data = (await res.json()) as Partial<ApiErrorResponse>;
    if (typeof data.code === "string") code = data.code;
    if (typeof data.error === "string" && data.error.trim().length > 0) {
      return new ApiRequestError(data.error, res.status, code);
    }
  } catch {
    // Fallback below
  }
  return new ApiRequestError(`${fallback} (HTTP ${res.status}).`, res.status, code);
}

export async function readApiError(res: Response, fallback: string): Promise<string> {
  return (await readApiErrorDetail(res, fallback)).message;
}

export function isUnauthorizedError(err: unknown): boolean {
  return (
    err instanceof ApiRequestError &&
    (err.status === 401 || err.code === "ELOVERBLIK_UNAUTHORIZED")
  );
}

export function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === "AbortError";
}

/**
 * Delay propagation of rapidly changing inputs (typing, slider drags) before heavy recomputation.
 * When `resetKey` changes (e.g. price area switch) the latest value is used immediately, so a
 * new area is never computed with the previous area's contract prices.
 */
export function useDebouncedValue<T>(value: T, delayMs: number, resetKey: unknown): T {
  const [debounced, setDebounced] = useState<T>(value);
  const [lastKey, setLastKey] = useState<unknown>(resetKey);
  if (!Object.is(lastKey, resetKey)) {
    // Derived-state update during render: React re-renders immediately with the fresh value.
    setLastKey(resetKey);
    setDebounced(value);
  }
  useEffect(() => {
    if (Object.is(value, debounced)) return;
    const handle = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(handle);
  }, [value, debounced, delayMs]);
  return Object.is(lastKey, resetKey) ? debounced : value;
}

export const RECOMPUTE_DEBOUNCE_MS = 150;

/**
 * Subscription to use in the comparison for a catalog product. Intro discounts are ignored
 * (the engine has no time-varying subscription): use the regular post-intro subscription
 * when the catalog knows it, and never allow negative subscriptions.
 */
export function effectiveProductSubscriptionExMoms(product: ElectricityProduct): number {
  const regular = product.regularSubscriptionDkkMonth;
  const base =
    product.isIntro && typeof regular === "number" && Number.isFinite(regular)
      ? regular
      : product.subscriptionMonthlyDkkExMoms;
  return Math.max(0, Number.isFinite(base) ? base : 0);
}

/** Whether a product is an intro/teaser offer (catalog flag, or negative subscription heuristic). */
export function isIntroProduct(product: ElectricityProduct | undefined | null): boolean {
  if (!product) return false;
  return product.isIntro === true || product.subscriptionMonthlyDkkExMoms < 0;
}

export function isRealFixedProductForArea(product: ElectricityProduct, area: PriceArea): boolean {
  if (product.productType !== "fixed") return false;
  if (product.rateLockType !== "fixed_term") return false;
  if (isIntroProduct(product)) return false;
  if (product.fixedPricePeriods.length === 0) return false;
  return product.fixedPricePeriods.some((p) => !p.region || p.region === area);
}

export function estimateAnnualKwh(dataset: ConsumptionDataset | null): number {
  if (!dataset || dataset.points.length === 0) return DEFAULT_ANNUAL_KWH;
  const spanDays = Math.max(1, (dataset.toUtcMs - dataset.fromUtcMs) / MS_PER_DAY);
  let sum = 0;
  for (const pt of dataset.points) {
    if (Number.isFinite(pt.kwh) && pt.kwh > 0) sum += pt.kwh;
  }
  if (sum <= 0) return DEFAULT_ANNUAL_KWH;
  const annualized = sum * (365 / spanDays);
  return Math.max(500, Math.min(100_000, annualized));
}

export function isProductEligibleForKwh(
  product: ElectricityProduct,
  annualKwh: number,
): boolean {
  if (
    typeof product.minConsumptionKwh === "number" &&
    Number.isFinite(product.minConsumptionKwh) &&
    annualKwh < product.minConsumptionKwh
  ) {
    return false;
  }
  if (
    typeof product.maxConsumptionKwh === "number" &&
    Number.isFinite(product.maxConsumptionKwh) &&
    annualKwh > product.maxConsumptionKwh
  ) {
    return false;
  }
  return true;
}

export function computeAnnualFixedCostExMoms(
  product: ElectricityProduct,
  area: PriceArea,
  annualKwh = DEFAULT_ANNUAL_KWH,
): number {
  const rate = latestPeriodAmount(product.fixedPricePeriods, area, Number.POSITIVE_INFINITY);
  if (!Number.isFinite(rate)) return Number.POSITIVE_INFINITY;
  return rate * annualKwh + 12 * effectiveProductSubscriptionExMoms(product);
}

/**
 * Cheapest genuine fixed-term (price-locked) product for an area, ranked by total annual
 * energy + subscription cost at `annualKwh` and preferring products matching any consumption limits.
 */
export function pickCheapestRealFixed(
  products: ElectricityProduct[],
  area: PriceArea,
  annualKwh = DEFAULT_ANNUAL_KWH,
): ElectricityProduct | null {
  const candidates = products.filter((p) => isRealFixedProductForArea(p, area));
  if (candidates.length === 0) return null;
  const eligible = candidates.filter((p) => isProductEligibleForKwh(p, annualKwh));
  const pool = eligible.length > 0 ? eligible : candidates;
  return [...pool].sort((a, b) => {
    const aTotal = computeAnnualFixedCostExMoms(a, area, annualKwh);
    const bTotal = computeAnnualFixedCostExMoms(b, area, annualKwh);
    if (Math.abs(aTotal - bTotal) > 1e-6) return aTotal - bTotal;
    const aRate = latestPeriodAmount(a.fixedPricePeriods, area, Number.POSITIVE_INFINITY);
    const bRate = latestPeriodAmount(b.fixedPricePeriods, area, Number.POSITIVE_INFINITY);
    return aRate - bRate;
  })[0];
}

export function countAreaPeriods(product: ElectricityProduct, area: PriceArea): number {
  const matched = product.fixedPricePeriods.filter((p) => !p.region || p.region === area);
  return matched.length > 0 ? matched.length : product.fixedPricePeriods.length;
}

/** Build a fixed-contract config from a catalog product (real product or benchmark). */
export function buildFixedContractFromProduct(
  product: ElectricityProduct,
  area: PriceArea,
  isBenchmark: boolean,
): FixedContractConfig {
  return {
    mode: "product",
    productId: product.id,
    product,
    fixedPriceDkkExMoms: latestPeriodAmount(product.fixedPricePeriods, area, 0.88),
    subscriptionMonthlyDkkExMoms: effectiveProductSubscriptionExMoms(product),
    label: isBenchmark || product.isEstimate
      ? `${product.name} (estimat)`
      : `${product.company} – ${product.name}`,
    useHistoricalPeriods: countAreaPeriods(product, area) > 1,
  };
}

/** Default fixed side: a real fixed-term product when available, else the market benchmark (estimate). */
export function pickDefaultFixedContract(
  data: ProductsApiResponse,
  area: PriceArea,
  annualKwh = DEFAULT_ANNUAL_KWH,
): FixedContractConfig | null {
  // Catalog-suggested default (per area first), as long as it is a usable non-intro fixed offer
  const suggestedIds = [data.defaultFixedProductIdByArea?.[area], data.defaultFixedProductId];
  for (const id of suggestedIds) {
    if (!id) continue;
    const preferred = data.products.find(
      (p) =>
        p.id === id &&
        p.productType === "fixed" &&
        !isIntroProduct(p) &&
        isProductEligibleForKwh(p, annualKwh) &&
        p.fixedPricePeriods.some((pp) => !pp.region || pp.region === area),
    );
    if (preferred) return buildFixedContractFromProduct(preferred, area, false);
  }
  const real = pickCheapestRealFixed(data.products, area, annualKwh);
  if (real) return buildFixedContractFromProduct(real, area, false);
  const bench = pickBenchmarkForArea(data.benchmarks, area);
  if (bench) return buildFixedContractFromProduct(bench, area, true);
  return null;
}

export function buildDefaultVariableContract(): VariableContractConfig {
  return {
    mode: "custom",
    // 8,0 øre/kWh inkl. moms = 0,064 kr./kWh ekskl. moms
    surchargeDkkExMoms: 0.064,
    // 29,0 kr./md. inkl. moms = 23,2 kr./md. ekskl. moms
    subscriptionMonthlyDkkExMoms: 23.2,
    label: "Typisk variabel aftale",
  };
}

export function buildDefaultFixedContract(): FixedContractConfig {
  return {
    mode: "custom",
    // 110,0 øre/kWh inkl. moms = 0,88 kr./kWh ekskl. moms
    fixedPriceDkkExMoms: 0.88,
    // 29,0 kr./md. inkl. moms = 23,2 kr./md. ekskl. moms
    subscriptionMonthlyDkkExMoms: 23.2,
    label: "Typisk fastpris",
    useHistoricalPeriods: true,
  };
}

export function pickBenchmarkForArea(
  benchmarks: ElectricityProduct[],
  area: PriceArea,
): ElectricityProduct | undefined {
  if (!benchmarks.length) return undefined;
  const preferred = benchmarks.find((b) =>
    b.fixedPricePeriods.some((p) => p.region === area),
  );
  return preferred ?? benchmarks[0];
}

export function computeTrailingSpotAvg(
  series: SpotPriceSeries | null,
  windowDays?: number,
): number {
  if (!series || series.points.length === 0) return 0.62;
  const cutoff = windowDays !== undefined ? series.toUtcMs - windowDays * MS_PER_DAY : -Infinity;
  let sum = 0;
  let count = 0;
  for (const [ts, price] of series.points) {
    if (ts >= cutoff && Number.isFinite(price)) {
      sum += price;
      count += 1;
    }
  }
  if (count === 0 && windowDays !== undefined) {
    for (const [, price] of series.points) {
      if (Number.isFinite(price)) {
        sum += price;
        count += 1;
      }
    }
  }
  if (count === 0) return 0.62;
  return Math.max(0.2, Math.min(2.0, sum / count));
}
