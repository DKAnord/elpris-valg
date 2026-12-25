import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ContractControls } from "../../src/components/ContractControls.tsx";
import { DataSourcePanel } from "../../src/components/DataSourcePanel.tsx";
import {
  QuickVerdictRibbon,
  summarizeQuickVerdict,
} from "../../src/components/QuickVerdictRibbon.tsx";
import { VerdictHero } from "../../src/components/VerdictHero.tsx";
import { generateDemoDataset } from "../../src/lib/engine/demo-profiles.ts";
import type {
  BacktestResult,
  FixedContractConfig,
  VariableContractConfig,
} from "../../src/types/domain.ts";

function makeSampleBacktest(overrides: Partial<BacktestResult> = {}): BacktestResult {
  return {
    fromUtcMs: Date.UTC(2024, 0, 1),
    toUtcMs: Date.UTC(2026, 11, 31, 23),
    matchedPoints: 26_304,
    totalConsumptionPoints: 26_304,
    totalKwh: 13_500,
    monthsCount: 36,
    variableEnergyExMoms: 10_000,
    fixedEnergyExMoms: 14_320,
    gridExMoms: 4_200,
    energinetExMoms: 2_100,
    elafgiftExMoms: 6_000,
    variableFullExMoms: 22_300,
    fixedFullExMoms: 26_620,
    diffExMoms: 4_320,
    diffPctEnergy: 30.17,
    diffPctFull: 16.23,
    winner: "variable",
    unweightedAvgSpotExMoms: 0.58,
    weightedAvgSpotExMoms: 0.62,
    captureRatioPct: 106.9,
    captureRatioValid: true,
    breakEvenFixedPriceExMoms: 0.74,
    effectiveVariableRateExMoms: 0.74,
    effectiveFixedRateExMoms: 1.06,
    monthly: [],
    diurnal: [],
    seasons: [],
    lockIn6m: [],
    lockIn12m: [],
    warnings: [],
    ...overrides,
  };
}

describe("QuickVerdictRibbon", () => {
  it("computes annual and monthly tabular savings consistent with display VAT mode", () => {
    const bt = makeSampleBacktest();
    // Ex moms diff = 4,320 DKK over 36 months -> Incl. moms = 5,400 DKK total -> 1,800 kr./år, 150 kr./md.
    const incl = summarizeQuickVerdict(bt, "energy", "incl");
    expect(incl.winner).toBe("variable");
    expect(incl.badgeLabel).toBe("Variabel vandt");
    expect(incl.totalDiffDkk).toBe(5_400);
    expect(incl.annualDiffDkk).toBe(1_800);
    expect(incl.monthlyDiffDkk).toBe(150);
    expect(incl.savingsText).toContain("1.800\u00a0kr./år billigere");
    expect(incl.savingsText).toContain("ca.\u00a0150\u00a0kr./md.");

    const excl = summarizeQuickVerdict(bt, "energy", "excl");
    expect(excl.totalDiffDkk).toBe(4_320);
    expect(excl.annualDiffDkk).toBe(1_440);
    expect(excl.monthlyDiffDkk).toBe(120);
  });

  it("renders winner badge, profile pill, and #verdict-hero smooth-scroll anchor when ready", () => {
    const html = renderToStaticMarkup(
      createElement(QuickVerdictRibbon, {
        backtest: makeSampleBacktest(),
        loading: false,
        hasError: false,
        billView: "energy",
        vatMode: "incl",
        windowYears: 3,
        datasetLabel: "Parcelhus",
        annualKwh: 4_500,
      }),
    );

    expect(html).toContain("Variabel vandt");
    expect(html).toContain("bg-emerald-600");
    expect(html).toContain("1.800\u00a0kr./år billigere");
    expect(html).toContain("Parcelhus · 4.500\u00a0kWh/år · 3\u00a0år");
    expect(html).toContain('href="#verdict-hero"');
    expect(html).toContain("Se fuld beregning");
  });

  it("renders fixed-contract winner and tie states cleanly", () => {
    const fixedWinHtml = renderToStaticMarkup(
      createElement(QuickVerdictRibbon, {
        backtest: makeSampleBacktest({
          winner: "fixed",
          variableEnergyExMoms: 14_320,
          fixedEnergyExMoms: 10_000,
        }),
        loading: false,
        hasError: false,
        billView: "energy",
        vatMode: "incl",
        windowYears: 3,
        datasetLabel: "Varmepumpe",
        annualKwh: 9_800,
      }),
    );
    expect(fixedWinHtml).toContain("Fastpris vandt");
    expect(fixedWinHtml).toContain("bg-blue-600");
    expect(fixedWinHtml).toContain("Fastpris var 1.800\u00a0kr./år billigere");

    const tieHtml = renderToStaticMarkup(
      createElement(QuickVerdictRibbon, {
        backtest: makeSampleBacktest({
          winner: "tie",
          variableEnergyExMoms: 10_000,
          fixedEnergyExMoms: 10_030,
        }),
        loading: false,
        hasError: false,
        billView: "energy",
        vatMode: "incl",
        windowYears: 3,
        datasetLabel: "Lejlighed",
        annualKwh: 2_200,
      }),
    );
    expect(tieHtml).toContain("Næsten dødt løb");
  });

  it("renders a calm 1-line skeleton while loading and zero duplicate banner on error", () => {
    const skeletonHtml = renderToStaticMarkup(
      createElement(QuickVerdictRibbon, {
        backtest: null,
        loading: true,
        hasError: false,
        billView: "energy",
        vatMode: "incl",
        windowYears: 3,
        datasetLabel: "Parcelhus",
        annualKwh: 4_500,
      }),
    );
    expect(skeletonHtml).toContain('role="status"');
    expect(skeletonHtml).toContain("Henter historiske spotpriser");

    const offlineHtml = renderToStaticMarkup(
      createElement(QuickVerdictRibbon, {
        backtest: null,
        loading: false,
        hasError: true,
        billView: "energy",
        vatMode: "incl",
        windowYears: 3,
        datasetLabel: "Parcelhus",
        annualKwh: 4_500,
      }),
    );
    expect(offlineHtml).toBe("");
  });
});

describe("DataSourcePanel mobile profile visibility & VerdictHero anchor contract", () => {
  it("renders all 5 Danish household profiles in a zero-scrollbar 2-column mobile grid without nested boxes", () => {
    const ds = generateDemoDataset(
      "parcelhus",
      "DK1",
      Date.UTC(2026, 0, 1),
      Date.UTC(2026, 0, 7, 23),
    );
    const html = renderToStaticMarkup(
      createElement(DataSourcePanel, {
        priceArea: "DK1",
        demoProfileId: "parcelhus",
        onSelectDemoProfile: () => {},
        customDataset: null,
        onUploadedDataset: () => {},
        onClearCustomDataset: () => {},
        activeDataset: { ...ds, label: "Parcelhus" },
        eloverblikSession: null,
        eloverblikMeteringPoints: [],
        eloverblikLoading: false,
        eloverblikSyncing: false,
        eloverblikError: null,
        onConnectEloverblik: async () => {},
        onRefreshMeteringPoints: async () => {},
        onSyncMeteringPoint: async () => false,
        onClearEloverblikSession: () => {},
      }),
    );

    expect(html).toContain("grid-cols-2");
    expect(html).toContain("lg:grid-cols-5");
    expect(html).not.toContain("overflow-x-auto");
    for (const label of ["Lejlighed", "Parcelhus", "Elbil (nat)", "Elbil (aften)", "Varmepumpe"]) {
      expect(html).toContain(label);
    }
    expect(html).toContain("col-span-2 lg:col-span-1");
    expect(html).toContain("border-t pt-2");
  });

  it("exposes #verdict-hero on VerdictHero and preserves ContractControls accessibility landmarks", () => {
    const verdictHtml = renderToStaticMarkup(
      createElement(VerdictHero, {
        backtest: makeSampleBacktest(),
        billView: "energy",
        vatMode: "incl",
        windowYears: 3,
        onWindowYearsChange: () => {},
        gridOperatorName: "DK1 gennemsnit",
      }),
    );
    expect(verdictHtml).toContain('id="verdict-hero"');
    expect(verdictHtml).toContain('id="verdict-heading"');
    expect(verdictHtml).toContain("Variabel vandt med 5.400\u00a0kr.");

    const variableContract: VariableContractConfig = {
      mode: "custom",
      surchargeDkkExMoms: 0.064,
      subscriptionMonthlyDkkExMoms: 23.2,
      label: "Typisk variabel aftale",
    };
    const fixedContract: FixedContractConfig = {
      mode: "custom",
      fixedPriceDkkExMoms: 1.2,
      subscriptionMonthlyDkkExMoms: 23.2,
      label: "Typisk fastpris",
      useHistoricalPeriods: false,
    };
    const controlsHtml = renderToStaticMarkup(
      createElement(ContractControls, {
        priceArea: "DK1",
        vatMode: "incl",
        productsData: null,
        productsLoading: false,
        productsError: "Offline",
        onRetryProducts: () => {},
        variableContract,
        onVariableChange: () => {},
        fixedContract,
        onFixedChange: () => {},
        onMarkFixedEdited: () => {},
      }),
    );
    expect(controlsHtml).toContain('id="contract-controls-heading"');
    expect(controlsHtml).toContain('aria-label="Hurtigvalg af fastpris"');
    expect(controlsHtml).toContain("Produktkatalog utilgængeligt – prøv igen");
    expect(controlsHtml).not.toContain("uppercase");
  });
});
