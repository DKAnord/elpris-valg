import type { ElectricityProduct, PricePeriod } from "../src/types/domain.ts";
import { parseDkDateStartUtcMs } from "./dk-date.ts";

interface QuarterlyRateRow {
  fromDkDate: string;
  toDkDate: string;
  dk1: number;
  dk2: number;
  label: string;
}

/**
 * Stepped quarterly historical Danish fixed-price reference levels (DKK/kWh ekskl. moms).
 * Covers Q4 2023–2027 so rolling 3-year historical backtests remain covered without gaps.
 *
 * SOURCE / STATUS: ILLUSTRATIVE ESTIMATE. These levels are hand-calibrated approximations of
 * typical Danish new-customer fixed-price offers per quarter; they are NOT taken from an official
 * statistic. Q4 2026 is anchored to live Strømligning `/api/companies` fixed offers
 * (2026-12-23: median current fixed rate ≈ 1.29–1.49 DKK/kWh ex. moms across 30+ offers; NRGi Kvartal
 * 1.306/1.314, EWII Fastpris 1.287/1.307, Norlys FastEl 1 år 1.394). Q1–Q4 2027 entries are
 * carry-forward estimates of Q4 2026 and are explicitly labelled `(estimat)`. All benchmark
 * products carry `isEstimate: true` so the UI labels them as estimates.
 */
const BENCHMARK_QUARTERS: QuarterlyRateRow[] = [
  { fromDkDate: "2023-10-01", toDkDate: "2024-01-01", dk1: 0.9, dk2: 0.94, label: "Q4 2023" },
  { fromDkDate: "2024-01-01", toDkDate: "2024-04-01", dk1: 0.92, dk2: 0.96, label: "Q1 2024" },
  { fromDkDate: "2024-04-01", toDkDate: "2024-07-01", dk1: 0.86, dk2: 0.89, label: "Q2 2024" },
  { fromDkDate: "2024-07-01", toDkDate: "2024-10-01", dk1: 0.84, dk2: 0.88, label: "Q3 2024" },
  { fromDkDate: "2024-10-01", toDkDate: "2025-01-01", dk1: 0.96, dk2: 1.0, label: "Q4 2024" },
  { fromDkDate: "2025-01-01", toDkDate: "2025-04-01", dk1: 1.04, dk2: 1.08, label: "Q1 2025" },
  { fromDkDate: "2025-04-01", toDkDate: "2025-07-01", dk1: 0.9, dk2: 0.94, label: "Q2 2025" },
  { fromDkDate: "2025-07-01", toDkDate: "2025-10-01", dk1: 0.88, dk2: 0.92, label: "Q3 2025" },
  { fromDkDate: "2025-10-01", toDkDate: "2026-01-01", dk1: 1.02, dk2: 1.06, label: "Q4 2025" },
  { fromDkDate: "2026-01-01", toDkDate: "2026-04-01", dk1: 1.08, dk2: 1.12, label: "Q1 2026" },
  { fromDkDate: "2026-04-01", toDkDate: "2026-07-01", dk1: 0.94, dk2: 0.98, label: "Q2 2026" },
  { fromDkDate: "2026-07-01", toDkDate: "2026-10-01", dk1: 0.96, dk2: 1.0, label: "Q3 2026" },
  { fromDkDate: "2026-10-01", toDkDate: "2027-01-01", dk1: 1.38, dk2: 1.42, label: "Q4 2026" },
  { fromDkDate: "2027-01-01", toDkDate: "2027-04-01", dk1: 1.38, dk2: 1.42, label: "Q1 2027 (estimat)" },
  { fromDkDate: "2027-04-01", toDkDate: "2027-07-01", dk1: 1.38, dk2: 1.42, label: "Q2 2027 (estimat)" },
  { fromDkDate: "2027-07-01", toDkDate: "2027-10-01", dk1: 1.38, dk2: 1.42, label: "Q3 2027 (estimat)" },
  { fromDkDate: "2027-10-01", toDkDate: "2028-01-01", dk1: 1.38, dk2: 1.42, label: "Q4 2027 (estimat)" },
];

function roundRate(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function buildSteppedBenchmarkPeriods(offsetDkkExMoms: number): PricePeriod[] {
  const periods: PricePeriod[] = [];
  for (const row of BENCHMARK_QUARTERS) {
    const fromUtcMs = parseDkDateStartUtcMs(row.fromDkDate);
    const toUtcMs = parseDkDateStartUtcMs(row.toDkDate);
    periods.push({
      amountDkkExMoms: roundRate(row.dk1 + offsetDkkExMoms),
      region: "DK1",
      fromUtcMs,
      toUtcMs,
      label: row.label,
    });
    periods.push({
      amountDkkExMoms: roundRate(row.dk2 + offsetDkkExMoms),
      region: "DK2",
      fromUtcMs,
      toUtcMs,
      label: row.label,
    });
  }
  return periods;
}

/** Curated historical fixed-price benchmark series always shipped alongside live products. */
export const BENCHMARK_PRODUCTS: ElectricityProduct[] = [
  {
    id: "benchmark_fixed_avg_2024_2026",
    company: "Elpris Valg Benchmark",
    name: "Markedssnit Fastpris (kvartalsvis benchmark)",
    productType: "fixed",
    subscriptionMonthlyDkkExMoms: 23.2, // 29 kr inkl. moms
    surchargePeriods: [],
    fixedPricePeriods: buildSteppedBenchmarkPeriods(0),
    bindingMonths: 6,
    source: "curated",
    rateLockType: "benchmark",
    isEstimate: true,
  },
  {
    id: "benchmark_fixed_low_2024_2026",
    company: "Elpris Valg Benchmark",
    name: "Fastpris 2024–2026 Lav",
    productType: "fixed",
    subscriptionMonthlyDkkExMoms: 16.0, // 20 kr inkl. moms
    surchargePeriods: [],
    fixedPricePeriods: buildSteppedBenchmarkPeriods(-0.16),
    bindingMonths: 6,
    source: "curated",
    rateLockType: "benchmark",
    isEstimate: true,
  },
  {
    id: "benchmark_fixed_high_2024_2026",
    company: "Elpris Valg Benchmark",
    name: "Fastpris 2024–2026 Høj",
    productType: "fixed",
    subscriptionMonthlyDkkExMoms: 31.2, // 39 kr inkl. moms
    surchargePeriods: [],
    fixedPricePeriods: buildSteppedBenchmarkPeriods(0.24),
    bindingMonths: 6,
    source: "curated",
    rateLockType: "benchmark",
    isEstimate: true,
  },
];

/**
 * Curated fallback Danish retail electricity products (all amounts in DKK ekskl. moms).
 * Values are a snapshot of Strømligning `/api/companies` taken 2026-12-23 and are only shown when
 * the live catalog is unavailable.
 */
export const CURATED_PRODUCTS: ElectricityProduct[] = [
  {
    id: "curated_norlys_flexel",
    company: "Norlys",
    name: "FlexEl",
    productType: "variable",
    subscriptionMonthlyDkkExMoms: 23.2,
    surchargePeriods: [{ amountDkkExMoms: 0.04, label: "Spot-tillæg" }],
    fixedPricePeriods: [],
    bindingMonths: null,
    link: "https://norlys.dk/",
    source: "curated",
  },
  {
    id: "curated_andel_timeenergi",
    company: "Andel Energi",
    name: "TimeEnergi",
    productType: "variable",
    subscriptionMonthlyDkkExMoms: 16.0,
    surchargePeriods: [{ amountDkkExMoms: 0.072, label: "Spot-tillæg" }],
    fixedPricePeriods: [],
    bindingMonths: null,
    link: "https://andelenergi.dk/",
    source: "curated",
  },
  {
    id: "curated_ewii_groen_spot",
    company: "EWII",
    name: "Grøn Indkøbspris",
    productType: "variable",
    subscriptionMonthlyDkkExMoms: 23.2,
    surchargePeriods: [{ amountDkkExMoms: 0.0, label: "Spot-tillæg" }],
    fixedPricePeriods: [],
    bindingMonths: null,
    link: "https://www.ewii.dk/",
    source: "curated",
  },
  {
    id: "curated_ok_el_flex",
    company: "OK",
    name: "OK El Flex",
    productType: "variable",
    subscriptionMonthlyDkkExMoms: 0,
    surchargePeriods: [{ amountDkkExMoms: 0.096, label: "Spot-tillæg" }],
    fixedPricePeriods: [],
    bindingMonths: null,
    link: "https://www.ok.dk/",
    source: "curated",
  },
  {
    id: "curated_nrgi_time",
    company: "NRGi",
    name: "NRGi Time",
    productType: "variable",
    subscriptionMonthlyDkkExMoms: 23.2,
    surchargePeriods: [
      {
        amountDkkExMoms: 0.04232,
        toUtcMs: parseDkDateStartUtcMs("2026-02-01"),
        label: "Tillæg + handelsomkostning",
      },
      {
        amountDkkExMoms: 0.072,
        fromUtcMs: parseDkDateStartUtcMs("2026-02-01"),
        label: "Tillæg til spotpris",
      },
    ],
    fixedPricePeriods: [],
    bindingMonths: null,
    link: "https://nrgi.dk/",
    source: "curated",
  },
  {
    id: "curated_vindstoed_spot",
    company: "Vindstød",
    name: "DanskVind",
    productType: "variable",
    subscriptionMonthlyDkkExMoms: 0,
    surchargePeriods: [{ amountDkkExMoms: 0.008, label: "Spot-tillæg" }],
    fixedPricePeriods: [],
    bindingMonths: null,
    link: "https://www.vindstoed.dk/",
    source: "curated",
  },
  {
    id: "curated_modstroem_spot",
    company: "Modstrøm",
    name: "Modstrøm Flex",
    productType: "variable",
    subscriptionMonthlyDkkExMoms: 31.2,
    surchargePeriods: [{ amountDkkExMoms: 0.064, label: "Spot-tillæg" }],
    fixedPricePeriods: [],
    bindingMonths: null,
    link: "https://www.modstroem.dk/",
    source: "curated",
  },
  {
    id: "curated_altid_energi",
    company: "Altid Energi",
    name: "Altid Spot",
    productType: "variable",
    subscriptionMonthlyDkkExMoms: 19.2,
    surchargePeriods: [{ amountDkkExMoms: 0.024, label: "Spot-tillæg" }],
    fixedPricePeriods: [],
    bindingMonths: null,
    link: "https://altidenergi.dk/",
    source: "curated",
  },
  {
    id: "curated_ewii_fastpris_12",
    company: "EWII",
    name: "Fastpris",
    productType: "fixed",
    subscriptionMonthlyDkkExMoms: 12.0,
    surchargePeriods: [],
    fixedPricePeriods: [
      { amountDkkExMoms: 1.28672, region: "DK1", label: "Fast pris" },
      { amountDkkExMoms: 1.30736, region: "DK2", label: "Fast pris" },
    ],
    bindingMonths: null,
    link: "https://www.ewii.dk/",
    source: "curated",
    rateLockType: "fixed_term",
    fixedPriceKind: "signup",
    fixedTermMonths: 12,
  },
  {
    id: "curated_andel_fast_12",
    company: "Andel Energi",
    name: "FastEnergi 12 mdr.",
    productType: "fixed",
    subscriptionMonthlyDkkExMoms: 16.0,
    surchargePeriods: [],
    fixedPricePeriods: [
      // Fast pris + Oprindelsesgaranti (0.03)
      { amountDkkExMoms: 1.44144, region: "DK1", label: "Fast pris + Oprindelsesgaranti" },
      { amountDkkExMoms: 1.45792, region: "DK2", label: "Fast pris + Oprindelsesgaranti" },
    ],
    bindingMonths: 6,
    link: "https://andelenergi.dk/",
    source: "curated",
    rateLockType: "fixed_term",
    fixedPriceKind: "signup",
    fixedTermMonths: 12,
  },
  {
    id: "curated_nrgi_kvartal",
    company: "NRGi",
    name: "NRGi Kvartal",
    productType: "fixed",
    subscriptionMonthlyDkkExMoms: 23.2,
    surchargePeriods: [],
    fixedPricePeriods: [
      { amountDkkExMoms: 0.896, region: "DK1", toUtcMs: parseDkDateStartUtcMs("2026-10-01"), label: "Fast pris" },
      { amountDkkExMoms: 0.92, region: "DK2", toUtcMs: parseDkDateStartUtcMs("2026-10-01"), label: "Fast pris" },
      { amountDkkExMoms: 1.3059, region: "DK1", fromUtcMs: parseDkDateStartUtcMs("2026-10-01"), label: "Fast pris" },
      { amountDkkExMoms: 1.3141, region: "DK2", fromUtcMs: parseDkDateStartUtcMs("2026-10-01"), label: "Fast pris" },
    ],
    bindingMonths: null,
    link: "https://nrgi.dk/",
    source: "curated",
    rateLockType: "quarterly",
    fixedPriceKind: "period",
    fixedTermMonths: 3,
  },
];
