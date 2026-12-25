import { AlertTriangle, Scale, TrendingDown } from "lucide-react";
import { TIE_THRESHOLD_DKK_EX_MOMS, formatDkk } from "../lib/engine/dk-rates.ts";
import type {
  BacktestResult,
  BillViewMode,
  ElectricityProduct,
  VatMode,
  WindowYears,
} from "../types/domain.ts";
import {
  dkkExMomsToDisplayDkk,
  formatDateDa,
  formatKwh,
  formatNumberDa,
  formatPct,
} from "./uiHelpers.ts";
import { VerdictKpisAndBreakdown, type CaptureBadgeInfo } from "./VerdictKpisAndBreakdown.tsx";

interface VerdictHeroProps {
  backtest: BacktestResult;
  billView: BillViewMode;
  vatMode: VatMode;
  windowYears: WindowYears;
  onWindowYearsChange: (years: WindowYears) => void;
  gridOperatorName: string;
  fixedRateLockType?: ElectricityProduct["rateLockType"];
  analysisPending?: boolean;
}

const WINDOW_YEAR_OPTIONS: ReadonlyArray<{ value: WindowYears; label: string }> = [
  { value: 1, label: "1\u00a0år" },
  { value: 2, label: "2\u00a0år" },
  { value: 3, label: "3\u00a0år" },
];

function resolveCaptureBadge(
  backtest: BacktestResult,
  hasConsumption: boolean,
  captureValid: boolean,
  spotDeltaExMoms: number,
): CaptureBadgeInfo {
  if (!hasConsumption) {
    return {
      label: "Intet forbrug",
      cls: "bg-slate-100 text-slate-700 border-slate-300",
      note: "Tilføj forbrug over 0\u00a0kWh for at beregne timing-faktor.",
    };
  }
  if (captureValid) {
    if (backtest.captureRatioPct < 95) {
      return {
        label: "Stærk timing",
        cls: "bg-emerald-100 text-emerald-800 border-emerald-200",
        note: "Du bruger strøm, når den er billigst.",
      };
    }
    if (backtest.captureRatioPct > 103) {
      return {
        label: "Dyr spidslast",
        cls: "bg-amber-100 text-amber-900 border-amber-200",
        note: "Meget forbrug ligger i de dyreste timer.",
      };
    }
    return {
      label: "Gennemsnitlig timing",
      cls: "bg-slate-100 text-slate-700 border-slate-300",
      note: "Dit forbrug følger markedets døgnrytme.",
    };
  }
  if (spotDeltaExMoms < -0.01) {
    return {
      label: "Stærk timing",
      cls: "bg-emerald-100 text-emerald-800 border-emerald-200",
      note: "Du betalte mindre pr. kWh end markedssnittet (procentvis faktor vises ikke ved negativ/lav spotpris).",
    };
  }
  if (spotDeltaExMoms > 0.01) {
    return {
      label: "Dyr spidslast",
      cls: "bg-amber-100 text-amber-900 border-amber-200",
      note: "Du betalte mere pr. kWh end markedssnittet (procentvis faktor vises ikke ved negativ/lav spotpris).",
    };
  }
  return {
    label: "Gennemsnitlig timing",
    cls: "bg-slate-100 text-slate-700 border-slate-300",
    note: "Dit forbrug lå tæt på markedssnittet (procentvis faktor vises ikke ved negativ/lav spotpris).",
  };
}

export function VerdictHero({
  backtest,
  billView,
  vatMode,
  windowYears,
  onWindowYearsChange,
  gridOperatorName,
  fixedRateLockType,
  analysisPending = false,
}: VerdictHeroProps) {
  const varTotal = billView === "full" ? backtest.variableFullExMoms : backtest.variableEnergyExMoms;
  const fixedTotal = billView === "full" ? backtest.fixedFullExMoms : backtest.fixedEnergyExMoms;
  const varDisplayRounded = Math.round(dkkExMomsToDisplayDkk(varTotal, vatMode));
  const fixedDisplayRounded = Math.round(dkkExMomsToDisplayDkk(fixedTotal, vatMode));
  const displayedDiffDkk = Math.abs(fixedDisplayRounded - varDisplayRounded);
  const formattedDisplayedDiff = `${formatNumberDa(displayedDiffDkk, 0)}\u00a0kr.`;
  const diffPct = billView === "full" ? backtest.diffPctFull : backtest.diffPctEnergy;

  const vatLabel = vatMode === "incl" ? "inkl. moms" : "ekskl. moms";
  const viewLabel = billView === "full" ? "fuld elregning" : "ren elpris";
  const kwh = backtest.totalKwh;
  const hasConsumption = kwh > 0;
  const varAvgExMoms =
    billView === "full"
      ? hasConsumption
        ? backtest.variableFullExMoms / kwh
        : 0
      : (backtest.variableAvgPriceInclSubExMoms ?? backtest.effectiveVariableRateExMoms);
  const fixedAvgExMoms =
    billView === "full"
      ? hasConsumption
        ? backtest.fixedFullExMoms / kwh
        : 0
      : (backtest.fixedAvgPriceInclSubExMoms ?? backtest.effectiveFixedRateExMoms);
  const avgLabel =
    billView === "full" ? "Gns. pris (fuld elregning)" : "Gns. pris inkl. abonnement";
  const breakEvenExMoms = backtest.breakEvenEnergyRateExMoms ?? backtest.breakEvenFixedPriceExMoms;
  const formattedMonthsCount = formatNumberDa(
    backtest.monthsCount,
    Math.abs(backtest.monthsCount - Math.round(backtest.monthsCount)) < 0.05 ? 0 : 1,
  );

  const captureValid =
    hasConsumption && backtest.captureRatioValid !== false && backtest.unweightedAvgSpotExMoms > 0.01;
  const spotDeltaExMoms = backtest.weightedAvgSpotExMoms - backtest.unweightedAvgSpotExMoms;
  const captureBadge = resolveCaptureBadge(backtest, hasConsumption, captureValid, spotDeltaExMoms);

  const bannerTheme =
    backtest.winner === "variable"
      ? {
          border: "border-emerald-300",
          bg: "bg-gradient-to-br from-emerald-50/80 via-white to-white",
          badge: "bg-emerald-700 text-white",
          accentText: "text-emerald-700",
          Icon: TrendingDown,
          title: `Variabel vandt med ${formattedDisplayedDiff}`,
          sub: hasConsumption
            ? `Med variabel pris havde du sparet ${formatPct(Math.abs(diffPct), 1)} på ${viewLabel} (${vatLabel}) i perioden.`
            : `Lavere abonnement gav forskellen på ${viewLabel} (${vatLabel}) ved 0\u00a0kWh forbrug.`,
        }
      : backtest.winner === "fixed"
        ? {
            border: "border-blue-300",
            bg: "bg-gradient-to-br from-blue-50/80 via-white to-white",
            badge: "bg-blue-700 text-white",
            accentText: "text-blue-700",
            Icon: TrendingDown,
            title: `Fastpris vandt med ${formattedDisplayedDiff}`,
            sub: hasConsumption
              ? `Fastpris havde været ${formatPct(Math.abs(diffPct), 1)} billigere på ${viewLabel} (${vatLabel}) i perioden.`
              : `Lavere abonnement gav forskellen på ${viewLabel} (${vatLabel}) ved 0\u00a0kWh forbrug.`,
          }
        : {
            border: "border-slate-300",
            bg: "bg-gradient-to-br from-slate-50 via-white to-white",
            badge: "bg-slate-700 text-white",
            accentText: "text-slate-700",
            Icon: Scale,
            title: `Næsten dødt løb (${formattedDisplayedDiff} i forskel)`,
            sub: `Forskellen er under ${formatDkk(TIE_THRESHOLD_DKK_EX_MOMS, vatMode, 0)} over hele perioden (${vatLabel}).`,
          };

  const BannerIcon = bannerTheme.Icon;

  return (
    <section
      id="verdict-hero"
      aria-labelledby="verdict-heading"
      className="space-y-4 scroll-mt-28"
    >
      <p aria-live="polite" className="sr-only">
        {analysisPending ? "" : `Historisk resultat: ${bannerTheme.title}`}
      </p>

      <div className={`rounded-2xl border ${bannerTheme.border} ${bannerTheme.bg} p-5 sm:p-6`}>
        <div className="flex flex-col gap-3.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="space-y-1.5 min-w-0">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold tabular-nums ${bannerTheme.badge}`}
            >
              <BannerIcon className="h-3.5 w-3.5" aria-hidden="true" />
              Historisk resultat · {formattedMonthsCount}&nbsp;mdr.
            </span>
            <h2
              id="verdict-heading"
              className={`text-2xl font-extrabold tracking-tight tabular-nums sm:text-3xl ${bannerTheme.accentText}`}
            >
              {bannerTheme.title}
            </h2>
            <p className="text-sm text-slate-700 tabular-nums">{bannerTheme.sub}</p>
          </div>

          <div className="flex flex-col items-start gap-2 border-t border-slate-200/70 pt-3 text-xs tabular-nums shrink-0 sm:items-end sm:border-t-0 sm:pt-0">
            <div className="flex w-full items-center justify-between gap-3 sm:w-auto sm:justify-end">
              <span className="font-medium text-slate-600">Analyseperiode</span>
              <div
                role="group"
                aria-label="Vælg historisk analyseperiode"
                className="inline-flex rounded-lg border border-slate-200 bg-slate-100/80 p-0.5"
              >
                {WINDOW_YEAR_OPTIONS.map((opt) => {
                  const active = windowYears === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      aria-pressed={active}
                      onClick={() => onWindowYearsChange(opt.value)}
                      className={`min-h-11 min-w-11 sm:min-h-8 sm:min-w-0 rounded-md px-2.5 py-1 text-xs font-semibold tabular-nums whitespace-nowrap transition-colors cursor-pointer ${
                        active
                          ? "bg-white text-slate-900 ring-1 ring-slate-300/90"
                          : "text-slate-600 hover:text-slate-900"
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="flex flex-col items-start sm:items-end gap-0.5">
              <span className="font-semibold text-slate-900">
                {formatDateDa(backtest.fromUtcMs)} – {formatDateDa(backtest.toUtcMs)}
              </span>
              <span className="text-slate-600">
                Samlet forbrug:{" "}
                <strong className="text-slate-900">{formatKwh(backtest.totalKwh, 0)}</strong>
              </span>
            </div>
          </div>
        </div>

        {backtest.warnings.length > 0 && (
          <div className="mt-4 space-y-1.5" role="status" aria-live="polite">
            {backtest.warnings.map((w, idx) => (
              <div
                key={idx}
                className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900"
              >
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700" aria-hidden="true" />
                <span>{w}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      <VerdictKpisAndBreakdown
        backtest={backtest}
        vatMode={vatMode}
        vatLabel={vatLabel}
        viewLabel={viewLabel}
        avgLabel={avgLabel}
        varTotal={varTotal}
        fixedTotal={fixedTotal}
        varAvgExMoms={varAvgExMoms}
        fixedAvgExMoms={fixedAvgExMoms}
        breakEvenExMoms={breakEvenExMoms}
        hasConsumption={hasConsumption}
        captureValid={captureValid}
        spotDeltaExMoms={spotDeltaExMoms}
        captureBadge={captureBadge}
        gridOperatorName={gridOperatorName}
        fixedRateLockType={fixedRateLockType}
      />
    </section>
  );
}
