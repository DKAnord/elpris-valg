/**
 * Normalizes `POST /api/eloverblik/charges` responses into DSO grid tariff & subscription
 * schedules while excluding Energinet TSO (`5790000432752`) and statutory `elafgift` entries
 * (which the comparison engine accounts for separately).
 */

import type {
  EloverblikChargeEntry,
  EloverblikChargeResult,
  GridOperatorId,
  GridTariffPreset,
  PriceArea,
  ResolvedEloverblikCharges,
  TariffSeason,
  VatMode,
} from "../../types/domain.ts";
import {
  formatDkk,
  formatOre,
  getDkTimeParts,
  getGridTariffPreset,
  isWinterMonth,
  matchGridOperatorPresetId,
} from "./dk-rates.ts";

export const ENERGINET_GLN = "5790000432752";
const ENERGINET_CODES = new Set(["40000", "41000", "41004", "40022", "40024", "40022-2", "40024-2"]);
const ENERGINET_TEXT_RE = /\b(energinet|systemtarif|transmissions?\s*nettarif|system\s*abonnement|tso)\b/i;
const ELAFGIFT_TEXT_RE = /\b(elafgift|el-afgift)\b/i;
const ELAFGIFT_CODE_RE = /^EA[_-]/i;

const EXPLICIT_TZ_RE = /(?:Z|[+-]\d{2}:?\d{2})$/i;

function formatDkIsoDay(utcMs: number): string {
  const { year, month, day } = getDkTimeParts(utcMs);
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function normalizeIsoDay(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (EXPLICIT_TZ_RE.test(trimmed)) {
    const utcMs = Date.parse(trimmed);
    if (Number.isFinite(utcMs)) {
      return formatDkIsoDay(utcMs);
    }
  }
  const match = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : null;
}

function isEnerginetOrTaxEntry(entry: EloverblikChargeEntry): boolean {
  const owner = entry.owner?.trim();
  if (owner === ENERGINET_GLN) return true;
  const code = entry.priceId?.trim() ?? "";
  if (code && (ENERGINET_CODES.has(code) || ELAFGIFT_CODE_RE.test(code))) return true;
  const combinedText = `${entry.name ?? ""} ${entry.description ?? ""}`.trim();
  if (!combinedText) return false;
  return ENERGINET_TEXT_RE.test(combinedText) || ELAFGIFT_TEXT_RE.test(combinedText);
}

function isActiveOnDate(entry: EloverblikChargeEntry, refDateIso: string): boolean {
  const from = normalizeIsoDay(entry.validFromDate);
  const to = normalizeIsoDay(entry.validToDate);
  if (from && from > refDateIso) return false;
  if (to && to <= refDateIso) return false;
  return true;
}

function selectApplicableEntries(
  entries: EloverblikChargeEntry[],
  refDateIso: string,
): EloverblikChargeEntry[] {
  const dsoOnly = entries.filter((e) => !isEnerginetOrTaxEntry(e));
  if (dsoOnly.length === 0) return [];
  const activeNow = dsoOnly.filter((e) => isActiveOnDate(e, refDateIso));
  if (activeNow.length > 0) return activeNow;
  // Fallback when DataHub returns only upcoming effective-dated entries: pick the earliest validFrom batch.
  const withDates = dsoOnly
    .map((e) => ({ entry: e, from: normalizeIsoDay(e.validFromDate) ?? "9999-12-31" }))
    .sort((a, b) => a.from.localeCompare(b.from));
  const earliestFrom = withDates[0].from;
  return withDates.filter((w) => w.from === earliestFrom).map((w) => w.entry);
}

function selectOppositeSeasonTariffs(
  allTariffs: EloverblikChargeEntry[],
  refDateIso: string,
  refIsWinter: boolean,
): EloverblikChargeEntry[] {
  const dsoOnly = allTariffs.filter((e) => !isEnerginetOrTaxEntry(e));
  const candidateDates = new Set<string>();

  for (const entry of dsoOnly) {
    if (isActiveOnDate(entry, refDateIso)) continue;
    const fromIso = normalizeIsoDay(entry.validFromDate);
    if (!fromIso) continue;
    const toIso = normalizeIsoDay(entry.validToDate);
    if (toIso !== null && toIso <= fromIso) continue;
    const fromMonth = Number.parseInt(fromIso.slice(5, 7), 10);
    if (!Number.isFinite(fromMonth) || isWinterMonth(fromMonth) === refIsWinter) continue;
    candidateDates.add(fromIso);
  }

  if (candidateDates.size === 0) return [];

  const upcoming: string[] = [];
  const past: string[] = [];
  for (const dateIso of candidateDates) {
    if (dateIso > refDateIso) upcoming.push(dateIso);
    else if (dateIso < refDateIso) past.push(dateIso);
  }
  upcoming.sort();
  past.sort();

  const targetDateIso = upcoming.length > 0 ? upcoming[0] : past[past.length - 1];
  return targetDateIso ? dsoOnly.filter((e) => isActiveOnDate(e, targetDateIso)) : [];
}

function toMonthlySubscriptionExMoms(entry: EloverblikChargeEntry): number | null {
  if (typeof entry.price !== "number" || !Number.isFinite(entry.price)) {
    return null;
  }
  const qty =
    typeof entry.quantity === "number" && Number.isFinite(entry.quantity) && entry.quantity > 0
      ? entry.quantity
      : 1;
  const amount = entry.price * qty;
  const period = (entry.periodType ?? "P1M").trim().toUpperCase();
  if (period === "P1D" || period === "DAY" || period === "DAILY") {
    return amount * (365 / 12);
  }
  if (period === "P1Y" || period === "YEAR" || period === "YEARLY") {
    return amount / 12;
  }
  if (period === "P3M" || period === "QUARTER" || period === "QUARTERLY") {
    return amount / 3;
  }
  return amount;
}

function extractEntryHourlyVector(entry: EloverblikChargeEntry): number[] | null {
  if (Array.isArray(entry.prices) && entry.prices.length > 0) {
    const vec = new Array<number | null>(24).fill(null);
    let count = 0;
    for (const pt of entry.prices) {
      if (!Number.isFinite(pt.position) || !Number.isFinite(pt.price)) continue;
      const idx = Math.round(pt.position) - 1;
      if (idx >= 0 && idx < 24) {
        vec[idx] = pt.price;
        count += 1;
      }
    }
    if (count > 0) {
      // Fill any unpopulated hour (e.g. 23-hour spring-forward day) from nearest populated neighbor.
      let lastKnown = vec.find((v): v is number => v !== null) ?? 0;
      return vec.map((v) => {
        if (v !== null) {
          lastKnown = v;
          return v;
        }
        return lastKnown;
      });
    }
  }
  if (typeof entry.price === "number" && Number.isFinite(entry.price)) {
    return new Array<number>(24).fill(entry.price);
  }
  return null;
}

function summarizeHourlyRates(hourly: readonly number[]): TariffSeason {
  const lowSlice = hourly.slice(0, 6);
  const peakSlice = hourly.slice(17, 21);
  const highSlice = [...hourly.slice(6, 17), ...hourly.slice(21, 24)];
  const avg = (arr: number[]) =>
    arr.length > 0 ? arr.reduce((a, b) => a + b, 0) / arr.length : 0;
  return {
    low: Math.round(Math.min(...lowSlice) * 10_000) / 10_000,
    high: Math.round(avg(highSlice) * 10_000) / 10_000,
    peak: Math.round(avg(peakSlice) * 10_000) / 10_000,
  };
}

function round4(val: number): number {
  return Math.round(Math.max(0, val) * 10_000) / 10_000;
}

/**
 * Parses `EloverblikChargeResult[]` for a metering point into a ready-to-apply DSO tariff &
 * subscription summary + `GridTariffPreset` override. Returns `null` when empty or unusable.
 */
export function resolveEloverblikCharges(params: {
  charges: EloverblikChargeResult[];
  meteringPointId: string;
  priceArea: PriceArea;
  gridOperatorName?: string;
  referenceDateIso?: string;
}): ResolvedEloverblikCharges | null {
  const refDateIso =
    (params.referenceDateIso ? normalizeIsoDay(params.referenceDateIso) : null) ??
    formatDkIsoDay(Date.now());
  const refYear = Number.parseInt(refDateIso.slice(0, 4), 10) || 2026;
  const refMonth = Number.parseInt(refDateIso.slice(5, 7), 10) || 1;
  const refIsWinter = isWinterMonth(refMonth);

  const matchingResults = params.charges.filter(
    (c) => !c.meteringPointId || c.meteringPointId === params.meteringPointId,
  );
  const pool = matchingResults.length > 0 ? matchingResults : params.charges;
  if (pool.length === 0) return null;

  const allSubs = pool.flatMap((c) => c.subscriptions ?? []);
  const allTariffs = pool.flatMap((c) => c.tariffs ?? []);

  const ownerGlns = new Set<string>();
  for (const entry of [...allSubs, ...allTariffs]) {
    const owner = entry.owner?.trim();
    if (owner && owner !== ENERGINET_GLN) {
      ownerGlns.add(owner);
    }
  }

  const matchedOperatorId: GridOperatorId | null = matchGridOperatorPresetId({
    ownerGlns,
    gridOperatorName: params.gridOperatorName,
  });
  const fallbackId: GridOperatorId =
    matchedOperatorId ?? (params.priceArea === "DK2" ? "avg_dk2" : "avg_dk1");
  const basePreset = getGridTariffPreset(fallbackId, refYear);

  const activeSubs = selectApplicableEntries(allSubs, refDateIso);
  let subSum = 0;
  let validSubCount = 0;
  for (const sub of activeSubs) {
    const monthly = toMonthlySubscriptionExMoms(sub);
    if (monthly !== null) {
      subSum += monthly;
      validSubCount += 1;
    }
  }
  const monthlySubscriptionDkkExMoms =
    validSubCount > 0 ? Math.round(Math.max(0, subSum) * 100) / 100 : null;

  const activeTariffs = selectApplicableEntries(allTariffs, refDateIso);
  const hourlyAcc = new Array<number>(24).fill(0);
  let validTariffCount = 0;
  for (const tariff of activeTariffs) {
    const vec = extractEntryHourlyVector(tariff);
    if (vec) {
      for (let h = 0; h < 24; h++) {
        hourlyAcc[h] += vec[h];
      }
      validTariffCount += 1;
    }
  }
  const hourlyRatesExMoms =
    validTariffCount > 0 ? hourlyAcc.map((v) => round4(v)) : null;

  if (monthlySubscriptionDkkExMoms === null && hourlyRatesExMoms === null) {
    return null;
  }

  const summaryRatesExMoms = hourlyRatesExMoms ? summarizeHourlyRates(hourlyRatesExMoms) : null;
  const ownerGln = ownerGlns.values().next().value;
  const operatorLabel =
    (matchedOperatorId ? basePreset.name : params.gridOperatorName?.trim()) ||
    basePreset.name;

  // Check if explicit opposite-season DSO tariff entries (e.g. validFrom 2027-04-01) exist in payload.
  const otherSeasonTariffs = selectOppositeSeasonTariffs(allTariffs, refDateIso, refIsWinter);
  let otherHourly: number[] | null = null;
  if (otherSeasonTariffs.length > 0) {
    const acc = new Array<number>(24).fill(0);
    let cnt = 0;
    for (const t of otherSeasonTariffs) {
      const vec = extractEntryHourlyVector(t);
      if (vec) {
        for (let h = 0; h < 24; h++) acc[h] += vec[h];
        cnt += 1;
      }
    }
    if (cnt > 0) otherHourly = acc.map((v) => round4(v));
  }

  let winter = basePreset.winter;
  let summer = basePreset.summer;
  let winterHourlyRates: readonly number[] | undefined;
  let summerHourlyRates: readonly number[] | undefined;

  if (hourlyRatesExMoms && summaryRatesExMoms) {
    if (refIsWinter) {
      winter = summaryRatesExMoms;
      winterHourlyRates = hourlyRatesExMoms;
      if (otherHourly) {
        summerHourlyRates = otherHourly;
        summer = summarizeHourlyRates(otherHourly);
      } else if (!matchedOperatorId) {
        // Tarifmodel 3.0 standard winter (1:3:9) -> summer (1:1.5:3.9) relationship
        summer = {
          low: summaryRatesExMoms.low,
          high: round4(summaryRatesExMoms.high * 0.5),
          peak: round4(summaryRatesExMoms.peak * (3.9 / 9)),
        };
      }
    } else {
      summer = summaryRatesExMoms;
      summerHourlyRates = hourlyRatesExMoms;
      if (otherHourly) {
        winterHourlyRates = otherHourly;
        winter = summarizeHourlyRates(otherHourly);
      } else if (!matchedOperatorId) {
        winter = {
          low: summaryRatesExMoms.low,
          high: round4(summaryRatesExMoms.high * 2),
          peak: round4(summaryRatesExMoms.peak * (9 / 3.9)),
        };
      }
    }
  }

  const customPreset: GridTariffPreset = {
    ...basePreset,
    id: fallbackId,
    name: operatorLabel,
    area: params.priceArea,
    gln: ownerGln ?? basePreset.gln,
    winter,
    summer,
    ...(winterHourlyRates ? { winterHourlyRates } : {}),
    ...(summerHourlyRates ? { summerHourlyRates } : {}),
    isCustomCharges: true,
    approximate: false,
    monthlySubscriptionDkkExMoms:
      monthlySubscriptionDkkExMoms ?? basePreset.monthlySubscriptionDkkExMoms,
    sourceNote: "Hentet direkte fra dit målepunkt på Eloverblik",
  };

  return {
    meteringPointId: params.meteringPointId,
    matchedOperatorId,
    ownerGln,
    operatorLabel,
    hourlyRatesExMoms,
    monthlySubscriptionDkkExMoms,
    summaryRatesExMoms,
    customPreset,
    tariffCount: validTariffCount,
    subscriptionCount: validSubCount,
  };
}

/** Human-readable Danish summary of synced Eloverblik charges (or fallback notice). */
export function formatEloverblikChargesNoticeDa(
  resolved: ResolvedEloverblikCharges | null,
  fallbackPreset: GridTariffPreset,
  vatMode: VatMode,
): string {
  if (!resolved) {
    return `Individuelle nettariffer blev ikke leveret af Eloverblik – bruger standardtarif for ${fallbackPreset.name}.`;
  }
  const parts: string[] = [];
  if (resolved.summaryRatesExMoms) {
    parts.push(`spidslast ${formatOre(resolved.summaryRatesExMoms.peak, vatMode, 1)}`);
  }
  if (resolved.monthlySubscriptionDkkExMoms !== null) {
    parts.push(`netabonnement ${formatDkk(resolved.monthlySubscriptionDkkExMoms, vatMode, 0)}/md.`);
  }
  const detail = parts.length > 0 ? ` (${parts.join(", ")})` : "";
  return `Nettarif hentet fra Eloverblik: ${resolved.operatorLabel}${detail}.`;
}
