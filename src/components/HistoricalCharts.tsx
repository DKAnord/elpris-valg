import { memo, useState } from "react";
import { BarChart3, Clock, Grid3X3 } from "lucide-react";
import type { BacktestResult, BillViewMode, VatMode } from "../types/domain";
import { formatOre } from "../lib/engine/dk-rates";
import { MonthlyChart, COLOR_FIX, COLOR_VAR, type MonthlyMode } from "./charts/MonthlyChart";
import { DiurnalChart } from "./charts/DiurnalChart";
import { LockInGrid } from "./charts/LockInGrid";
import { InfoTip } from "./charts/InfoTip";
import { nbsp } from "./charts/chartUtils";

interface HistoricalChartsProps {
  backtest: BacktestResult;
  billView: BillViewMode;
  vatMode: VatMode;
}

type LockInDuration = 6 | 12;

function Toggle<T extends string | number>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: ReadonlyArray<readonly [T, string]>;
  onChange: (v: T) => void;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="inline-flex rounded-lg border border-slate-200 bg-slate-100/80 p-0.5 self-start sm:self-auto"
    >
      {options.map(([v, text]) => (
        <button
          key={String(v)}
          type="button"
          aria-pressed={value === v}
          onClick={() => onChange(v)}
          className={`min-h-11 sm:min-h-9 rounded-md px-2.5 py-1 text-xs font-semibold cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 ${
            value === v
              ? "bg-white text-slate-900 shadow-xs"
              : "text-slate-600 hover:text-slate-900"
          }`}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

function LegendSwatch({ kind }: { kind: "var" | "fix" | "fixLine" | "peak" | "spot" }) {
  if (kind === "var") {
    return <span aria-hidden="true" className="inline-block h-2.5 w-2.5 rounded-sm align-middle" style={{ background: COLOR_VAR }} />;
  }
  if (kind === "fix") {
    return (
      <span
        aria-hidden="true"
        className="inline-block h-2.5 w-2.5 rounded-sm align-middle"
        style={{
          border: `1px solid ${COLOR_FIX}`,
          background: `repeating-linear-gradient(45deg, ${COLOR_FIX} 0 2px, rgba(29,78,216,0.45) 2px 4px)`,
        }}
      />
    );
  }
  if (kind === "peak") {
    return <span aria-hidden="true" className="inline-block h-2.5 w-2.5 rounded-sm align-middle bg-amber-100 ring-1 ring-amber-300" />;
  }
  if (kind === "spot") {
    return <span aria-hidden="true" className="inline-block h-0.5 w-4 align-middle bg-slate-900" />;
  }
  return <span aria-hidden="true" className="inline-block w-4 border-t-2 border-dashed align-middle" style={{ borderColor: COLOR_FIX }} />;
}

export const HistoricalCharts = memo(function HistoricalCharts({
  backtest,
  billView,
  vatMode,
}: HistoricalChartsProps) {
  const [monthlyMode, setMonthlyMode] = useState<MonthlyMode>("monthly");
  const [lockInDuration, setLockInDuration] = useState<LockInDuration>(12);

  const vatLabel = vatMode === "incl" ? "inkl. moms" : "ekskl. moms";
  const viewLabel = billView === "full" ? "Fuld elregning" : "ren elpris";

  const fixedRate = backtest.fixedEffectiveAvgRateExMoms;
  const fixedSourceText =
    backtest.fixedPriceSource === "periods"
      ? `Fastprisen i historikken er produktets faktiske kvartals-/periodepriser${
          fixedRate !== undefined ? ` (gns. ${formatOre(fixedRate, vatMode, 1)})` : ""
        }.`
      : backtest.fixedPriceSource === "flat"
        ? `Fastprisen i historikken er den indtastede pris${
            fixedRate !== undefined ? ` (${formatOre(fixedRate, vatMode, 1)})` : ""
          } i hele perioden.`
        : null;

  const lockInWindows = lockInDuration === 6 ? backtest.lockIn6m : backtest.lockIn12m;
  const varWinCount = lockInWindows.filter((w) => w.winner === "variable").length;
  const fixedWinCount = lockInWindows.filter((w) => w.winner === "fixed").length;
  const tieCount = lockInWindows.length - varWinCount - fixedWinCount;

  return (
    <section aria-labelledby="historical-charts-heading" className="space-y-4 scroll-mt-28">
      <div>
        <h2 id="historical-charts-heading" className="text-base font-semibold text-slate-900">
          3. Historisk gennemgang
        </h2>
        <p className="mt-0.5 text-xs text-slate-600 sm:text-sm">
          Se hvordan priser og dit forbrugsmønster har påvirket regningen måned
          for måned og time for time.
        </p>
      </div>

      {/* CHART 1: Monthly costs / cumulative difference */}
      <article className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs sm:p-5 space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex items-start gap-2 min-w-0">
            <BarChart3 className="mt-0.5 h-4 w-4 shrink-0 text-slate-600" aria-hidden="true" />
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-slate-900">
                {monthlyMode === "monthly"
                  ? `Månedlige omkostninger (${viewLabel}, ${vatLabel})`
                  : `Samlet forskel over tid (${vatLabel})`}
              </h3>
              <p className="text-xs text-slate-600">
                {monthlyMode === "monthly" ? (
                  <>
                    <LegendSwatch kind="var" /> Variabel aftale (fyldt) ·{" "}
                    <LegendSwatch kind="fix" /> Fastpris-aftale (skraveret)
                  </>
                ) : (
                  <>
                    Over 0{"\u00a0"}kr. (↑, <LegendSwatch kind="var" /> fuld linje) =
                    variabel har været billigst samlet · Under 0{"\u00a0"}kr. (↓,{" "}
                    <LegendSwatch kind="fixLine" /> stiplet) = fastpris
                  </>
                )}
              </p>
              {fixedSourceText && (
                <p className="mt-0.5 text-[11px] text-slate-600">{nbsp(fixedSourceText)}</p>
              )}
            </div>
          </div>
          <Toggle
            label="Månedsvisning"
            value={monthlyMode}
            onChange={setMonthlyMode}
            options={[
              ["monthly", "Månedlige omkostninger"],
              ["cumulative", "Samlet forskel over tid"],
            ] as const}
          />
        </div>

        <MonthlyChart
          rows={backtest.monthly}
          billView={billView}
          vatMode={vatMode}
          mode={monthlyMode}
        />
      </article>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* CHART 2: Diurnal */}
        <article className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs sm:p-5 space-y-3 min-w-0">
          <div className="flex items-start gap-2 min-w-0">
            <Clock className="mt-0.5 h-4 w-4 shrink-0 text-slate-600" aria-hidden="true" />
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-slate-900">Døgnprofil (kl.&nbsp;00–24)</h3>
              <p className="text-xs text-slate-600">
                <LegendSwatch kind="var" /> Søjler: gns. forbrug pr. time (kWh, venstre
                akse) · <LegendSwatch kind="spot" /> Kurve: spotpris (øre/kWh, {vatLabel},
                højre akse) · <LegendSwatch kind="peak" /> Gul zone: kogespids kl.&nbsp;17–21
              </p>
            </div>
          </div>
          <DiurnalChart diurnal={backtest.diurnal} vatMode={vatMode} />
        </article>

        {/* CHART 3: Lock-in grid */}
        <article className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs sm:p-5 space-y-3 min-w-0">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="flex items-start gap-2 min-w-0">
              <Grid3X3 className="mt-0.5 h-4 w-4 shrink-0 text-slate-600" aria-hidden="true" />
              <div className="min-w-0">
                <h3 className="text-sm font-bold text-slate-900">
                  Hvad hvis du havde bundet i måned{" "}
                  <span className="whitespace-nowrap">
                    X?{" "}
                    <InfoTip label="Bindingsperioder">
                      Hver celle viser, hvad der var sket, hvis du havde valgt fastpris i{" "}
                      {lockInDuration}&nbsp;mdr. fra den måned, sammenlignet med variabel i
                      samme periode (energipris, {vatLabel}).
                    </InfoTip>
                  </span>
                </h3>
                <p className="text-xs text-slate-600 tabular-nums">
                  Variabel billigst i {varWinCount} af {lockInWindows.length}{" "}
                  perioder · fastpris i {fixedWinCount}
                  {tieCount > 0 ? ` · uafgjort i ${tieCount}` : ""}
                </p>
              </div>
            </div>
            <Toggle
              label="Bindingslængde"
              value={lockInDuration}
              onChange={setLockInDuration}
              options={[
                [6, "6\u00a0mdr."],
                [12, "12\u00a0mdr."],
              ] as const}
            />
          </div>

          {lockInWindows.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs text-slate-600">
              Der er ikke nok hele måneder i det valgte vindue til at beregne{" "}
              {lockInDuration}-måneders bindingsperioder. Vælg en længere historisk
              periode øverst (fx 2 eller 3&nbsp;år).
            </div>
          ) : (
            <LockInGrid
              key={lockInDuration}
              windows={lockInWindows}
              vatMode={vatMode}
              durationMonths={lockInDuration}
            />
          )}
        </article>
      </div>
    </section>
  );
});
