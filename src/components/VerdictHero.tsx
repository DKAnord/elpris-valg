import { useState } from "react";
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Scale,
  TrendingDown,
} from "lucide-react";
import type {
  BacktestResult,
  BillViewMode,
  ElectricityProduct,
  VatMode,
  WindowYears,
} from "../types/domain";
import { TIE_THRESHOLD_DKK_EX_MOMS, formatDkk, formatOre } from "../lib/engine/dk-rates";
import {
  dkkExMomsToDisplayDkk,
  formatDateDa,
  formatKwh,
  formatNumberDa,
  formatPct,
} from "./uiHelpers";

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
  const [breakdownOpen, setBreakdownOpen] = useState(false);

  const varTotal =
    billView === "full"
      ? backtest.variableFullExMoms
      : backtest.variableEnergyExMoms;
  const fixedTotal =
    billView === "full"
      ? backtest.fixedFullExMoms
      : backtest.fixedEnergyExMoms;
  // Round displayed totals first so headline savings always equals displayed Fixed − Variable.
  const varDisplayRounded = Math.round(dkkExMomsToDisplayDkk(varTotal, vatMode));
  const fixedDisplayRounded = Math.round(dkkExMomsToDisplayDkk(fixedTotal, vatMode));
  const displayedDiffDkk = Math.abs(fixedDisplayRounded - varDisplayRounded);
  const formattedDisplayedDiff = `${formatNumberDa(displayedDiffDkk, 0)}\u00a0kr.`;
  const diffPct =
    billView === "full" ? backtest.diffPctFull : backtest.diffPctEnergy;

  const vatLabel = vatMode === "incl" ? "inkl. moms" : "ekskl. moms";
  const viewLabel = billView === "full" ? "fuld elregning" : "ren elpris";
  const kwh = backtest.totalKwh;
  const hasConsumption = kwh > 0;
  // "Gns. pris" is consistently defined as total for the selected view / kWh:
  // ren elpris = energy + supplier subscription; fuld elregning = whole bill.
  const varAvgExMoms =
    billView === "full"
      ? hasConsumption
        ? backtest.variableFullExMoms / kwh
        : 0
      : backtest.variableAvgPriceInclSubExMoms ?? backtest.effectiveVariableRateExMoms;
  const fixedAvgExMoms =
    billView === "full"
      ? hasConsumption
        ? backtest.fixedFullExMoms / kwh
        : 0
      : backtest.fixedAvgPriceInclSubExMoms ?? backtest.effectiveFixedRateExMoms;
  const avgLabel =
    billView === "full" ? "Gns. pris (fuld elregning)" : "Gns. pris inkl. abonnement";
  const breakEvenExMoms =
    backtest.breakEvenEnergyRateExMoms ?? backtest.breakEvenFixedPriceExMoms;
  const fixedRateUsedExMoms = backtest.fixedEffectiveAvgRateExMoms;
  const fixedSourceText =
    backtest.fixedPriceSource === "periods"
      ? "historiske periodepriser"
      : backtest.fixedPriceSource === "flat"
        ? "én fast pris i hele perioden"
        : null;
  const formattedMonthsCount = formatNumberDa(
    backtest.monthsCount,
    Math.abs(backtest.monthsCount - Math.round(backtest.monthsCount)) < 0.05
      ? 0
      : 1,
  );

  const captureValid =
    hasConsumption &&
    backtest.captureRatioValid !== false &&
    backtest.unweightedAvgSpotExMoms > 0.01;
  const spotDeltaExMoms =
    backtest.weightedAvgSpotExMoms - backtest.unweightedAvgSpotExMoms;

  const captureBadge = !hasConsumption
    ? {
        label: "Intet forbrug",
        cls: "bg-slate-100 text-slate-700 border-slate-300",
        note: "Tilføj forbrug over 0\u00a0kWh for at beregne timing-faktor.",
      }
    : captureValid
      ? backtest.captureRatioPct < 95
        ? {
            label: "Stærk timing",
            cls: "bg-emerald-100 text-emerald-800 border-emerald-200",
            note: "Du bruger strøm, når den er billigst.",
          }
        : backtest.captureRatioPct > 103
          ? {
              label: "Dyr spidslast",
              cls: "bg-amber-100 text-amber-900 border-amber-200",
              note: "Meget forbrug ligger i de dyreste timer.",
            }
          : {
              label: "Gennemsnitlig timing",
              cls: "bg-slate-100 text-slate-700 border-slate-300",
              note: "Dit forbrug følger markedets døgnrytme.",
            }
      : spotDeltaExMoms < -0.01
        ? {
            label: "Stærk timing",
            cls: "bg-emerald-100 text-emerald-800 border-emerald-200",
            note: "Du betalte mindre pr. kWh end markedssnittet (procentvis faktor vises ikke ved negativ/lav spotpris).",
          }
        : spotDeltaExMoms > 0.01
          ? {
              label: "Dyr spidslast",
              cls: "bg-amber-100 text-amber-900 border-amber-200",
              note: "Du betalte mere pr. kWh end markedssnittet (procentvis faktor vises ikke ved negativ/lav spotpris).",
            }
          : {
              label: "Gennemsnitlig timing",
              cls: "bg-slate-100 text-slate-700 border-slate-300",
              note: "Dit forbrug lå tæt på markedssnittet (procentvis faktor vises ikke ved negativ/lav spotpris).",
            };

  const bannerTheme =
    backtest.winner === "variable"
      ? {
          border: "border-emerald-300",
          bg: "bg-gradient-to-br from-emerald-50 via-white to-white",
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
            bg: "bg-gradient-to-br from-blue-50 via-white to-white",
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
  const nonEnergyTotal =
    backtest.gridExMoms + backtest.energinetExMoms + backtest.elafgiftExMoms;
  const spansReducedElafgift = backtest.monthly.some(
    (m) => m.monthKey.startsWith("2026-") || m.monthKey.startsWith("2027-"),
  );

  return (
    <section
      aria-labelledby="verdict-heading"
      className="space-y-4 scroll-mt-28"
    >
      <p aria-live="polite" className="sr-only">
        {analysisPending ? "" : `Historisk resultat: ${bannerTheme.title}`}
      </p>
      {/* Winner banner */}
      <div
        className={`rounded-2xl border ${bannerTheme.border} ${bannerTheme.bg} p-5 shadow-xs sm:p-6`}
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="space-y-1.5 min-w-0">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold ${bannerTheme.badge}`}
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
            <p className="text-sm text-slate-700">{bannerTheme.sub}</p>
          </div>

          <div className="flex flex-col items-start sm:items-end gap-2 rounded-xl border border-slate-200/80 bg-white/90 px-4 py-3 text-xs tabular-nums shrink-0">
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
                      className={`min-h-11 min-w-11 sm:min-h-8 sm:min-w-0 rounded-md px-2.5 py-1 text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer ${
                        active
                          ? "bg-white text-slate-900 shadow-xs ring-1 ring-slate-400"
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
                <strong className="text-slate-900">
                  {formatKwh(backtest.totalKwh, 0)}
                </strong>
              </span>
            </div>
          </div>
        </div>

        {/* Engine warnings if any */}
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

      {/* 4 KPI Cards */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
          <p className="text-xs font-medium text-slate-600">
            Variabel samlet ({viewLabel})
          </p>
          <p className="mt-1.5 text-2xl font-bold text-emerald-700 tabular-nums">
            {formatDkk(varTotal, vatMode, 0)}
          </p>
          <p className="mt-1 text-xs text-slate-600 tabular-nums">
            {hasConsumption
              ? `${avgLabel}: ${formatOre(varAvgExMoms, vatMode, 1)}`
              : "Ingen kWh-pris ved 0\u00a0kWh forbrug"}
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-medium text-slate-600">
              Fastpris samlet ({viewLabel})
            </p>
            {(fixedRateLockType === "quarterly" ||
              fixedRateLockType === "monthly") && (
              <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-900 whitespace-nowrap">
                {fixedRateLockType === "quarterly" ? "Kvartalspris" : "Månedspris"}
              </span>
            )}
          </div>
          <p className="mt-1.5 text-2xl font-bold text-blue-700 tabular-nums">
            {formatDkk(fixedTotal, vatMode, 0)}
          </p>
          <p className="mt-1 text-xs text-slate-600 tabular-nums">
            {hasConsumption
              ? `${avgLabel}: ${formatOre(fixedAvgExMoms, vatMode, 1)}`
              : "Ingen kWh-pris ved 0\u00a0kWh forbrug"}
          </p>
          {fixedRateUsedExMoms !== undefined && fixedSourceText && (
            <p className="mt-0.5 text-xs text-slate-600 tabular-nums">
              Fastpris brugt:{" "}
              {backtest.fixedPriceSource === "periods" ? "gns. " : ""}
              {formatOre(fixedRateUsedExMoms, vatMode, 1)} ({fixedSourceText})
            </p>
          )}
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
          <p className="text-xs font-medium text-slate-600">
            Din break-even fastpris
          </p>
          <p className="mt-1.5 text-2xl font-bold text-slate-900 tabular-nums">
            {hasConsumption ? formatOre(breakEvenExMoms, vatMode, 1) : "–"}
          </p>
          <p className="mt-1 text-xs text-slate-600">
            {hasConsumption
              ? `En ren fastpris (ekskl. abonnement, ${vatLabel}) under dette niveau havde slået variabel aftale inkl. abonnement.`
              : "Kræver et forbrug over 0\u00a0kWh."}
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-medium text-slate-600">
              Din timing-faktor
            </p>
            <span
              className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap ${captureBadge.cls}`}
            >
              {captureBadge.label}
            </span>
          </div>
          <p className="mt-1.5 text-2xl font-bold text-slate-900 tabular-nums">
            {!hasConsumption
              ? "–"
              : captureValid
                ? formatPct(backtest.captureRatioPct, 1)
                : `${spotDeltaExMoms < 0 ? "\u2212" : spotDeltaExMoms > 0 ? "+" : ""}${formatOre(Math.abs(spotDeltaExMoms), vatMode, 1)}`}
          </p>
          <p className="mt-1 text-xs text-slate-600">
            {captureValid ? "100\u00a0% = gennemsnit, lavere er bedre. " : ""}
            {captureBadge.note}
          </p>
          {hasConsumption && (
            <p className="mt-0.5 text-xs text-slate-600 tabular-nums">
              Din spotpris {formatOre(backtest.weightedAvgSpotExMoms, vatMode, 1)} vs. markedssnit{" "}
              {formatOre(backtest.unweightedAvgSpotExMoms, vatMode, 1)}
            </p>
          )}
        </div>
      </div>

      {/* Collapsible breakdown of costs that are identical for both contracts */}
      <div className="rounded-2xl border border-slate-200 bg-white shadow-xs overflow-hidden">
        <button
          type="button"
          aria-expanded={breakdownOpen}
          aria-controls="non-energy-breakdown"
          onClick={() => setBreakdownOpen((v) => !v)}
          className="flex min-h-11 w-full items-center justify-between gap-3 px-4 py-3 text-left hover:bg-slate-50 transition-colors cursor-pointer sm:px-5"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <Scale className="h-4 w-4 shrink-0 text-slate-600" aria-hidden="true" />
            <span className="text-xs font-semibold text-slate-900 sm:text-sm">
              Nettarif, Energinet og elafgift er de samme uanset aftale ({formatDkk(nonEnergyTotal, vatMode, 0)} {vatLabel})
            </span>
          </div>
          {breakdownOpen ? (
            <ChevronUp className="h-4 w-4 shrink-0 text-slate-600" aria-hidden="true" />
          ) : (
            <ChevronDown className="h-4 w-4 shrink-0 text-slate-600" aria-hidden="true" />
          )}
        </button>

        {breakdownOpen && (
          <div
            id="non-energy-breakdown"
            className="border-t border-slate-200 bg-slate-50/70 px-4 py-4 sm:px-5 space-y-3"
          >
            <p className="text-xs text-slate-600">
              Uanset om du vælger fast eller variabel elaftale, betaler du præcis
              de samme beløb til dit netselskab (<strong>{gridOperatorName}</strong>),
              Energinet og staten. Forskellen i kroner er derfor helt identisk i
              »Ren elpris« og »Fuld elregning«.
            </p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 text-xs tabular-nums">
              <div className="rounded-xl border border-slate-200 bg-white p-3">
                <span className="text-slate-600">Nettarif + netabonnement</span>
                <p className="mt-1 text-base font-bold text-slate-900">
                  {formatDkk(backtest.gridExMoms, vatMode, 0)}
                </p>
              </div>
              <div className="rounded-xl border border-slate-200 bg-white p-3">
                <span className="text-slate-600">
                  Energinet (system + transmission)
                </span>
                <p className="mt-1 text-base font-bold text-slate-900">
                  {formatDkk(backtest.energinetExMoms, vatMode, 0)}
                </p>
              </div>
              <div className="rounded-xl border border-slate-200 bg-white p-3">
                <span className="text-slate-600">Elafgift</span>
                <p className="mt-1 text-base font-bold text-slate-900">
                  {formatDkk(backtest.elafgiftExMoms, vatMode, 0)}
                </p>
                <p className="mt-0.5 text-[11px] text-slate-600">
                  {spansReducedElafgift
                    ? `Inkl. nedsat sats på ${formatOre(0.008, vatMode, 1)} ${vatLabel} i 2026–2027`
                    : "Beregnet med de gældende historiske satser for perioden"}
                </p>
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
