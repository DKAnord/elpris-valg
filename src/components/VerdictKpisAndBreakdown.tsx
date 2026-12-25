import { useState } from "react";
import { ChevronDown, ChevronUp, Scale } from "lucide-react";
import { formatDkk, formatOre } from "../lib/engine/dk-rates.ts";
import type { BacktestResult, ElectricityProduct, VatMode } from "../types/domain.ts";
import { formatPct } from "./uiHelpers.ts";

export interface CaptureBadgeInfo {
  label: string;
  cls: string;
  note: string;
}

export interface VerdictKpisAndBreakdownProps {
  backtest: BacktestResult;
  vatMode: VatMode;
  vatLabel: string;
  viewLabel: string;
  avgLabel: string;
  varTotal: number;
  fixedTotal: number;
  varAvgExMoms: number;
  fixedAvgExMoms: number;
  breakEvenExMoms: number;
  hasConsumption: boolean;
  captureValid: boolean;
  spotDeltaExMoms: number;
  captureBadge: CaptureBadgeInfo;
  gridOperatorName: string;
  fixedRateLockType?: ElectricityProduct["rateLockType"];
}

export function VerdictKpisAndBreakdown({
  backtest,
  vatMode,
  vatLabel,
  viewLabel,
  avgLabel,
  varTotal,
  fixedTotal,
  varAvgExMoms,
  fixedAvgExMoms,
  breakEvenExMoms,
  hasConsumption,
  captureValid,
  spotDeltaExMoms,
  captureBadge,
  gridOperatorName,
  fixedRateLockType,
}: VerdictKpisAndBreakdownProps) {
  const [breakdownOpen, setBreakdownOpen] = useState(false);

  const fixedRateUsedExMoms = backtest.fixedEffectiveAvgRateExMoms;
  const fixedSourceText =
    backtest.fixedPriceSource === "periods"
      ? "historiske periodepriser"
      : backtest.fixedPriceSource === "flat"
        ? "én fast pris i hele perioden"
        : null;

  const nonEnergyTotal =
    backtest.gridExMoms + backtest.energinetExMoms + backtest.elafgiftExMoms;
  const spansReducedElafgift = backtest.monthly.some(
    (m) => m.monthKey.startsWith("2026-") || m.monthKey.startsWith("2027-"),
  );

  return (
    <>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-2xl border border-slate-200/90 bg-white p-4">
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

        <div className="rounded-2xl border border-slate-200/90 bg-white p-4">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-medium text-slate-600">
              Fastpris samlet ({viewLabel})
            </p>
            {(fixedRateLockType === "quarterly" || fixedRateLockType === "monthly") && (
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
              Fastpris brugt: {backtest.fixedPriceSource === "periods" ? "gns. " : ""}
              {formatOre(fixedRateUsedExMoms, vatMode, 1)} ({fixedSourceText})
            </p>
          )}
        </div>

        <div className="rounded-2xl border border-slate-200/90 bg-white p-4">
          <p className="text-xs font-medium text-slate-600">Din break-even fastpris</p>
          <p className="mt-1.5 text-2xl font-bold text-slate-900 tabular-nums">
            {hasConsumption ? formatOre(breakEvenExMoms, vatMode, 1) : "–"}
          </p>
          <p className="mt-1 text-xs text-slate-600">
            {hasConsumption
              ? `En ren fastpris (ekskl. abonnement, ${vatLabel}) under dette niveau havde slået variabel aftale inkl. abonnement.`
              : "Kræver et forbrug over 0\u00a0kWh."}
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200/90 bg-white p-4">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-medium text-slate-600">Din timing-faktor</p>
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

      <div className="rounded-2xl border border-slate-200/90 bg-white overflow-hidden">
        <button
          type="button"
          aria-expanded={breakdownOpen}
          aria-controls="non-energy-breakdown"
          onClick={() => setBreakdownOpen((v) => !v)}
          className="flex min-h-11 w-full items-center justify-between gap-3 px-4 py-3 text-left hover:bg-slate-50 transition-colors cursor-pointer sm:px-5"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <Scale className="h-4 w-4 shrink-0 text-slate-600" aria-hidden="true" />
            <span className="text-xs font-semibold text-slate-900 tabular-nums sm:text-sm">
              Nettarif, Energinet og elafgift er de samme uanset aftale (
              {formatDkk(nonEnergyTotal, vatMode, 0)} {vatLabel})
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
            className="border-t border-slate-200/80 bg-slate-50/50 px-4 py-4 sm:px-5 space-y-3.5"
          >
            <p className="text-xs text-slate-600">
              Uanset om du vælger fast eller variabel elaftale, betaler du præcis de samme beløb
              til dit netselskab (<strong>{gridOperatorName}</strong>), Energinet og staten.
              Forskellen i kroner er derfor helt identisk i »Ren elpris« og »Fuld elregning«.
            </p>
            <div className="grid grid-cols-1 divide-y divide-slate-200/80 border-t border-slate-200/80 pt-3 text-xs tabular-nums sm:grid-cols-3 sm:divide-x sm:divide-y-0">
              <div className="py-2.5 first:pt-0 sm:py-0 sm:pr-4">
                <span className="text-slate-600">Nettarif + netabonnement</span>
                <p className="mt-1 text-base font-bold text-slate-900">
                  {formatDkk(backtest.gridExMoms, vatMode, 0)}
                </p>
              </div>
              <div className="py-2.5 sm:px-4 sm:py-0">
                <span className="text-slate-600">Energinet (system + transmission)</span>
                <p className="mt-1 text-base font-bold text-slate-900">
                  {formatDkk(backtest.energinetExMoms, vatMode, 0)}
                </p>
              </div>
              <div className="pt-2.5 sm:pl-4 sm:pt-0">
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
    </>
  );
}
