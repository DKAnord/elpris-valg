import { memo, useMemo } from "react";
import {
  Activity,
  AlertTriangle,
  Car,
  ChevronDown,
  Flame,
  Landmark,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Sun,
  Zap,
} from "lucide-react";
import type {
  BacktestResult,
  BillViewMode,
  ElectricityProduct,
  ForecastResult,
  PriceArea,
  RiskProfile,
  VatMode,
  WhatIfModifiers,
} from "../types/domain";
import { formatDkk as formatDkkRaw, formatOre as formatOreRaw } from "../lib/engine/dk-rates";
import {
  dkkExMomsToDisplayDkk,
  formatKwh as formatKwhRaw,
  formatNumberDa,
  formatPct as formatPctRaw,
  latestPeriodAmount,
} from "./uiHelpers";
import { FanChart, FanLegendSwatch } from "./charts/FanChart";
import { InfoTip } from "./charts/InfoTip";
import { nbsp, resolveVerdictKind, type VerdictKind } from "./charts/chartUtils";

// NBSP-safe wrappers so numbers never wrap away from their unit.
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
  /** Latest backtest, to show which fixed rate history used vs. forecast. */
  backtest?: BacktestResult | null;
  /** Flat fixed energy rate (DKK/kWh ex moms) used by the forecast. */
  forecastFixedRateExMoms?: number;
  /** True while debounced slider/input updates have not yet finished recomputing. */
  analysisPending?: boolean;
}

const VERDICT_THEME: Record<
  VerdictKind,
  { badge: string; badgeCls: string; borderCls: string; bgCls: string; Icon: typeof Sparkles }
> = {
  variable: {
    badge: "Variabel anbefales",
    badgeCls: "bg-emerald-700 text-white",
    borderCls: "border-emerald-300",
    bgCls: "bg-gradient-to-br from-emerald-50 via-white to-white",
    Icon: Sparkles,
  },
  fixed: {
    badge: "Fastpris bør overvejes",
    badgeCls: "bg-blue-700 text-white",
    borderCls: "border-blue-300",
    bgCls: "bg-gradient-to-br from-blue-50 via-white to-white",
    Icon: ShieldCheck,
  },
  close: {
    badge: "Tæt løb",
    badgeCls: "bg-slate-700 text-white",
    borderCls: "border-slate-300",
    bgCls: "bg-gradient-to-br from-slate-50 via-white to-white",
    Icon: ShieldAlert,
  },
};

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

  const elafgift2028Display = formatOre(0.72, vatMode, 0).replace(/\u00a0?\/\u00a0?kWh/, "");
  const elafgiftLowDisplay = formatOre(0.008, vatMode, 1);
  const modifierChips: Array<{
    key: keyof WhatIfModifiers;
    label: string;
    hint: string;
    icon: typeof Car;
  }> = [
    { key: "evSmartNight", label: "+ Elbil (nat)", hint: nbsp("+2.800 kWh/år kl. 00–05"), icon: Car },
    { key: "evEveningUncontrolled", label: "+ Elbil (aften)", hint: nbsp("+2.800 kWh/år kl. 17–21"), icon: Zap },
    { key: "heatPump", label: "+ Varmepumpe", hint: nbsp("+4.200 kWh/år (mest vinter)"), icon: Flame },
    { key: "solarBattery", label: "+ Solceller/batteri", hint: nbsp("op til −2.200 kWh/år (egetforbrug)"), icon: Sun },
    {
      key: "elafgift2028",
      label: nbsp(`2028 elafgift (${elafgift2028Display})`),
      hint: nbsp(`Simulér fuld elafgift (${vatLabel}) i stedet for ${elafgiftLowDisplay}`),
      icon: Landmark,
    },
  ];

  const p50Scenario = forecast.scenarios.find((s) => s.id === "p50");
  const medianSpotExMoms =
    forecast.avgSpotQuantilesExMoms?.p50 ?? p50Scenario?.avgSpotExMoms;

  const verdictKind = useMemo(() => {
    const months = Math.max(1, forecast.horizonMonths || horizonMonths);
    const annualFixed = p50Scenario
      ? (p50Scenario.fixedEnergyExMoms * 12) / months
      : 0;
    return resolveVerdictKind({
      verdictKind: forecast.verdictKind,
      recommendation: forecast.recommendation,
      probVariableWinsPct: forecast.probVariableWinsPct,
      expectedRiskPremiumDkkYrExMoms: forecast.expectedRiskPremiumDkkYrExMoms,
      annualFixedCostExMoms: annualFixed,
    });
  }, [forecast, horizonMonths, p50Scenario]);

  const recTheme = VERDICT_THEME[verdictKind];
  const RecIcon = recTheme.Icon;
  const zeroConsumption = forecast.projectedAnnualKwh <= 0;

  // Short headline (no numbers) + one sub-line with the amount.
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
      nbsp(`Variabel er billigst i ${prob} af de 600 simulerede forløb over ${horizonMonths} mdr.`),
    ];
    if (Math.round(dkkExMomsToDisplayDkk(forecast.downsideProtectionDkkYrExMoms, vatMode)) > 0) {
      list.push(
        nbsp(`I et dårligt år (P90 – kun 10 % af forløbene er dyrere) koster variabel op til ${perYear(formatDkk(forecast.downsideProtectionDkkYrExMoms, vatMode, 0))} mere end fastpris (${vatLabel}).`),
      );
    } else {
      list.push(
        nbsp("Selv i et dårligt år (P90 – kun 10 % af forløbene er dyrere) er variabel ikke dyrere end fastpris."),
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
        nbsp(`Ved et 2022-energichok koster variabel ca. ${formatDkk(sv, vatMode, 0)} mod ${formatDkk(sf, vatMode, 0)} med fastpris (${viewLabel}, ${vatLabel}, ${horizonMonths} mdr.).`),
      );
    }
    if (modifiers.elafgift2028) {
      const elafgiftDeltaExMoms = (0.72 - 0.008) * forecast.projectedAnnualKwh;
      list.push(
        nbsp(`2028-elafgift (${formatOre(0.72, vatMode, 1)} i stedet for ${formatOre(0.008, vatMode, 1)}) øger Fuld elregning med ca. ${perYear(formatDkk(elafgiftDeltaExMoms, vatMode, 0))} – ens for både fast og variabel aftale${billView === "energy" ? " (skift til Fuld elregning for at se effekten i tallene)" : ""}.`),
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

  const balancedSpotAvgExMoms =
    Math.round((0.5 * trailing36mSpotAvgExMoms + 0.5 * trailing12mSpotAvgExMoms) * 100) / 100;
  const anchorPresets = [
    ...(recommendedAnchorExMoms !== undefined
      ? [{ id: "recommended", label: "Anbefalet", value: recommendedAnchorExMoms }]
      : []),
    { id: "avg36", label: "3-års snit", value: Math.round(trailing36mSpotAvgExMoms * 100) / 100 },
    { id: "balanced", label: "Balanceret", value: balancedSpotAvgExMoms },
    { id: "avg12", label: nbsp("Seneste 12 mdr."), value: Math.round(trailing12mSpotAvgExMoms * 100) / 100 },
  ] as const;

  const isRollingFixed =
    selectedFixedProduct?.rateLockType === "quarterly" ||
    selectedFixedProduct?.rateLockType === "monthly";
  const cheapestFixedTermRate = cheapestFixedTermProduct
    ? latestPeriodAmount(cheapestFixedTermProduct.fixedPricePeriods, priceArea, 0.88)
    : null;
  const showInterdayNote =
    forecast.interdayFlexPct !== undefined && Math.abs(forecast.interdayFlexPct) >= 1.5;
  const trailingMarkerPct = Math.max(
    0,
    Math.min(100, ((trailing12mSpotAvgExMoms - 0.2) / 1.8) * 100),
  );

  // Compare the historical fixed rate against the flat rate used in the forecast.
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

  const downside = forecast.downsideProtectionDkkYrExMoms;
  const roundedDownsideDisplay = Math.round(dkkExMomsToDisplayDkk(downside, vatMode));
  const premYr = forecast.expectedRiskPremiumDkkYrExMoms;
  const roundedPremDisplay = Math.round(dkkExMomsToDisplayDkk(premYr, vatMode));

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
          Fastpris er en forsikring mod prischok. Se hvad den koster dig i et
          normalår, og hvad den beskytter imod i en dyr vinter (600 simulerede
          forløb på dit forbrug ·{" "}
          <strong className="text-slate-800 tabular-nums">
            {nbsp(`${formatKwh(forecast.projectedAnnualKwh, 0)}/år`)}
          </strong>
          ).
        </p>
      </div>

      {/* Forecast controls panel */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs sm:p-5 space-y-4">
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          <div>
            <span className="block text-xs font-semibold text-slate-700 mb-1.5">Horisont</span>
            <div
              role="group"
              aria-label="Prognosehorisont"
              className="inline-flex rounded-lg border border-slate-200 bg-slate-100/80 p-0.5 w-full"
            >
              {([12, 24] as const).map((h) => (
                <button
                  key={h}
                  type="button"
                  aria-pressed={horizonMonths === h}
                  onClick={() => onHorizonChange(h)}
                  className={`min-h-11 sm:min-h-9 flex-1 rounded-md px-3 py-1.5 text-xs font-semibold cursor-pointer ${
                    horizonMonths === h
                      ? "bg-white text-slate-900 shadow-xs"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  {h}&nbsp;mdr.
                </button>
              ))}
            </div>
          </div>

          <div>
            <span className="block text-xs font-semibold text-slate-700 mb-1.5">
              Din risikoprofil
            </span>
            <div
              role="group"
              aria-label="Risikoprofil"
              className="inline-flex rounded-lg border border-slate-200 bg-slate-100/80 p-0.5 w-full"
            >
              {(
                [
                  ["cautious", "Forsigtig"],
                  ["balanced", "Balanceret"],
                  ["opportunistic", "Risikovillig"],
                ] as const
              ).map(([rp, label]) => (
                <button
                  key={rp}
                  type="button"
                  aria-pressed={riskProfile === rp}
                  onClick={() => onRiskProfileChange(rp)}
                  className={`min-h-11 sm:min-h-9 flex-1 rounded-md px-2 py-1.5 text-xs font-semibold cursor-pointer whitespace-nowrap ${
                    riskProfile === rp
                      ? "bg-white text-slate-900 shadow-xs"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between gap-2 mb-1.5">
              <span className="inline-flex flex-wrap items-center gap-1">
                <label htmlFor="spot-anchor-slider" className="text-xs font-semibold text-slate-700">
                  Forventet gns. spotpris – anker{" "}
                  <span className="whitespace-nowrap">
                    ({vatLabel}){" "}
                    <InfoTip label="anker" align="right">
                      »Ankeret« er den gennemsnitlige spotpris, simuleringen
                      tager udgangspunkt i. Prisudsving omkring niveauet simuleres ud fra
                      historikken.{" "}
                      {anchorExplanationDa
                        ? `Standard »Anbefalet«: ${anchorExplanationDa}`
                        : "Prøv knapperne for at se, hvor følsom konklusionen er."}
                    </InfoTip>
                  </span>
                </label>
              </span>
              <span className="inline-flex items-center gap-1.5 shrink-0">
                {analysisPending && (
                  <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-900">
                    Opdaterer…
                  </span>
                )}
                <span className="text-xs font-bold text-slate-900 tabular-nums">
                  {formatOre(expectedSpotAnchorDkkExMoms, vatMode, 0)}
                </span>
              </span>
            </div>
            <div className="relative pt-1">
              <input
                id="spot-anchor-slider"
                name="spot-anchor-slider"
                type="range"
                min={0.2}
                max={2.0}
                step={0.02}
                value={expectedSpotAnchorDkkExMoms}
                aria-valuetext={formatOreRaw(expectedSpotAnchorDkkExMoms, vatMode, 0)}
                onChange={(e) => onSpotAnchorChange(Number(e.target.value))}
                className="ev-range w-full cursor-pointer"
              />
              <div className="pointer-events-none relative h-3" aria-hidden="true">
                <div
                  className="absolute top-0 -translate-x-1/2 flex flex-col items-center leading-none"
                  style={{ left: `${trailingMarkerPct}%` }}
                >
                  <span className="text-[10px] font-bold text-emerald-700 leading-none">▲</span>
                </div>
              </div>
              <p className="mb-1.5 text-[11px] text-slate-600">
                <span className="text-emerald-700 font-bold mr-1" aria-hidden="true">▲</span>
                Grøn markering: seneste 12&nbsp;mdr. snit ({formatOre(trailing12mSpotAvgExMoms, vatMode, 0)})
              </p>
              <div className="mt-1 flex flex-wrap items-center gap-1.5">
                {anchorPresets.map((preset) => {
                  const active = Math.abs(expectedSpotAnchorDkkExMoms - preset.value) < 0.006;
                  const oreText = formatOre(preset.value, vatMode, 0).replace(/\u2060?\/\u2060?kWh/, "");
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => onSpotAnchorChange(preset.value)}
                      className={`min-h-11 sm:min-h-9 rounded-full px-3 sm:px-2.5 py-1 text-[11px] font-semibold tabular-nums transition-colors cursor-pointer whitespace-nowrap focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-1 ${
                        active
                          ? "bg-slate-900 text-white"
                          : "border border-slate-300 bg-slate-50 text-slate-800 hover:border-slate-500 hover:bg-white"
                      }`}
                    >
                      {preset.label} ({oreText})
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>

        <div className="border-t border-slate-100 pt-3.5 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold text-slate-700 mr-1">Hvad hvis?</span>
            {modifierChips.map(({ key, label, hint, icon: Icon }) => {
              const active = modifiers[key];
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={active}
                  title={hint}
                  aria-label={`${label}: ${hint}`}
                  onClick={() => onToggleModifier(key)}
                  className={`inline-flex min-h-11 sm:min-h-9 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 cursor-pointer ${
                    active
                      ? "border-slate-900 bg-slate-900 text-white"
                      : "border-slate-300 bg-slate-50 text-slate-800 hover:border-slate-500 hover:bg-white"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{label}</span>
                </button>
              );
            })}
          </div>
          {modifiers.elafgift2028 && billView === "energy" && (
            <p
              role="status"
              aria-live="polite"
              className="text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2"
            >
              2028-elafgift påvirker kun <strong>Fuld elregning</strong> (og ændrer ikke
              forskellen mellem fast og variabel). Skift til Fuld elregning øverst for at se effekten.
            </p>
          )}
        </div>
      </div>

      {forecast.warnings && forecast.warnings.length > 0 && (
        <div className="space-y-1.5" role="status" aria-live="polite">
          {forecast.warnings.map((w, idx) => (
            <div
              key={idx}
              className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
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
              Dette produkt er en kvartals-/månedspris og låser <strong>ikke</strong> din
              pris i 12–24&nbsp;mdr. Sammenlign i stedet med en rigtig fastprisaftale.
            </p>
          </div>
          {cheapestFixedTermProduct && cheapestFixedTermRate !== null && onSelectFixedProduct && (
            <button
              type="button"
              onClick={() => onSelectFixedProduct(cheapestFixedTermProduct)}
              className="inline-flex min-h-11 sm:min-h-9 shrink-0 items-center justify-center rounded-lg bg-amber-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-800 cursor-pointer tabular-nums"
            >
              Skift til {cheapestFixedTermProduct.company} – {cheapestFixedTermProduct.name} (
              {formatOre(cheapestFixedTermRate, vatMode, 1).replace(/\u2060?\/\u2060?kWh/, "")})
            </button>
          )}
        </div>
      )}

      {/* Verdict card */}
      <div className={`rounded-2xl border ${recTheme.borderCls} ${recTheme.bgCls} p-5 shadow-xs space-y-4`}>
        <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
          <div className="space-y-2 max-w-2xl">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold ${recTheme.badgeCls}`}
              >
                <RecIcon className="h-3.5 w-3.5" aria-hidden="true" />
                {recTheme.badge}
              </span>
              {forecast.projectedCaptureRatioPct !== undefined && !zeroConsumption && (
                <span className="inline-flex flex-wrap items-center gap-1 rounded-xl sm:rounded-full border border-slate-200 bg-white px-2.5 py-1 sm:py-0.5 text-[11px] font-semibold text-slate-800 tabular-nums">
                  <span>
                    Din timing-faktor: {formatPct(forecast.projectedCaptureRatioPct, 1)}{" "}
                    <span className="font-normal text-slate-600">
                      ({forecast.projectedCaptureRatioPct <= 100 ? "under" : "over"} gns. –{" "}
                      <span className="whitespace-nowrap">
                        lavere er bedre){" "}
                        <InfoTip label="timing-faktor (capture ratio)">
                          Timing-faktoren (»capture ratio«) er den spotpris, du
                          betaler i forhold til døgnets gennemsnit. 100&nbsp;% = du betaler
                          gennemsnittet. Under 100&nbsp;% = du bruger mest strøm, når den er
                          billig (godt for variabel). Over 100&nbsp;% = du bruger mere i dyre
                          timer.
                        </InfoTip>
                      </span>
                    </span>
                  </span>
                  {showInterdayNote && forecast.interdayFlexPct !== undefined && (
                    <span className="font-normal text-slate-600">
                      · inkl.{" "}
                      {forecast.interdayFlexPct < 0
                        ? nbsp(`−${formatNumberDa(Math.abs(forecast.interdayFlexPct), 1)} % fra billige døgn/smartladning`)
                        : nbsp(`+${formatNumberDa(forecast.interdayFlexPct, 1)} % fra dyre døgn`)}
                    </span>
                  )}
                </span>
              )}
            </div>
            <h3 className="text-xl font-bold text-slate-900 leading-snug">{headline}</h3>
            <p className="text-sm font-semibold text-slate-800 tabular-nums">{subline}</p>
            <ul className="space-y-1.5 text-xs text-slate-700 sm:text-sm">
              {bullets.map((bullet, idx) => (
                <li key={idx} className="flex items-start gap-2">
                  <span aria-hidden="true" className="mt-1.5 h-1.5 w-1.5 rounded-full bg-slate-400 shrink-0" />
                  <span>{bullet}</span>
                </li>
              ))}
            </ul>
            {fixedRateNote && (
              <p className="text-[11px] text-slate-600 tabular-nums">
                Fastpris brugt: {fixedRateNote}
                {fixedRatesDiffer ? " – derfor kan historik og prognose give forskellige resultater." : ""}
              </p>
            )}
            {forecast.meanSimulatedSpotExMoms !== undefined && medianSpotExMoms !== undefined && (
              <p className="text-[11px] text-slate-600 tabular-nums">
                Simuleret gns. spotpris:{" "}
                <strong className="text-slate-800">
                  {formatOre(forecast.meanSimulatedSpotExMoms, vatMode, 1)}
                </strong>{" "}
                (anker {formatOre(expectedSpotAnchorDkkExMoms, vatMode, 0)} · median/P50{" "}
                {formatOre(medianSpotExMoms, vatMode, 1)}). Elpriser har
                højreskæve pristoppe, så medianen ligger ofte lidt under gennemsnittet.
                {analysisPending && (
                  <span className="ml-1.5 inline-flex rounded bg-amber-100 px-1.5 py-0.5 font-medium text-amber-900">
                    Opdaterer…
                  </span>
                )}
              </p>
            )}
          </div>

          {/* KPI pills */}
          <div className="grid grid-cols-2 gap-2.5 shrink-0 lg:w-80 tabular-nums">
            <div className="rounded-xl border border-slate-200 bg-white/95 p-3">
              <p className="text-[11px] text-slate-600">
                Fastprisens{" "}
                <span className="whitespace-nowrap">
                  merpris{" "}
                  <InfoTip label="fastprisens merpris (risikopræmie)">
                    Også kaldet risikopræmie: hvad fastpris i gennemsnit forventes at
                    koste ekstra pr.&nbsp;år i forhold til variabel på tværs af de 600
                    simulerede forløb (ofte højere end median/P50 pga. højreskæve
                    pristoppe). Negativ = fastpris er forventet billigst.
                  </InfoTip>
                </span>
              </p>
              <p className="mt-0.5 text-base font-bold text-slate-900">
                {roundedPremDisplay > 0 ? "+" : roundedPremDisplay < 0 ? "−" : ""}
                {perYear(formatDkk(roundedPremDisplay === 0 ? 0 : Math.abs(premYr), vatMode, 0))}
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white/95 p-3">
              <p className="text-[11px] text-slate-600">
                Dårligt år{" "}
                <span className="whitespace-nowrap">
                  (P90){" "}
                  <InfoTip label="P10, P50 og P90" align="right">
                    P90: kun 10&nbsp;% risiko for, at det bliver dyrere end dette. P50:
                    normalår (halvdelen af forløbene er dyrere, halvdelen billigere). P10:
                    et billigt år – kun 10&nbsp;% af forløbene er billigere.
                  </InfoTip>
                </span>
              </p>
              {roundedDownsideDisplay > 0 ? (
                <p className="mt-0.5 text-sm font-bold text-amber-800">
                  Variabel +{perYear(formatDkk(downside, vatMode, 0))}
                  <span className="block text-[11px] font-normal text-slate-600">
                    mere end fastpris
                  </span>
                </p>
              ) : (
                <p className="mt-0.5 text-sm font-bold text-slate-900">
                  {nbsp("0 kr.")}
                  <span className="block text-[11px] font-normal text-slate-600">
                    variabel er stadig ikke dyrest
                  </span>
                </p>
              )}
            </div>
            <div className="rounded-xl border border-slate-200 bg-white/95 p-3">
              <p className="text-[11px] text-slate-600">Chance for at variabel er billigst</p>
              <p className="mt-0.5 text-base font-bold text-slate-900">
                {formatPct(forecast.probVariableWinsPct, 0)}
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white/95 p-3">
              <p className="text-[11px] text-slate-600">
                Break-even{" "}
                <span className="whitespace-nowrap">
                  fastpris{" "}
                  <InfoTip label="break-even fastpris" align="right">
                    Den fastpris (energipris, {vatLabel}), hvor fast og variabel forventet
                    koster det samme. En fastpris under dette tal er forventet billigst.
                  </InfoTip>
                </span>
              </p>
              <p className="mt-0.5 text-base font-bold text-slate-900">
                {zeroConsumption ? "–" : formatOre(forecast.breakEvenFixedPriceExMoms, vatMode, 1)}
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* Fan chart */}
      <article className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs sm:p-5 space-y-3">
        <div className="flex items-start gap-2">
          <Activity className="mt-0.5 h-4 w-4 shrink-0 text-slate-600" aria-hidden="true" />
          <div className="min-w-0">
            <h3 className="text-sm font-bold text-slate-900">
              Månedlig energiomkostning – usikkerhedsbånd{" "}
              <span className="whitespace-nowrap">
                ({vatLabel}
                {billView === "full" ? ", ekskl. nettarif og afgift" : ""}){" "}
                <InfoTip label="usikkerhedsbåndet">
                  Båndet viser spændet fra P10 (billigt år) til P90 (dyrt år – kun
                  10&nbsp;% risiko for at det bliver dyrere).
                </InfoTip>
              </span>
            </h3>
            <p className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-slate-600">
              <span><FanLegendSwatch kind="band" /> Bånd: P10–P90 variabel</span>
              <span><FanLegendSwatch kind="p50" /> Fuld linje: P50 normalår</span>
              <span><FanLegendSwatch kind="fixed" /> Streg-prik: fastpris</span>
              <span><FanLegendSwatch kind="stress" /> Stiplet rød: 2022-stresstest</span>
            </p>
          </div>
        </div>
        <FanChart bands={forecast.monthlyBands} vatMode={vatMode} />
      </article>

      {/* 4 Scenario Cards */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {forecast.scenarios.map((sc) => {
          const varAmt =
            billView === "full" ? sc.variableFullExMoms : sc.variableEnergyExMoms;
          const fixAmt =
            billView === "full" ? sc.fixedFullExMoms : sc.fixedEnergyExMoms;
          const roundedDiff = Math.round(dkkExMomsToDisplayDkk(sc.diffExMoms, vatMode));
          const varWins = roundedDiff > 0;
          const isTie = roundedDiff === 0;
          const isStress = sc.id === "stress2022";
          return (
            <article
              key={sc.id}
              className={`rounded-2xl border p-4 shadow-xs flex flex-col justify-between gap-3 ${
                isStress
                  ? "border-amber-300 bg-amber-50/40"
                  : "border-slate-200 bg-white"
              }`}
            >
              <div>
                <h4 className="text-sm font-bold text-slate-900">{sc.label}</h4>
                <p className="mt-0.5 text-xs text-slate-600">{sc.subtitle}</p>
              </div>

              <div className="space-y-1 text-xs tabular-nums">
                <div className="flex justify-between">
                  <span className="text-slate-600">Variabel ({viewLabel}):</span>
                  <span className="font-semibold text-emerald-700">
                    {formatDkk(varAmt, vatMode, 0)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600">Fastpris ({viewLabel}):</span>
                  <span className="font-semibold text-blue-700">
                    {formatDkk(fixAmt, vatMode, 0)}
                  </span>
                </div>
                <div className="flex justify-between text-[11px] text-slate-600">
                  <span>Gns. spotpris:</span>
                  <span>{formatOre(sc.avgSpotExMoms, vatMode, 1)}</span>
                </div>
              </div>

              <div
                className={`rounded-lg px-2.5 py-1.5 text-xs font-semibold text-center tabular-nums ${
                  isTie
                    ? "bg-slate-100 text-slate-800"
                    : varWins
                      ? "bg-emerald-100 text-emerald-900"
                      : "bg-blue-100 text-blue-900"
                }`}
              >
                {isTie
                  ? "Dødt løb"
                  : varWins
                    ? `Variabel sparer ${formatDkk(sc.diffExMoms, vatMode, 0)}`
                    : `Fastpris sparer ${formatDkk(Math.abs(sc.diffExMoms), vatMode, 0)}`}
              </div>
            </article>
          );
        })}
      </div>

      {/* Collapsible due-diligence checklist */}
      <details className="group rounded-2xl border border-slate-200 bg-white shadow-xs overflow-hidden">
        <summary className="flex min-h-11 list-none [&::-webkit-details-marker]:hidden items-center justify-between gap-3 px-4 py-3 text-left text-xs font-semibold text-slate-900 hover:bg-slate-50 cursor-pointer sm:px-5 sm:text-sm">
          <span>Tjekliste: Tager beregningen højde for alt?</span>
          <ChevronDown
            className="h-4 w-4 shrink-0 text-slate-600 transition-transform group-open:rotate-180"
            aria-hidden="true"
          />
        </summary>
        <div className="border-t border-slate-200 bg-slate-50/70 px-4 py-4 sm:px-5">
          <ol className="space-y-2.5 text-xs text-slate-700 list-decimal list-inside sm:text-sm">
            <li>
              <strong className="text-slate-900">Bindingstid:</strong> Private
              elkunder i DK må højst bindes i{" "}
              <strong>6&nbsp;mdr.</strong> efter forbrugeraftaleloven – også selv om
              selskabet markedsfører 12 eller 24&nbsp;mdr. fastpris.
            </li>
            <li>
              <strong className="text-slate-900">
                Kvartalspris vs. ægte 6–24&nbsp;mdr. fastpris:
              </strong>{" "}
              En kvartals- eller månedspris skifter løbende med markedet og giver
              ikke langsigtet beskyttelse mod et energichok. Brug derfor kun
              ægte fastprisaftaler til sammenligningen herover.
            </li>
            <li>
              <strong className="text-slate-900">
                Aconto, betalingsgebyrer og spottillæg:
              </strong>{" "}
              Beregningen medtager abonnement og spottillæg, men tjek selv
              betalingsmåde (Betalingsservice vs. gratis MobilePay/kort), evt.
              oprettelsesgebyr og acontobetaling.
            </li>
            <li>
              <strong className="text-slate-900">
                Elvarme- og elbil-refusion:
              </strong>{" "}
              I 2026–2027 giver refusionen 0&nbsp;kr. forskel pga. den midlertidige
              elafgift på ca. {formatOre(0.008, vatMode, 1)} ({vatLabel}). Refusionen er
              primært relevant i 2024–2025 og igen fra 2028+.
            </li>
            <li>
              <strong className="text-slate-900">
                Negative spotpriser og aktiv flytning af forbrug:
              </strong>{" "}
              Prognosen bevarer både din døgnrytme og eventuel flytning til
              billige døgn (smartladning) samt negative spotpriser i historiske
              profiler.
            </li>
            <li>
              <strong className="text-slate-900">Spot-ankerets usikkerhed:</strong>{" "}
              Ingen kender gas-, vejr- eller vindpriser 12–24&nbsp;mdr. frem. Brug
              knapperne <em>Anbefalet</em>, <em>3-års snit</em>, <em>Balanceret</em> og{" "}
              <em>Seneste 12&nbsp;mdr.</em> til at teste, hvor robust konklusionen er.
            </li>
          </ol>
        </div>
      </details>
    </section>
  );
});
