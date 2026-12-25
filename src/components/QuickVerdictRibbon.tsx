import { ArrowDown } from "lucide-react";
import type { BacktestResult, BillViewMode, VatMode, WindowYears } from "../types/domain.ts";
import { dkkExMomsToDisplayDkk, formatKwh, formatNumberDa } from "./uiHelpers.ts";

export interface QuickVerdictSummary {
  winner: BacktestResult["winner"];
  badgeLabel: string;
  dotClass: string;
  badgeClass: string;
  totalDiffDkk: number;
  annualDiffDkk: number;
  monthlyDiffDkk: number;
  savingsText: string;
}

const WINNER_META: Record<
  BacktestResult["winner"],
  { badgeLabel: string; dotClass: string; badgeClass: string }
> = {
  variable: {
    badgeLabel: "Variabel vandt",
    dotClass: "bg-emerald-600",
    badgeClass: "border-emerald-200 bg-emerald-50/80 text-emerald-900",
  },
  fixed: {
    badgeLabel: "Fastpris vandt",
    dotClass: "bg-blue-600",
    badgeClass: "border-blue-200 bg-blue-50/80 text-blue-900",
  },
  tie: {
    badgeLabel: "Næsten dødt løb",
    dotClass: "bg-slate-500",
    badgeClass: "border-slate-200 bg-slate-100 text-slate-800",
  },
};

export function summarizeQuickVerdict(
  backtest: BacktestResult,
  billView: BillViewMode,
  vatMode: VatMode,
): QuickVerdictSummary {
  const varTotal = billView === "full" ? backtest.variableFullExMoms : backtest.variableEnergyExMoms;
  const fixedTotal = billView === "full" ? backtest.fixedFullExMoms : backtest.fixedEnergyExMoms;
  const totalDiffDkk = Math.abs(
    Math.round(dkkExMomsToDisplayDkk(fixedTotal, vatMode)) -
      Math.round(dkkExMomsToDisplayDkk(varTotal, vatMode)),
  );
  const months = Math.max(1, backtest.monthsCount);
  const annualDiffDkk = Math.round((totalDiffDkk * 12) / months);
  const monthlyDiffDkk = Math.round(totalDiffDkk / months);
  const annualFmt = `${formatNumberDa(annualDiffDkk, 0)}\u00a0kr./år`;
  const monthlyFmt = `ca.\u00a0${formatNumberDa(monthlyDiffDkk, 0)}\u00a0kr./md.`;
  const savingsText =
    backtest.winner === "variable"
      ? `Variabel var ${annualFmt} billigere · ${monthlyFmt}`
      : backtest.winner === "fixed"
        ? `Fastpris var ${annualFmt} billigere · ${monthlyFmt}`
        : `Næsten ens pris · ${annualFmt} i forskel`;

  return {
    winner: backtest.winner,
    ...WINNER_META[backtest.winner],
    totalDiffDkk,
    annualDiffDkk,
    monthlyDiffDkk,
    savingsText,
  };
}

export interface QuickVerdictRibbonProps {
  backtest: BacktestResult | null;
  loading: boolean;
  hasError: boolean;
  billView: BillViewMode;
  vatMode: VatMode;
  windowYears: WindowYears;
  datasetLabel: string;
  annualKwh: number;
  analysisPending?: boolean;
}

export function QuickVerdictRibbon({
  backtest,
  loading,
  hasError,
  billView,
  vatMode,
  windowYears,
  datasetLabel,
  annualKwh,
  analysisPending = false,
}: QuickVerdictRibbonProps) {
  if (!backtest) {
    if (hasError || !loading) return null;
    return (
      <div
        role="status"
        aria-live="polite"
        aria-busy="true"
        className="flex min-h-[52px] items-center justify-between gap-3 rounded-2xl border border-slate-200/90 bg-white px-4 py-2.5 sm:px-5"
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-slate-300" aria-hidden="true" />
          <span className="truncate text-xs font-medium text-slate-600">
            Henter historiske spotpriser og beregner resultat…
          </span>
        </div>
        <span className="hidden h-4 w-28 animate-pulse rounded-full bg-slate-100 sm:block" aria-hidden="true" />
      </div>
    );
  }

  const summary = summarizeQuickVerdict(backtest, billView, vatMode);
  const contextText = `${datasetLabel.replace(/^Demo:\s*/i, "")} · ${formatKwh(annualKwh, 0)}/år · ${windowYears}\u00a0år`;

  const handleJump = (e: React.MouseEvent<HTMLAnchorElement>) => {
    const target = document.getElementById("verdict-hero");
    if (!target) return;
    e.preventDefault();
    const reduce = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    target.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
  };

  return (
    <section
      aria-label="Live resultat-overblik"
      className={`rounded-2xl border border-slate-200/90 bg-white px-3.5 py-2.5 transition-opacity duration-150 sm:px-5 sm:py-3 ${analysisPending ? "opacity-75" : "opacity-100"}`}
    >
      <div className="grid grid-cols-[1fr_auto] items-center gap-x-2.5 gap-y-1.5 lg:flex lg:items-center lg:justify-between lg:gap-4">
        <span className={`inline-flex justify-self-start items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold whitespace-nowrap ${summary.badgeClass}`}>
          <span className={`h-2 w-2 shrink-0 rounded-full ${summary.dotClass}`} aria-hidden="true" />
          {summary.badgeLabel}
        </span>
        <a
          href="#verdict-hero"
          onClick={handleJump}
          className="inline-flex min-h-11 sm:min-h-9 shrink-0 items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-800 transition-colors hover:border-slate-300 hover:bg-slate-100 lg:order-3"
        >
          <span>Se fuld beregning</span>
          <ArrowDown className="h-3.5 w-3.5 shrink-0 text-slate-600" aria-hidden="true" />
        </a>
        <div className="col-span-2 flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 lg:order-2 lg:flex-1">
          <p className="text-[13px] sm:text-sm font-semibold text-slate-900 tabular-nums leading-snug">{summary.savingsText}</p>
          <span className="inline-flex max-w-full items-center truncate rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-[11px] font-medium text-slate-600 tabular-nums">{contextText}</span>
        </div>
      </div>
    </section>
  );
}
