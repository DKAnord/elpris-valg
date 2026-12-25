import { memo, useMemo } from "react";
import { AlertTriangle } from "lucide-react";
import { formatDkk as formatDkkRaw, formatOre as formatOreRaw } from "../lib/engine/dk-rates.ts";
import type {
  BacktestResult,
  BillViewMode,
  ElectricityProduct,
  ForecastResult,
  PriceArea,
  RiskProfile,
  VatMode,
  WhatIfModifiers,
} from "../types/domain.ts";
import { nbsp, resolveVerdictKind } from "./charts/chartUtils.ts";
import { ForecastControlsPanel } from "./ForecastControlsPanel.tsx";
import { ForecastVerdictAndScenarios, VERDICT_THEME } from "./ForecastVerdictAndScenarios.tsx";
import {
  dkkExMomsToDisplayDkk,
  formatKwh as formatKwhRaw,
  formatPct as formatPctRaw,
  latestPeriodAmount,
} from "./uiHelpers.ts";

const formatDkk = (v: number, vat: VatMode, d = 0) => nbsp(formatDkkRaw(v, vat, d));
const formatOre = (v: number, vat: VatMode, d = 1) => nbsp(formatOreRaw(v, vat, d));
const formatKwh = (v: number, d: 0 | 1 = 0) => nbsp(formatKwhRaw(v, d));
const formatPct = (v: number, d = 1) => nbsp(formatPctRaw(v, d));
const perYear = (s: string) => nbsp(`${s}/år`);

interface ForecastSectionProps {
  forecast: ForecastResult;
  billView: BillViewMode;
  vatMode: VatMode;
  priceArea: PriceArea;
  horizonMonths: 12 | 24;
  onHorizonChange: (h: 12 | 24) => void;
  riskProfile: RiskProfile;
  onRiskProfileChange: (rp: RiskProfile) => void;
  expectedSpotAnchorDkkExMoms: number;
  onSpotAnchorChange: (val: number) => void;
  recommendedAnchorExMoms?: number;
  anchorExplanationDa?: string;
  trailing12mSpotAvgExMoms: number;
  trailing36mSpotAvgExMoms: number;
  selectedFixedProduct?: ElectricityProduct | null;
  cheapestFixedTermProduct?: ElectricityProduct | null;
  onSelectFixedProduct?: (product: ElectricityProduct) => void;
  modifiers: WhatIfModifiers;
  onToggleModifier: (key: keyof WhatIfModifiers) => void;
  backtest?: BacktestResult | null;
  forecastFixedRateExMoms?: number;
  analysisPending?: boolean;
}

export const ForecastSection = memo(function ForecastSection({
  forecast,
  billView,
  vatMode,
  priceArea,
  horizonMonths,
  onHorizonChange,
  riskProfile,
  onRiskProfileChange,
  expectedSpotAnchorDkkExMoms,
  onSpotAnchorChange,
  recommendedAnchorExMoms,
  anchorExplanationDa,
  trailing12mSpotAvgExMoms,
  trailing36mSpotAvgExMoms,
  selectedFixedProduct,
  cheapestFixedTermProduct,
  onSelectFixedProduct,
  modifiers,
  onToggleModifier,
  backtest,
  forecastFixedRateExMoms,
  analysisPending = false,
}: ForecastSectionProps) {
  const vatLabel = vatMode === "incl" ? "inkl. moms" : "ekskl. moms";
  const viewLabel = billView === "full" ? "Fuld elregning" : "ren elpris";

  const p50Scenario = forecast.scenarios.find((s) => s.id === "p50");
  const medianSpotExMoms = forecast.avgSpotQuantilesExMoms?.p50 ?? p50Scenario?.avgSpotExMoms;

  const verdictKind = useMemo(() => {
    const months = Math.max(1, forecast.horizonMonths || horizonMonths);
    const annualFixed = p50Scenario ? (p50Scenario.fixedEnergyExMoms * 12) / months : 0;
    return resolveVerdictKind({
      verdictKind: forecast.verdictKind,
      recommendation: forecast.recommendation,
      probVariableWinsPct: forecast.probVariableWinsPct,
      expectedRiskPremiumDkkYrExMoms: forecast.expectedRiskPremiumDkkYrExMoms,
      annualFixedCostExMoms: annualFixed,
    });
  }, [forecast, horizonMonths, p50Scenario]);

  const recTheme = VERDICT_THEME[verdictKind];
  const zeroConsumption = forecast.projectedAnnualKwh <= 0;

  const { headline, subline, bullets } = useMemo(() => {
    const premYr = forecast.expectedRiskPremiumDkkYrExMoms;
    const roundedPremYr = Math.round(dkkExMomsToDisplayDkk(premYr, vatMode));
    const absPremYr = Math.abs(premYr);
    const yr = perYear(formatDkk(absPremYr, vatMode, 0));
    const mo = nbsp(`${formatDkk(absPremYr / 12, vatMode, 0)}/md.`);
    const prob = formatPct(forecast.probVariableWinsPct, 0);

    let h: string;
    if (zeroConsumption) {
      h = "Intet forbrug i perioden";
    } else if (verdictKind === "variable") {
      h =
        riskProfile === "opportunistic"
          ? "Variabel passer til din risikoprofil"
          : "Variabel ligner det billigste valg";
    } else if (verdictKind === "fixed") {
      h =
        roundedPremYr < 0
          ? "Fastpris ligner det billigste valg"
          : riskProfile === "cautious"
            ? "Som forsigtig forbruger: fastpris giver tryghed mod prischok"
            : "Fastpris giver tryghed mod prischok";
    } else {
      h = "Tæt løb mellem variabel og fastpris";
    }

    const sub = zeroConsumption
      ? "Variabel og fastpris kan ikke skelnes ved 0\u00a0kWh forbrug."
      : roundedPremYr > 0
        ? `Fastpris koster forventet ca. ${yr} mere (${mo}, ${vatLabel}).`
        : roundedPremYr < 0
          ? `Fastpris er forventet ca. ${yr} billigere (${mo}, ${vatLabel}).`
          : `Forventet forskel er ca. 0\u00a0kr./år (${vatLabel}).`;

    const list: string[] = [
      nbsp(
        `Variabel er billigst i ${prob} af de 600 simulerede forløb over ${horizonMonths} mdr.`,
      ),
    ];
    if (Math.round(dkkExMomsToDisplayDkk(forecast.downsideProtectionDkkYrExMoms, vatMode)) > 0) {
      list.push(
        nbsp(
          `I et dårligt år (P90 – kun 10 % af forløbene er dyrere) koster variabel op til ${perYear(formatDkk(forecast.downsideProtectionDkkYrExMoms, vatMode, 0))} mere end fastpris (${vatLabel}).`,
        ),
      );
    } else {
      list.push(
        nbsp(
          "Selv i et dårligt år (P90 – kun 10 % af forløbene er dyrere) er variabel ikke dyrere end fastpris.",
        ),
      );
    }
    if (!zeroConsumption) {
      list.push(
        `Fastpris skal ned under ${formatOre(forecast.breakEvenFixedPriceExMoms, vatMode, 1)} (${vatLabel}) for at slå forventet variabel.`,
      );
    }
    const stress = forecast.scenarios.find((s) => s.id === "stress2022");
    if (stress) {
      const sv = billView === "full" ? stress.variableFullExMoms : stress.variableEnergyExMoms;
      const sf = billView === "full" ? stress.fixedFullExMoms : stress.fixedEnergyExMoms;
      list.push(
        nbsp(
          `Ved et 2022-energichok koster variabel ca. ${formatDkk(sv, vatMode, 0)} mod ${formatDkk(sf, vatMode, 0)} med fastpris (${viewLabel}, ${vatLabel}, ${horizonMonths} mdr.).`,
        ),
      );
    }
    if (modifiers.elafgift2028) {
      const elafgiftDeltaExMoms = (0.72 - 0.008) * forecast.projectedAnnualKwh;
      list.push(
        nbsp(
          `2028-elafgift (${formatOre(0.72, vatMode, 1)} i stedet for ${formatOre(0.008, vatMode, 1)}) øger Fuld elregning med ca. ${perYear(formatDkk(elafgiftDeltaExMoms, vatMode, 0))} – ens for både fast og variabel aftale${billView === "energy" ? " (skift til Fuld elregning for at se effekten i tallene)" : ""}.`,
        ),
      );
    }
    return { headline: h, subline: sub, bullets: list };
  }, [
    forecast,
    vatMode,
    vatLabel,
    horizonMonths,
    billView,
    viewLabel,
    verdictKind,
    riskProfile,
    zeroConsumption,
    modifiers.elafgift2028,
  ]);

  const isRollingFixed =
    selectedFixedProduct?.rateLockType === "quarterly" ||
    selectedFixedProduct?.rateLockType === "monthly";
  const cheapestFixedTermRate = cheapestFixedTermProduct
    ? latestPeriodAmount(cheapestFixedTermProduct.fixedPricePeriods, priceArea, 0.88)
    : null;

  const histRate = backtest?.fixedEffectiveAvgRateExMoms;
  const histSource = backtest?.fixedPriceSource;
  const fixedRateNote =
    histRate !== undefined || forecastFixedRateExMoms !== undefined
      ? [
          histRate !== undefined
            ? `Historik: ${histSource === "periods" ? "produktets periodepriser, gns. " : ""}${formatOre(histRate, vatMode, 1)}`
            : null,
          forecastFixedRateExMoms !== undefined
            ? `Prognose: ${formatOre(forecastFixedRateExMoms, vatMode, 1)} (fast i hele perioden)`
            : null,
        ]
          .filter(Boolean)
          .join(" · ")
      : null;
  const fixedRatesDiffer =
    histRate !== undefined &&
    forecastFixedRateExMoms !== undefined &&
    Math.abs(histRate - forecastFixedRateExMoms) > 0.005;

  return (
    <section aria-labelledby="forecast-heading" className="space-y-4 scroll-mt-28">
      <p aria-live="polite" className="sr-only">
        {analysisPending ? "" : `Prognose: ${recTheme.badge}. ${headline}.`}
      </p>
      <div>
        <h2 id="forecast-heading" className="text-base font-semibold text-slate-900">
          4. Fremtidsscenarier &amp; »forsikringspris«
        </h2>
        <p className="mt-0.5 text-xs text-slate-600 sm:text-sm">
          Fastpris er en forsikring mod prischok. Se hvad den koster dig i et normalår, og hvad den
          beskytter imod i en dyr vinter (600 simulerede forløb på dit forbrug ·{" "}
          <strong className="text-slate-800 tabular-nums">
            {nbsp(`${formatKwh(forecast.projectedAnnualKwh, 0)}/år`)}
          </strong>
          ).
        </p>
      </div>

      <ForecastControlsPanel
        billView={billView}
        vatMode={vatMode}
        vatLabel={vatLabel}
        horizonMonths={horizonMonths}
        onHorizonChange={onHorizonChange}
        riskProfile={riskProfile}
        onRiskProfileChange={onRiskProfileChange}
        expectedSpotAnchorDkkExMoms={expectedSpotAnchorDkkExMoms}
        onSpotAnchorChange={onSpotAnchorChange}
        recommendedAnchorExMoms={recommendedAnchorExMoms}
        anchorExplanationDa={anchorExplanationDa}
        trailing12mSpotAvgExMoms={trailing12mSpotAvgExMoms}
        trailing36mSpotAvgExMoms={trailing36mSpotAvgExMoms}
        modifiers={modifiers}
        onToggleModifier={onToggleModifier}
        analysisPending={analysisPending}
      />

      {forecast.warnings && forecast.warnings.length > 0 && (
        <div className="space-y-1.5" role="status" aria-live="polite">
          {forecast.warnings.map((w, idx) => (
            <div
              key={idx}
              className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900"
            >
              <AlertTriangle
                className="mt-0.5 h-4 w-4 shrink-0 text-amber-700"
                aria-hidden="true"
              />
              <span>{w}</span>
            </div>
          ))}
        </div>
      )}

      {isRollingFixed && selectedFixedProduct && (
        <div
          role="note"
          className="flex flex-col gap-3 rounded-2xl border border-amber-300 bg-amber-50/90 px-4 py-3.5 text-amber-950 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex items-start gap-2.5 text-xs sm:text-sm">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
            <p>
              <strong>
                {selectedFixedProduct.company} – {selectedFixedProduct.name}:
              </strong>{" "}
              Dette produkt er en kvartals-/månedspris og låser <strong>ikke</strong> din pris i
              12–24&nbsp;mdr. Sammenlign i stedet med en rigtig fastprisaftale.
            </p>
          </div>
          {cheapestFixedTermProduct && cheapestFixedTermRate !== null && onSelectFixedProduct && (
            <button
              type="button"
              onClick={() => onSelectFixedProduct(cheapestFixedTermProduct)}
              className="inline-flex min-h-11 sm:min-h-9 shrink-0 items-center justify-center rounded-lg bg-amber-900 px-3 py-1.5 text-xs font-semibold text-white tabular-nums hover:bg-amber-800 cursor-pointer"
            >
              Skift til {cheapestFixedTermProduct.company} – {cheapestFixedTermProduct.name} (
              {formatOre(cheapestFixedTermRate, vatMode, 1).replace(/\u2060?\/\u2060?kWh/, "")})
            </button>
          )}
        </div>
      )}

      <ForecastVerdictAndScenarios
        forecast={forecast}
        billView={billView}
        vatMode={vatMode}
        vatLabel={vatLabel}
        viewLabel={viewLabel}
        verdictKind={verdictKind}
        headline={headline}
        subline={subline}
        bullets={bullets}
        zeroConsumption={zeroConsumption}
        expectedSpotAnchorDkkExMoms={expectedSpotAnchorDkkExMoms}
        medianSpotExMoms={medianSpotExMoms}
        fixedRateNote={fixedRateNote}
        fixedRatesDiffer={fixedRatesDiffer}
        analysisPending={analysisPending}
      />
    </section>
  );
});
