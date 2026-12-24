import type {
  CatalogExcludedProduct,
  ElectricityProduct,
  PriceArea,
  PricePeriod,
} from "../src/types/domain.ts";
import { isRecordObject, normalizeFeeMonthly } from "./utils.ts";

/**
 * Helpers that normalize raw Strømligning `/api/companies` product entries before they are
 * collapsed into `ElectricityProduct` price timelines.
 *
 * Verified against the live payload (2026-12-23): amounts are DKK/kWh ex. moms (e.g. NRGi Kvartal
 * 1.30592 ex = 163.24 øre inkl. moms), intro/campaign discounts are modelled with
 * `toPeriodMonths` (intro) / `fromPeriodMonths` (regular) on fees and prices, consumption tiers via
 * `fromConsumption`/`toConsumption`, and time-of-day surcharges via `fromHour`/`toHour`.
 */

/** Danish consumers may be bound for at most 6 months (forbrugeraftaleloven § 28). */
export const CONSUMER_MAX_BINDING_MONTHS = 6;

/** A fixed offer is treated as implausible when its current rate exceeds this multiple of the median. */
export const FIXED_OUTLIER_HIGH_FACTOR = 1.75;
/** ...or falls below this fraction of the median (likely unit/parse error). */
export const FIXED_OUTLIER_LOW_FACTOR = 0.4;
/** The outlier guard needs a minimum sample to compute a meaningful median. */
export const FIXED_OUTLIER_MIN_SAMPLE = 4;

type RawRecord = Record<string, unknown>;

function readPositiveInt(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : null;
}

function readPositiveConsumption(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

function isIntroOnlyEntry(entry: RawRecord): boolean {
  return readPositiveInt(entry.toPeriodMonths) !== null;
}

/** True when `nowMs` falls within optional `agreementFrom`/`agreementTo` cohort bounds. */
export function isAgreementActiveAt(entry: RawRecord, nowMs: number): boolean {
  const from = typeof entry.agreementFrom === "string" ? Date.parse(entry.agreementFrom) : Number.NaN;
  const to = typeof entry.agreementTo === "string" ? Date.parse(entry.agreementTo) : Number.NaN;
  if (Number.isFinite(from) && nowMs < from) return false;
  if (Number.isFinite(to) && nowMs >= to) return false;
  return true;
}

/** True if the product can be bought by new private customers and should be compared. */
export function isAvailableToNewCustomers(product: RawRecord): boolean {
  if (product.existingCustomersOnly === true) return false;
  if (product.excludeInComparison === true) return false;
  if (product.disabled === true || product.hidden === true) return false;
  return true;
}

/** Largest `toPeriodMonths` across fees/prices (= intro length), or `null`. */
export function detectIntroMonths(product: RawRecord): number | null {
  let maxMonths: number | null = null;
  for (const key of ["fees", "prices"] as const) {
    const list = product[key];
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      if (!isRecordObject(entry) || entry.enabled === false) continue;
      const months = readPositiveInt(entry.toPeriodMonths);
      if (months !== null && (maxMonths === null || months > maxMonths)) {
        maxMonths = months;
      }
    }
  }
  return maxMonths;
}

function hourSpan(entry: RawRecord): number | null {
  const from = entry.fromHour;
  const to = entry.toHour;
  if (typeof from !== "number" || typeof to !== "number") return null;
  if (!Number.isFinite(from) || !Number.isFinite(to)) return null;
  const span = to >= from ? to - from + 1 : 24 - from + to + 1; // inclusive hours, wraps midnight
  return span > 0 && span <= 24 ? span : null;
}

export interface NormalizePriceOptions {
  nowMs?: number;
  /** Product minimum annual consumption (kWh/yr) when specified, used to pick the matching tier. */
  referenceConsumptionKwh?: number | null;
}

function filterActiveAgreementEntries(entries: RawRecord[], nowMs: number): RawRecord[] {
  const hasAgreementWindow = entries.some(
    (entry) => typeof entry.agreementFrom === "string" || typeof entry.agreementTo === "string",
  );
  if (!hasAgreementWindow) return entries;
  const active = entries.filter((entry) => isAgreementActiveAt(entry, nowMs));
  if (active.length > 0) return active;
  // Fallback: prefer entries without an expired agreementTo if none is strictly active.
  const nonExpired = entries.filter((entry) => {
    const to = typeof entry.agreementTo === "string" ? Date.parse(entry.agreementTo) : Number.NaN;
    return !Number.isFinite(to) || nowMs < to;
  });
  return nonExpired.length > 0 ? nonExpired : entries;
}

function selectConsumptionTierEntries(
  entries: RawRecord[],
  referenceConsumptionKwh: number | null | undefined,
): RawRecord[] {
  const nonTiered: RawRecord[] = [];
  const tierGroups = new Map<string, RawRecord[]>();

  for (const entry of entries) {
    const fromKwh = readPositiveConsumption(entry.fromConsumption);
    const toKwh = readPositiveConsumption(entry.toConsumption);
    if (entry.variable === true || (fromKwh === null && toKwh === null)) {
      nonTiered.push(entry);
      continue;
    }
    // Group mutually exclusive tiers by (region, fromDate, toDate) rather than name,
    // so differently named bundled-kWh rebate brackets (e.g. ENLY) are never summed together.
    const key = [entry.region, entry.fromDate, entry.toDate].map((v) => String(v ?? "")).join("|");
    const group = tierGroups.get(key) ?? [];
    group.push(entry);
    tierGroups.set(key, group);
  }

  const chosen: RawRecord[] = [...nonTiered];
  const hasRef =
    typeof referenceConsumptionKwh === "number" &&
    Number.isFinite(referenceConsumptionKwh) &&
    referenceConsumptionKwh >= 0;

  for (const group of tierGroups.values()) {
    if (hasRef) {
      const refMatches = group.filter((entry) => {
        const fromKwh = readPositiveConsumption(entry.fromConsumption) ?? 0;
        const toKwh = readPositiveConsumption(entry.toConsumption) ?? Infinity;
        return referenceConsumptionKwh >= fromKwh && referenceConsumptionKwh < toKwh;
      });
      if (refMatches.length > 0) {
        chosen.push(...refMatches);
        continue;
      }
    }

    const baseEntries = group.filter((entry) => readPositiveConsumption(entry.fromConsumption) === null);
    const higherEntries = group.filter((entry) => readPositiveConsumption(entry.fromConsumption) !== null);

    const pickLowestHigherBracket = (): RawRecord[] => {
      const minFrom = Math.min(
        ...higherEntries.map((entry) => readPositiveConsumption(entry.fromConsumption) ?? Infinity),
      );
      return higherEntries.filter((entry) => (readPositiveConsumption(entry.fromConsumption) ?? Infinity) === minFrom);
    };

    if (baseEntries.length > 0 && higherEntries.length > 0) {
      const baseHasNegative = baseEntries.some(
        (entry) => typeof entry.amount === "number" && Number.isFinite(entry.amount) && entry.amount < 0,
      );
      const baseSum = baseEntries.reduce(
        (sum, entry) => sum + (typeof entry.amount === "number" && Number.isFinite(entry.amount) ? entry.amount : 0),
        0,
      );
      const higherAllNonNegative = higherEntries.every(
        (entry) => typeof entry.amount === "number" && Number.isFinite(entry.amount) && entry.amount >= 0,
      );
      const higherHasPositive = higherEntries.some(
        (entry) => typeof entry.amount === "number" && Number.isFinite(entry.amount) && entry.amount > 0,
      );
      // Avoid summing/keeping negative bundled-kWh rebates (e.g. ENLY) or dropping >0 high-tier surcharges
      // when the base tier is 0 (e.g. Energi Fyn FleksibEl / OK El Højt Forbrug).
      if ((baseHasNegative && higherAllNonNegative) || (baseSum === 0 && higherHasPositive)) {
        chosen.push(...pickLowestHigherBracket());
      } else {
        chosen.push(...baseEntries);
      }
      continue;
    }

    if (baseEntries.length > 0) {
      // Drop standalone negative bundled-kWh credits so they never look like negative spot surcharges.
      const nonNegative = baseEntries.filter(
        (entry) =>
          !(
            readPositiveConsumption(entry.toConsumption) !== null &&
            typeof entry.amount === "number" &&
            Number.isFinite(entry.amount) &&
            entry.amount < 0
          ),
      );
      chosen.push(...nonNegative);
      continue;
    }

    if (higherEntries.length > 0) {
      chosen.push(...pickLowestHigherBracket());
    }
  }

  return chosen;
}

/**
 * Returns the regular (post-intro, active agreement cohort, single consumption bracket) price entries:
 * - drops intro-only entries (`toPeriodMonths`) – intro discounts are not modelled for 36 months;
 * - filters expired/future `agreementFrom`/`agreementTo` rows so grandfathered cohorts are not double-counted;
 * - selects one consumption bracket across `(region, fromDate, toDate)` without summing distinct tier names;
 * - replaces time-of-day buckets (`fromHour`/`toHour`) with one flat 24h-weighted average entry.
 */
export function normalizeRegularPriceEntries(
  rawPrices: unknown,
  options: NormalizePriceOptions = {},
): RawRecord[] {
  if (!Array.isArray(rawPrices)) return [];
  const nowMs = options.nowMs ?? Date.now();
  const enabled = rawPrices.filter(
    (entry): entry is RawRecord => isRecordObject(entry) && entry.enabled !== false,
  );
  const regular = enabled.filter((entry) => !isIntroOnlyEntry(entry));
  const agreementActive = filterActiveAgreementEntries(regular, nowMs);
  const tiered = selectConsumptionTierEntries(agreementActive, options.referenceConsumptionKwh);

  const result: RawRecord[] = [];
  const hourGroups = new Map<string, { template: RawRecord; weighted: number; hours: number }>();
  for (const entry of tiered) {
    const span = hourSpan(entry);
    if (span === null || entry.variable === true) {
      result.push(entry);
      continue;
    }
    const amount = typeof entry.amount === "number" && Number.isFinite(entry.amount) ? entry.amount : 0;
    const key = [entry.name, entry.region, entry.fromDate, entry.toDate].map(String).join("|");
    const group = hourGroups.get(key) ?? { template: entry, weighted: 0, hours: 0 };
    group.weighted += amount * span;
    group.hours += span;
    hourGroups.set(key, group);
  }
  for (const group of hourGroups.values()) {
    const { fromHour: _fh, toHour: _th, ...rest } = group.template;
    result.push({
      ...rest,
      amount: group.weighted / 24, // hours not covered by any bucket count as 0 surcharge
      name: `${String(group.template.name ?? "Tillæg")} (døgnsnit af tidstarif)`,
    });
  }
  return result;
}

/** Extracts concise Danish disclosures for spot floors (`minPrice: 0`) and price caps (`maxPrice`). */
export function extractPriceTermsNote(rawPrices: unknown, nowMs = Date.now()): string | undefined {
  if (!Array.isArray(rawPrices)) return undefined;
  const enabled = rawPrices.filter(
    (entry): entry is RawRecord => isRecordObject(entry) && entry.enabled !== false && !isIntroOnlyEntry(entry),
  );
  const active = filterActiveAgreementEntries(enabled, nowMs);
  let hasZeroFloor = false;
  let minCap: number | undefined;

  for (const entry of active) {
    if (typeof entry.minPrice === "number" && Number.isFinite(entry.minPrice) && entry.minPrice === 0) {
      hasZeroFloor = true;
    }
    if (typeof entry.maxPrice === "number" && Number.isFinite(entry.maxPrice) && entry.maxPrice > 0) {
      if (minCap === undefined || entry.maxPrice < minCap) {
        minCap = entry.maxPrice;
      }
    }
  }

  const notes: string[] = [];
  if (hasZeroFloor) {
    notes.push("Spotgulv 0 kr./kWh (negativ spotpris udbetales ikke)");
  }
  if (minCap !== undefined) {
    notes.push(`Prisloft ${minCap.toFixed(2).replace(".", ",")} kr./kWh ekskl. moms`);
  }
  return notes.length > 0 ? notes.join(" · ") : undefined;
}

export interface SubscriptionAnalysis {
  /** Regular monthly subscription after any intro (DKK ex. moms), `null` if no subscription fees found. */
  regularMonthly: number | null;
  /** Monthly subscription during intro (may be negative), `null` if product has no intro fees. */
  introMonthly: number | null;
}

/**
 * Splits subscription fees into regular vs intro. Optional fees (e.g. membership discounts
 * like "FDM rabat") are ignored because they require extra conditions.
 */
function isActiveAt(entry: RawRecord, nowMs: number): boolean {
  if (!isAgreementActiveAt(entry, nowMs)) return false;
  const from = typeof entry.fromDate === "string" ? Date.parse(entry.fromDate) : Number.NaN;
  const to = typeof entry.toDate === "string" ? Date.parse(entry.toDate) : Number.NaN;
  if (Number.isFinite(from) && nowMs < from) return false;
  if (Number.isFinite(to) && nowMs >= to) return false;
  return true;
}

const OPTIONAL_FEE_NAME_RE = /valgfri/i;

export function analyzeSubscriptionFees(rawFees: unknown, nowMs = Date.now()): SubscriptionAnalysis {
  if (!Array.isArray(rawFees)) return { regularMonthly: null, introMonthly: null };
  const subscriptionFees = rawFees.filter(
    (fee): fee is RawRecord =>
      isRecordObject(fee) &&
      fee.enabled !== false &&
      fee.optional !== true &&
      fee.feeType === "subscription" &&
      !OPTIONAL_FEE_NAME_RE.test(String(fee.name ?? "")),
  );
  // Date- and agreement-bounded fees are historical/cohort replacements, not additive.
  let active = subscriptionFees.filter((fee) => isActiveAt(fee, nowMs));
  if (active.length === 0 && subscriptionFees.length > 0) {
    const nonExpired = subscriptionFees.filter((fee) => {
      const to = typeof fee.toDate === "string" ? Date.parse(fee.toDate) : Number.NaN;
      const agrTo = typeof fee.agreementTo === "string" ? Date.parse(fee.agreementTo) : Number.NaN;
      return (!Number.isFinite(to) || nowMs < to) && (!Number.isFinite(agrTo) || nowMs < agrTo);
    });
    active = nonExpired.length > 0 ? nonExpired : subscriptionFees;
  }
  let regular = 0;
  let foundRegular = false;
  let introDelta = 0;
  let foundIntro = false;
  let introReplacesRegular = 0;
  for (const fee of active) {
    const monthly = normalizeFeeMonthly(fee);
    if (monthly === null) continue;
    if (isIntroOnlyEntry(fee)) {
      introDelta += monthly;
      foundIntro = true;
      continue;
    }
    const fromMonths = readPositiveInt(fee.fromPeriodMonths);
    if (fromMonths !== null) {
      // Regular fee that only starts after the intro (intro months use the `toPeriodMonths` fee instead).
      introReplacesRegular += monthly;
    }
    regular += monthly;
    foundRegular = true;
  }
  const round = (v: number) => Math.round(v * 100) / 100;
  return {
    regularMonthly: foundRegular ? round(regular) : null,
    introMonthly: foundIntro ? round(regular - introReplacesRegular + introDelta) : null,
  };
}

/** Parses Strømligning `bindingPeriod` (`"6 mdr. binding"`, `"12 uger"`, `"30 dage"`, `"ingen"`, null) into months or null. */
export function parseBindingMonths(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    const rounded = Math.round(value);
    return rounded === 0 ? null : rounded;
  }
  if (typeof value === "string") {
    const trimmed = value.trim().toLowerCase();
    if (!trimmed || trimmed.startsWith("ingen") || trimmed === "0") return null;
    const match = /(\d+)\s*(år|aar|mdr|mnd|måned(?:er)?|uger?|dage?)?/.exec(trimmed);
    if (match) {
      const n = Number.parseInt(match[1], 10);
      if (n <= 0) return null;
      const unit = match[2] ?? "";
      if (unit === "år" || unit === "aar") return n * 12;
      if (unit === "uge" || unit === "uger") return Math.ceil((n * 12) / 52);
      if (unit === "dag" || unit === "dage") return Math.ceil(n / 30);
      return n;
    }
  }
  return null;
}

function periodCovers(period: PricePeriod, ms: number): boolean {
  return (
    (period.fromUtcMs === undefined || ms >= period.fromUtcMs) &&
    (period.toUtcMs === undefined || ms < period.toUtcMs)
  );
}

/**
 * Current (at `nowMs`) energy rate for a fixed product. Uses the highest area-specific rate so a
 * single bad region is caught. Falls back to the latest-starting period when none covers `nowMs`.
 */
export function currentFixedRate(
  periods: PricePeriod[],
  nowMs: number,
  area?: PriceArea,
): number | null {
  const relevant = periods.filter(
    (p) => area === undefined || p.region === undefined || p.region === area,
  );
  if (relevant.length === 0) return null;
  const active = relevant.filter((p) => periodCovers(p, nowMs));
  const pool =
    active.length > 0
      ? active
      : [...relevant].sort((a, b) => (b.fromUtcMs ?? -Infinity) - (a.fromUtcMs ?? -Infinity)).slice(0, 2);
  return Math.max(...pool.map((p) => p.amountDkkExMoms));
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

/**
 * Drops fixed offers whose current rate is implausible relative to the market median.
 * Example (live 2026-12-23): Cheap Energy "Fastpris 6/12 mnd" list 3.99 / 2.99 DKK ex. moms
 * (498.8 / 373.8 øre inkl. moms) vs median 1.49 – the raw upstream amounts, not a parse error.
 */
export function dropFixedPriceOutliers(
  products: ElectricityProduct[],
  nowMs: number,
): { kept: ElectricityProduct[]; excluded: CatalogExcludedProduct[] } {
  const rates = new Map<string, number>();
  for (const p of products) {
    if (p.productType !== "fixed") continue;
    const rate = currentFixedRate(p.fixedPricePeriods, nowMs);
    if (rate !== null && rate > 0) rates.set(p.id, rate);
  }
  if (rates.size < FIXED_OUTLIER_MIN_SAMPLE) {
    return { kept: products, excluded: [] };
  }
  const med = median(Array.from(rates.values()));
  const excluded: CatalogExcludedProduct[] = [];
  const kept = products.filter((p) => {
    const rate = rates.get(p.id);
    if (rate === undefined) return true;
    if (rate > med * FIXED_OUTLIER_HIGH_FACTOR || rate < med * FIXED_OUTLIER_LOW_FACTOR) {
      excluded.push({
        company: p.company,
        name: p.name,
        reason: "price_outlier",
        currentRateDkkExMoms: Math.round(rate * 100_000) / 100_000,
      });
      return false;
    }
    return true;
  });
  return { kept, excluded };
}

function coversArea(product: ElectricityProduct, area: PriceArea): boolean {
  return product.fixedPricePeriods.some((p) => p.region === undefined || p.region === area);
}

/**
 * Picks a real fixed offer as default comparison: price locked at signup (`fixed_term`), no intro,
 * legal binding (≤ 6 mdr.), preferring a 12-month lock, priority suppliers, then lowest current rate.
 * Falls back to period-priced (quarterly) products when no fixed-term offer exists.
 */
export function pickDefaultFixedProductId(
  products: ElectricityProduct[],
  nowMs: number,
  priorityCompanies: Set<string>,
  area?: PriceArea,
): string | undefined {
  const candidates = products.filter(
    (p) =>
      p.productType === "fixed" &&
      p.rateLockType !== "benchmark" &&
      !p.isIntro &&
      !p.isEstimate &&
      !p.bindingExceedsConsumerLimit &&
      (area ? coversArea(p, area) : coversArea(p, "DK1") && coversArea(p, "DK2")),
  );
  if (candidates.length === 0) return undefined;
  const score = (p: ElectricityProduct) => {
    const lockScore = p.rateLockType === "fixed_term" ? 0 : p.rateLockType === "quarterly" ? 1 : 2;
    const termScore = p.fixedTermMonths === 12 ? 0 : 1;
    const priorityScore = priorityCompanies.has(p.company.toLowerCase()) ? 0 : 1;
    return { lockScore, termScore, priorityScore, rate: currentFixedRate(p.fixedPricePeriods, nowMs, area) ?? Infinity };
  };
  const ranked = candidates
    .map((p) => ({ p, s: score(p) }))
    .sort(
      (a, b) =>
        a.s.lockScore - b.s.lockScore ||
        a.s.termScore - b.s.termScore ||
        a.s.priorityScore - b.s.priorityScore ||
        a.s.rate - b.s.rate,
    );
  return ranked[0]?.p.id;
}
