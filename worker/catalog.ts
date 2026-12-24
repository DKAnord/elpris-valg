import type {
  CatalogExcludedProduct,
  ElectricityProduct,
  PriceArea,
  PricePeriod,
  ProductsApiResponse,
} from "../src/types/domain.ts";
import {
  analyzeSubscriptionFees,
  CONSUMER_MAX_BINDING_MONTHS,
  detectIntroMonths,
  dropFixedPriceOutliers,
  extractPriceTermsNote,
  isAvailableToNewCustomers,
  normalizeRegularPriceEntries,
  parseBindingMonths,
  pickDefaultFixedProductId,
} from "./catalog-normalize.ts";
import { BENCHMARK_PRODUCTS, CURATED_PRODUCTS } from "./curated-products.ts";
import { getEdgeCache } from "./dk-date.ts";
import {
  isRecordObject,
  normalizeFeeMonthly,
  readJsonWithByteLimit,
  readString,
  ResponseTooLargeError,
  sanitizeHttpsUrl,
} from "./utils.ts";

const STROMLIGNING_URL = "https://stromligning.dk/api/companies";
const STROMLIGNING_TIMEOUT_MS = 8000;
const CATALOG_MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
const CATALOG_CACHE_MAX_AGE_SECONDS = 43_200; // 12 hours
const CATALOG_CACHE_KEY = "https://cache.elpris-valg.internal/catalog/v5/stromligning";
const MAX_VARIABLE_PRODUCTS = 90;

const PRIORITY_COMPANIES = new Set([
  "andel energi",
  "norlys",
  "ewii",
  "ok",
  "nrgi",
  "vindstød",
  "modstrøm",
  "altid energi",
  "energi fyn",
  "energi viborg",
  "verdo",
  "aura",
  "b.energy",
  "strømtid",
  "karnfull energi",
  "gasel",
  "velkommen",
  "nettopower",
  "kärnfull",
  "kärnfull energi",
  "bornholms energi & forsyning",
]);

export interface FetchCatalogOptions {
  fetchFn?: typeof fetch;
  cache?: Cache | null;
  nowMs?: number;
  timeoutMs?: number;
  executionCtx?: ExecutionContext;
}

export interface ParseCatalogOptions {
  /** Reference time for outlier detection / default selection (defaults to `Date.now()`). */
  nowMs?: number;
}

interface RawPriceItem {
  amountDkkExMoms: number;
  region?: PriceArea;
  fromUtcMs?: number;
  toUtcMs?: number;
  label?: string;
  /** True when this entry is the fixed base energy price (vs. add-ons like Klimatilvalg). */
  isBase: boolean;
}

const FIXED_BASE_LABEL_RE = /fast\s*pris|fastpris/i;
const EXIT_FEE_NAME_RE = /frikøb|opsigelse|udmeld|exit|brud/i;

function roundMoney(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function readPositiveConsumptionLimit(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return Math.round(value);
  }
  return undefined;
}

function parseOptionalIsoMs(value: unknown): number | undefined {
  if (typeof value !== "string" || !value.trim()) {
    return undefined;
  }
  const ms = Date.parse(value.trim());
  return Number.isFinite(ms) ? ms : undefined;
}

function parseRegion(value: unknown): PriceArea | undefined {
  if (value === "DK1" || value === "DK2") {
    return value;
  }
  return undefined;
}

/** Extracts the highest enabled buyout/exit fee (DKK ex. moms) if specified in `product.fees`. */
function parseExitFeeDkkExMoms(product: Record<string, unknown>): number | undefined {
  if (!Array.isArray(product.fees)) {
    return undefined;
  }
  let highest: number | undefined;
  for (const rawFee of product.fees) {
    if (!isRecordObject(rawFee) || rawFee.enabled === false) {
      continue;
    }
    if (rawFee.feeType !== "fee") {
      continue;
    }
    const name = readString(rawFee, "name") ?? "";
    if (!EXIT_FEE_NAME_RE.test(name)) {
      continue;
    }
    const amount = rawFee.amount;
    if (typeof amount === "number" && Number.isFinite(amount) && amount > 0) {
      if (highest === undefined || amount > highest) {
        highest = amount;
      }
    }
  }
  return highest !== undefined ? Math.round(highest * 100) / 100 : undefined;
}

interface SubscriptionInfo {
  /** Regular (post-intro) monthly subscription, never negative. */
  monthly: number;
  introMonthly: number | null;
}

/**
 * Extracts the regular monthly subscription in DKK ex. moms (Strømligning amounts are already ex. moms).
 * Intro-only fees (`toPeriodMonths`) are excluded so time-limited discounts are never treated as permanent.
 */
function parseSubscriptionMonthlyExMoms(
  product: Record<string, unknown>,
  nowMs: number,
): SubscriptionInfo {
  const analysis = analyzeSubscriptionFees(product.fees, nowMs);
  if (analysis.regularMonthly !== null) {
    return { monthly: Math.max(0, analysis.regularMonthly), introMonthly: analysis.introMonthly };
  }
  const fallback = product.subscriptionMonthly;
  if (typeof fallback === "number" && Number.isFinite(fallback) && fallback >= 0) {
    return { monthly: Math.round(fallback * 100) / 100, introMonthly: analysis.introMonthly };
  }
  return { monthly: 0, introMonthly: analysis.introMonthly };
}

/** Extracts the lowest enabled monthly payment fee in DKK ex. moms (e.g. MobilePay 0 -> 0). */
function parsePaymentFeeMonthlyExMoms(product: Record<string, unknown>): number | undefined {
  if (!Array.isArray(product.fees)) {
    return undefined;
  }
  let lowest: number | undefined;
  for (const rawFee of product.fees) {
    if (!isRecordObject(rawFee) || rawFee.enabled === false) {
      continue;
    }
    if (rawFee.feeType !== "payment") {
      continue;
    }
    const monthly = normalizeFeeMonthly(rawFee);
    if (monthly !== null && monthly >= 0) {
      if (lowest === undefined || monthly < lowest) {
        lowest = monthly;
      }
    }
  }
  return lowest !== undefined ? Math.round(lowest * 100) / 100 : undefined;
}

const EXPLICIT_FIXED_TERM_RE =
  /(?:\b(?:6|12|24|36)\s*(?:mdr|mnd|måneder)\b|\b(?:1|2|3)\s*år\b|helårs)/i;
const MONTHLY_RATE_RE = /måned|\b1\s*(?:mdr|mnd)\.?\b|én måned ad gangen|1 måned ad gangen/i;
const QUARTERLY_RATE_RE = /kvartal|årstid|dit-el|tryg strøm|fast strøm/i;

function isQuarterBoundaryUtcMs(ms: number): boolean {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Copenhagen",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hour12: false,
  }).formatToParts(new Date(ms));
  const map: Record<string, string> = {};
  for (const p of parts) {
    map[p.type] = p.value;
  }
  const month = Number(map.month);
  const day = Number(map.day);
  const hour = Number(map.hour) % 24;
  return day === 1 && hour === 0 && (month === 1 || month === 4 || month === 7 || month === 10);
}

function collectBasePriceConditions(
  rawPrices: unknown,
  nowMs: number,
  referenceConsumptionKwh?: number,
): string {
  const entries = normalizeRegularPriceEntries(rawPrices, {
    nowMs,
    referenceConsumptionKwh,
  }).filter((raw) => raw.variable !== true);
  const hasLabelledBase = entries.some((raw) => FIXED_BASE_LABEL_RE.test(readString(raw, "name") ?? ""));
  const chunks: string[] = [];
  for (const raw of entries) {
    const amount = raw.amount;
    const label = readString(raw, "name");
    const isBase = hasLabelledBase
      ? FIXED_BASE_LABEL_RE.test(label ?? "")
      : typeof amount === "number" && Number.isFinite(amount) && amount >= 0.2;
    if (!isBase) {
      continue;
    }
    const cond = readString(raw, "conditions");
    if (cond) {
      chunks.push(cond);
    }
  }
  return chunks.join(" ");
}

function classifyFixedRateLockType(
  name: string,
  description: string | undefined,
  rawPrices: unknown,
  fixedPricePeriods: PricePeriod[],
  bindingMonths: number | null,
  nowMs: number,
  referenceConsumptionKwh?: number,
  fixedPriceKind?: "signup" | "period",
  durationMonths?: number | null,
): "fixed_term" | "quarterly" | "monthly" {
  // Strømligning's explicit kind wins over name/regex heuristics.
  if (fixedPriceKind === "signup") {
    return "fixed_term";
  }
  if (fixedPriceKind === "period") {
    return durationMonths !== null && durationMonths !== undefined && durationMonths <= 1
      ? "monthly"
      : "quarterly";
  }

  const labelText = [name, description].filter(Boolean).join(" ");
  if (EXPLICIT_FIXED_TERM_RE.test(labelText)) {
    return "fixed_term";
  }

  const baseConditions = collectBasePriceConditions(rawPrices, nowMs, referenceConsumptionKwh);
  if (MONTHLY_RATE_RE.test(labelText) || MONTHLY_RATE_RE.test(baseConditions)) {
    return "monthly";
  }

  if (QUARTERLY_RATE_RE.test(labelText)) {
    return "quarterly";
  }

  // Products with no binding and historical boundaries landing on Danish quarter starts (e.g. AURA FastEl)
  // re-price each quarter rather than locking a 6–24 month fixed term.
  if (bindingMonths === null || bindingMonths === 0) {
    const hasQuarterBoundary = fixedPricePeriods.some(
      (p) =>
        (p.fromUtcMs !== undefined && isQuarterBoundaryUtcMs(p.fromUtcMs)) ||
        (p.toUtcMs !== undefined && isQuarterBoundaryUtcMs(p.toUtcMs)),
    );
    if (fixedPricePeriods.length >= 2 && hasQuarterBoundary) {
      return "quarterly";
    }
  }

  return "fixed_term";
}

function extractEnabledFixedPrices(
  rawPrices: unknown,
  nowMs: number,
  referenceConsumptionKwh?: number,
): RawPriceItem[] {
  const entries = normalizeRegularPriceEntries(rawPrices, {
    nowMs,
    referenceConsumptionKwh,
  });
  const items: Array<Omit<RawPriceItem, "isBase">> = [];
  for (const raw of entries) {
    if (raw.variable === true) {
      continue;
    }
    const amount = raw.amount;
    if (typeof amount !== "number" || !Number.isFinite(amount)) {
      continue;
    }
    items.push({
      amountDkkExMoms: roundMoney(amount),
      region: parseRegion(raw.region),
      fromUtcMs: parseOptionalIsoMs(raw.fromDate),
      toUtcMs: parseOptionalIsoMs(raw.toDate),
      label: readString(raw, "name"),
    });
  }
  // Base detection: Strømligning labels the energy price "Fast pris" (also "Fast pris DK1").
  // Only fall back to the legacy amount heuristic when no entry carries such a label.
  const hasLabelledBase = items.some((item) => item.label && FIXED_BASE_LABEL_RE.test(item.label));
  return items.map((item) => ({
    ...item,
    isBase: hasLabelledBase
      ? Boolean(item.label && FIXED_BASE_LABEL_RE.test(item.label))
      : item.amountDkkExMoms >= 0.2,
  }));
}

function isFixedBaseEntry(item: RawPriceItem): boolean {
  return item.isBase;
}

/**
 * Collapses overlapping price entries (e.g. `"Tillæg til spotpris"` + `"Handelsomkostning"`,
 * or fixed `"Fast pris"` + `"Oprindelsesgaranti"`/`"Klimatilvalg"`) into non-overlapping
 * `[fromUtcMs, toUtcMs)` summed segments. When `requireBase` is true, add-on-only windows
 * without an active fixed base price are skipped.
 */
function collapsePriceTimeline(
  items: RawPriceItem[],
  region?: PriceArea,
  requireBase = false,
): PricePeriod[] {
  if (items.length === 0) {
    return [];
  }

  const boundaries = new Set<number>();
  for (const item of items) {
    if (item.fromUtcMs !== undefined) boundaries.add(item.fromUtcMs);
    if (item.toUtcMs !== undefined) boundaries.add(item.toUtcMs);
  }
  const sorted = Array.from(boundaries).sort((a, b) => a - b);

  // Build open/bounded segments: (-inf, b0), [b0, b1), ..., [bLast, +inf)
  const rawSegments: PricePeriod[] = [];
  const segmentBounds: Array<{ from?: number; to?: number }> = [];
  if (sorted.length === 0) {
    segmentBounds.push({});
  } else {
    segmentBounds.push({ to: sorted[0] });
    for (let i = 0; i < sorted.length - 1; i += 1) {
      segmentBounds.push({ from: sorted[i], to: sorted[i + 1] });
    }
    segmentBounds.push({ from: sorted[sorted.length - 1] });
  }

  for (const seg of segmentBounds) {
    const probeMs =
      seg.from !== undefined && seg.to !== undefined
        ? (seg.from + seg.to) / 2
        : seg.from !== undefined
          ? seg.from + 1
          : seg.to !== undefined
            ? seg.to - 1
            : 0;

    let sum = 0;
    let activeCount = 0;
    let hasBase = false;
    const labels: string[] = [];

    for (const item of items) {
      const startsOk = item.fromUtcMs === undefined || probeMs >= item.fromUtcMs;
      const endsOk = item.toUtcMs === undefined || probeMs < item.toUtcMs;
      if (startsOk && endsOk) {
        sum += item.amountDkkExMoms;
        activeCount += 1;
        if (isFixedBaseEntry(item)) {
          hasBase = true;
        }
        if (item.label && !labels.includes(item.label)) {
          labels.push(item.label);
        }
      }
    }

    if (activeCount === 0 || (requireBase && !hasBase)) {
      continue;
    }

    rawSegments.push({
      amountDkkExMoms: roundMoney(sum),
      region,
      fromUtcMs: seg.from,
      toUtcMs: seg.to,
      label: labels.length > 0 ? labels.join(" + ") : undefined,
    });
  }

  // Merge adjacent segments with identical amounts and labels to keep payload compact.
  const merged: PricePeriod[] = [];
  for (const seg of rawSegments) {
    const prev = merged[merged.length - 1];
    if (
      prev &&
      prev.amountDkkExMoms === seg.amountDkkExMoms &&
      prev.label === seg.label &&
      prev.toUtcMs === seg.fromUtcMs
    ) {
      prev.toUtcMs = seg.toUtcMs;
    } else {
      merged.push({ ...seg });
    }
  }
  return merged;
}

function collapseRegionalOrGlobal(rawItems: RawPriceItem[], requireBase: boolean): PricePeriod[] {
  const hasRegionSpecific = rawItems.some((item) => item.region !== undefined);
  if (!hasRegionSpecific) {
    return collapsePriceTimeline(rawItems, undefined, requireBase);
  }

  const dk1 = collapsePriceTimeline(
    rawItems.filter((item) => item.region === undefined || item.region === "DK1"),
    "DK1",
    requireBase,
  );
  const dk2 = collapsePriceTimeline(
    rawItems.filter((item) => item.region === undefined || item.region === "DK2"),
    "DK2",
    requireBase,
  );

  // If DK1 and DK2 ended up identical, collapse back to global entries.
  const sameLength = dk1.length === dk2.length;
  const allEqual =
    sameLength &&
    dk1.every(
      (p, i) =>
        p.amountDkkExMoms === dk2[i].amountDkkExMoms &&
        p.fromUtcMs === dk2[i].fromUtcMs &&
        p.toUtcMs === dk2[i].toUtcMs,
    );
  if (allEqual) {
    return dk1.map(({ region: _r, ...rest }) => rest);
  }

  return [...dk1, ...dk2];
}

function buildVariableSurchargePeriods(
  product: Record<string, unknown>,
  nowMs: number,
  referenceConsumptionKwh?: number,
): PricePeriod[] {
  const rawItems = extractEnabledFixedPrices(product.prices, nowMs, referenceConsumptionKwh);
  if (rawItems.length === 0) {
    const fallback = product.consumptionSurcharge;
    if (typeof fallback === "number" && Number.isFinite(fallback)) {
      return [{ amountDkkExMoms: roundMoney(fallback), label: "Tillæg til spotpris" }];
    }
    return [{ amountDkkExMoms: 0 }];
  }

  return collapseRegionalOrGlobal(rawItems, false);
}

function buildFixedPeriods(
  product: Record<string, unknown>,
  nowMs: number,
  referenceConsumptionKwh?: number,
): PricePeriod[] {
  const rawItems = extractEnabledFixedPrices(product.prices, nowMs, referenceConsumptionKwh);
  if (rawItems.length > 0) {
    const collapsed = collapseRegionalOrGlobal(rawItems, true);
    if (collapsed.length > 0) {
      return collapsed;
    }
    return collapseRegionalOrGlobal(rawItems, false);
  }

  const fallback = product.fixedPrice;
  if (typeof fallback === "number" && Number.isFinite(fallback) && fallback > 0) {
    return [{ amountDkkExMoms: roundMoney(fallback), label: "Fast pris" }];
  }
  return [];
}

/** Parses the live Strømligning `/api/companies` payload into normalized `ElectricityProduct[]`. */
export function parseStromligningCompanies(
  rawPayload: unknown,
  options: ParseCatalogOptions = {},
): {
  products: ElectricityProduct[];
  companyCount: number;
  excludedProducts: CatalogExcludedProduct[];
  defaultFixedProductId?: string;
  defaultFixedProductIdByArea: Partial<Record<PriceArea, string>>;
} {
  const nowMs = options.nowMs ?? Date.now();
  const excludedProducts: CatalogExcludedProduct[] = [];
  if (!Array.isArray(rawPayload)) {
    throw new Error("Strømligning response is not an array");
  }

  const companyCount = rawPayload.length;
  const fixedProducts: ElectricityProduct[] = [];
  const variableCandidates: Array<{ product: ElectricityProduct; rank: number }> = [];
  const seenKeys = new Set<string>();

  for (const rawCompany of rawPayload) {
    if (!isRecordObject(rawCompany)) {
      continue;
    }
    const companyName = readString(rawCompany, "name");
    if (!companyName || !Array.isArray(rawCompany.products)) {
      continue;
    }
    const companyLink = sanitizeHttpsUrl(rawCompany.link);
    const isVerified = rawCompany.verified === true;
    const isPriority = PRIORITY_COMPANIES.has(companyName.toLowerCase());

    for (const rawProduct of rawCompany.products) {
      if (!isRecordObject(rawProduct)) {
        continue;
      }
      if (rawProduct.enabled === false || rawProduct.custom === true) {
        continue;
      }
      const productType = rawProduct.productType;
      if (productType !== "variable" && productType !== "fixed") {
        continue;
      }
      const name = readString(rawProduct, "name");
      if (!name) {
        continue;
      }
      if (!isAvailableToNewCustomers(rawProduct)) {
        excludedProducts.push({ company: companyName, name, reason: "not_available_to_new_customers" });
        continue;
      }
      const dedupeKey = `${companyName.toLowerCase()}::${name.toLowerCase()}::${productType}`;
      if (seenKeys.has(dedupeKey)) {
        continue;
      }

      const rawId = readString(rawProduct, "id") ?? readString(rawProduct, "_id");
      const slugBase = `${companyName}_${rawId ?? name}`
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "");
      const id = `sl_${slugBase}`;

      const subscription = parseSubscriptionMonthlyExMoms(rawProduct, nowMs);
      const subscriptionMonthlyDkkExMoms = subscription.monthly;
      const introMonths = detectIntroMonths(rawProduct);
      const isIntro = rawProduct.introductoryOffer === true || introMonths !== null;
      const introFields: Partial<ElectricityProduct> = isIntro
        ? {
            isIntro: true,
            introMonths,
            regularSubscriptionDkkMonth: subscriptionMonthlyDkkExMoms,
            introSubscriptionDkkMonth: subscription.introMonthly,
          }
        : {};
      const paymentFeeMonthlyDkkExMoms = parsePaymentFeeMonthlyExMoms(rawProduct);
      const rawPaymentConditions = readString(rawProduct, "paymentConditions");
      const priceTermsNote = extractPriceTermsNote(rawProduct.prices, nowMs);
      const paymentConditions =
        rawPaymentConditions && priceTermsNote
          ? `${rawPaymentConditions} · ${priceTermsNote}`
          : (rawPaymentConditions ?? priceTermsNote);
      const description = readString(rawProduct, "description");
      const bindingMonths = parseBindingMonths(rawProduct.bindingPeriod);
      const bindingFields: Partial<ElectricityProduct> =
        bindingMonths !== null && bindingMonths > CONSUMER_MAX_BINDING_MONTHS
          ? { bindingExceedsConsumerLimit: true }
          : {};
      const exitFeeDkk = parseExitFeeDkkExMoms(rawProduct);
      const minConsumptionKwh = readPositiveConsumptionLimit(rawProduct.minConsumption);
      const maxConsumptionKwh = readPositiveConsumptionLimit(rawProduct.maxConsumption);
      const isUnverified = rawProduct.unverified === true || rawCompany.verified === false;
      const metaFields: Partial<ElectricityProduct> = {
        ...(companyLink ? { companyLink } : {}),
        ...(isUnverified ? { unverified: true } : {}),
        ...(exitFeeDkk !== undefined ? { exitFeeDkk } : {}),
        ...(minConsumptionKwh !== undefined ? { minConsumptionKwh } : {}),
        ...(maxConsumptionKwh !== undefined ? { maxConsumptionKwh } : {}),
      };
      const rawKind = rawProduct.fixedPriceKind;
      const fixedPriceKind = rawKind === "signup" || rawKind === "period" ? rawKind : undefined;
      const rawDuration = rawProduct.durationMonths;
      const fixedTermMonths =
        typeof rawDuration === "number" && Number.isFinite(rawDuration) && rawDuration > 0
          ? Math.round(rawDuration)
          : null;
      const link = sanitizeHttpsUrl(rawProduct.link) ?? companyLink;
      const updatedAtIso = readString(rawProduct, "updated");

      if (productType === "fixed") {
        const fixedPricePeriods = buildFixedPeriods(rawProduct, nowMs, minConsumptionKwh);
        if (fixedPricePeriods.length === 0) {
          continue;
        }
        const rateLockType = classifyFixedRateLockType(
          name,
          description,
          rawProduct.prices,
          fixedPricePeriods,
          bindingMonths,
          nowMs,
          minConsumptionKwh,
          fixedPriceKind,
          fixedTermMonths,
        );
        seenKeys.add(dedupeKey);
        fixedProducts.push({
          id,
          company: companyName,
          name,
          productType: "fixed",
          subscriptionMonthlyDkkExMoms,
          surchargePeriods: [],
          fixedPricePeriods,
          bindingMonths,
          link,
          updatedAtIso,
          source: "stromligning",
          rateLockType,
          paymentConditions,
          paymentFeeMonthlyDkkExMoms,
          ...(fixedPriceKind ? { fixedPriceKind } : {}),
          ...(fixedTermMonths !== null ? { fixedTermMonths } : {}),
          ...introFields,
          ...bindingFields,
          ...metaFields,
        });
      } else {
        const surchargePeriods = buildVariableSurchargePeriods(rawProduct, nowMs, minConsumptionKwh);
        seenKeys.add(dedupeKey);
        const rank = (isPriority ? 2 : 0) + (isVerified ? 1 : 0);
        variableCandidates.push({
          product: {
            id,
            company: companyName,
            name,
            productType: "variable",
            subscriptionMonthlyDkkExMoms,
            surchargePeriods,
            fixedPricePeriods: [],
            bindingMonths,
            link,
            updatedAtIso,
            source: "stromligning",
            paymentConditions,
            paymentFeeMonthlyDkkExMoms,
            ...introFields,
            ...bindingFields,
            ...metaFields,
          },
          rank,
        });
      }
    }
  }

  // Drop implausible fixed offers (e.g. deterrent list prices far above the market median).
  const outlierResult = dropFixedPriceOutliers(fixedProducts, nowMs);
  excludedProducts.push(...outlierResult.excluded);
  const keptFixed = [...outlierResult.kept];
  fixedProducts.length = 0;
  fixedProducts.push(...keptFixed);

  // Sort fixed products so products with rich historical periods and major suppliers come first.
  fixedProducts.sort((a, b) => {
    const aHist = a.fixedPricePeriods.length >= 2 ? 1 : 0;
    const bHist = b.fixedPricePeriods.length >= 2 ? 1 : 0;
    if (aHist !== bHist) return bHist - aHist;
    const aPri = PRIORITY_COMPANIES.has(a.company.toLowerCase()) ? 1 : 0;
    const bPri = PRIORITY_COMPANIES.has(b.company.toLowerCase()) ? 1 : 0;
    if (aPri !== bPri) return bPri - aPri;
    if (a.fixedPricePeriods.length !== b.fixedPricePeriods.length) {
      return b.fixedPricePeriods.length - a.fixedPricePeriods.length;
    }
    return `${a.company} ${a.name}`.localeCompare(`${b.company} ${b.name}`, "da");
  });

  // Sort variable products and pick up to 2 per company first so every priority supplier
  // (including later-alphabet names like NRGi, OK, Vindstød) is represented.
  variableCandidates.sort((a, b) => {
    if (a.rank !== b.rank) return b.rank - a.rank;
    const aSub = a.product.subscriptionMonthlyDkkExMoms;
    const bSub = b.product.subscriptionMonthlyDkkExMoms;
    if (aSub !== bSub) return aSub - bSub;
    return `${a.product.company} ${a.product.name}`.localeCompare(
      `${b.product.company} ${b.product.name}`,
      "da",
    );
  });

  const variableProducts: ElectricityProduct[] = [];
  const perCompanyCount = new Map<string, number>();
  const overflow: ElectricityProduct[] = [];
  for (const entry of variableCandidates) {
    const key = entry.product.company.toLowerCase();
    const count = perCompanyCount.get(key) ?? 0;
    if (count < 2 && variableProducts.length < MAX_VARIABLE_PRODUCTS) {
      variableProducts.push(entry.product);
      perCompanyCount.set(key, count + 1);
    } else {
      overflow.push(entry.product);
    }
  }
  for (const extra of overflow) {
    if (variableProducts.length >= MAX_VARIABLE_PRODUCTS) break;
    variableProducts.push(extra);
  }

  const defaultFixedProductId = pickDefaultFixedProductId(fixedProducts, nowMs, PRIORITY_COMPANIES);
  const defaultFixedProductIdByArea: Partial<Record<PriceArea, string>> = {};
  for (const area of ["DK1", "DK2"] as const) {
    const id = pickDefaultFixedProductId(fixedProducts, nowMs, PRIORITY_COMPANIES, area);
    if (id) defaultFixedProductIdByArea[area] = id;
  }
  // Put the default first among fixed products so legacy "first fixed product" UIs pick it too.
  if (defaultFixedProductId) {
    const idx = fixedProducts.findIndex((p) => p.id === defaultFixedProductId);
    if (idx > 0) fixedProducts.unshift(...fixedProducts.splice(idx, 1));
  }

  return {
    products: [...variableProducts, ...fixedProducts],
    companyCount,
    excludedProducts,
    defaultFixedProductId,
    defaultFixedProductIdByArea,
  };
}

function curatedDefaults(
  nowMs: number,
): Pick<ProductsApiResponse, "defaultFixedProductId" | "defaultFixedProductIdByArea"> {
  const priority = new Set<string>(PRIORITY_COMPANIES);
  const byArea: Partial<Record<PriceArea, string>> = {};
  for (const area of ["DK1", "DK2"] as const) {
    const id = pickDefaultFixedProductId(CURATED_PRODUCTS, nowMs, priority, area);
    if (id) byArea[area] = id;
  }
  return {
    defaultFixedProductId: pickDefaultFixedProductId(CURATED_PRODUCTS, nowMs, priority),
    defaultFixedProductIdByArea: byArea,
  };
}

/** Fetches Strømligning catalog with 12h edge caching and automatic curated fallback. */
export async function fetchProductsCatalog(
  options: FetchCatalogOptions = {},
): Promise<ProductsApiResponse> {
  const fetchFn = options.fetchFn ?? fetch;
  const nowMs = options.nowMs ?? Date.now();
  const timeoutMs = options.timeoutMs ?? STROMLIGNING_TIMEOUT_MS;
  const cache = options.cache !== undefined ? options.cache : getEdgeCache();
  const cacheReq = new Request(CATALOG_CACHE_KEY, { method: "GET" });

  if (cache) {
    try {
      const cached = await cache.match(cacheReq);
      if (cached) {
        const parsed: unknown = await cached.json();
        if (
          isRecordObject(parsed) &&
          Array.isArray(parsed.products) &&
          typeof parsed.companyCount === "number" &&
          typeof parsed.fetchedAtIso === "string"
        ) {
          return {
            products: parsed.products as ElectricityProduct[],
            benchmarks: BENCHMARK_PRODUCTS,
            source: "stromligning",
            companyCount: parsed.companyCount,
            fetchedAtIso: parsed.fetchedAtIso,
            ...(typeof parsed.defaultFixedProductId === "string"
              ? { defaultFixedProductId: parsed.defaultFixedProductId }
              : {}),
            ...(isRecordObject(parsed.defaultFixedProductIdByArea)
              ? {
                  defaultFixedProductIdByArea:
                    parsed.defaultFixedProductIdByArea as ProductsApiResponse["defaultFixedProductIdByArea"],
                }
              : {}),
            ...(Array.isArray(parsed.excludedProducts)
              ? { excludedProducts: parsed.excludedProducts as CatalogExcludedProduct[] }
              : {}),
          };
        }
      }
    } catch {
      // Ignore cache read failures and fetch upstream.
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, timeoutMs);

  try {
    const response = await fetchFn(STROMLIGNING_URL, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new Error(`HTTP ${response.status}`);
    }
    let rawJson: unknown;
    try {
      rawJson = await readJsonWithByteLimit(response, CATALOG_MAX_RESPONSE_BYTES);
    } catch (err) {
      if (err instanceof ResponseTooLargeError) {
        throw err;
      }
      throw new Error("Invalid catalog JSON");
    }
    const {
      products,
      companyCount,
      excludedProducts,
      defaultFixedProductId,
      defaultFixedProductIdByArea,
    } = parseStromligningCompanies(rawJson, { nowMs });
    if (products.length === 0) {
      throw new Error("Empty catalog");
    }

    const fetchedAtIso = new Date(nowMs).toISOString();
    const result: ProductsApiResponse = {
      products,
      benchmarks: BENCHMARK_PRODUCTS,
      source: "stromligning",
      companyCount,
      fetchedAtIso,
      ...(defaultFixedProductId ? { defaultFixedProductId } : {}),
      defaultFixedProductIdByArea,
      excludedProducts,
    };

    if (cache) {
      const cacheResponse = new Response(
        JSON.stringify({
          products,
          companyCount,
          fetchedAtIso,
          defaultFixedProductId,
          defaultFixedProductIdByArea,
          excludedProducts,
        }),
        {
          headers: {
            "content-type": "application/json; charset=utf-8",
            "cache-control": `public, max-age=${CATALOG_CACHE_MAX_AGE_SECONDS}`,
          },
        },
      );
      const writePromise = cache.put(cacheReq, cacheResponse).catch(() => {
        // Ignore transient edge cache write errors.
      });
      if (options.executionCtx) {
        options.executionCtx.waitUntil(writePromise);
      } else {
        await writePromise;
      }
    }

    return result;
  } catch {
    const curatedCompanies = new Set(CURATED_PRODUCTS.map((p) => p.company)).size;
    return {
      products: CURATED_PRODUCTS,
      benchmarks: BENCHMARK_PRODUCTS,
      source: "curated_fallback",
      companyCount: curatedCompanies,
      fetchedAtIso: new Date(nowMs).toISOString(),
      ...curatedDefaults(nowMs),
      warning:
        "Kunne ikke hente opdaterede elprodukter fra Strømligning lige nu. Viser kuraterede referenceprodukter.",
    };
  } finally {
    clearTimeout(timer);
  }
}
