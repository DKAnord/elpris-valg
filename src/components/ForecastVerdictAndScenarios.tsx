import { Activity, ChevronDown, ShieldAlert, ShieldCheck, Sparkles } from "lucide-react";
import { formatDkk as formatDkkRaw, formatOre as formatOreRaw } from "../lib/engine/dk-rates.ts";
import type { BillViewMode, ForecastResult, VatMode } from "../types/domain.ts";
import { FanChart, FanLegendSwatch } from "./charts/FanChart.tsx";
import { InfoTip } from "./charts/InfoTip.tsx";
import { nbsp, type VerdictKind } from "./charts/chartUtils.ts";
import { dkkExMomsToDisplayDkk, formatNumberDa, formatPct as formatPctRaw } from "./uiHelpers.ts";

const formatDkk = (v: number, vat: VatMode, d = 0) => nbsp(formatDkkRaw(v, vat, d));
const formatOre = (v: number, vat: VatMode, d = 1) => nbsp(formatOreRaw(v, vat, d));
const formatPct = (v: number, d = 1) => nbsp(formatPctRaw(v, d));
const perYear = (s: string) => nbsp(`${s}/år`);

export const VERDICT_THEME: Record<
  VerdictKind,
  { badge: string; badgeCls: string; borderCls: string; bgCls: string; Icon: typeof Sparkles }
> = {
  variable: {
    badge: "Variabel anbefales",
    badgeCls: "bg-emerald-700 text-white",
    borderCls: "border-emerald-300",
    bgCls: "bg-gradient-to-br from-emerald-50/80 via-white to-white",
    Icon: Sparkles,
  },
  fixed: {
    badge: "Fastpris bør overvejes",
    badgeCls: "bg-blue-700 text-white",
    borderCls: "border-blue-300",
    bgCls: "bg-gradient-to-br from-blue-50/80 via-white to-white",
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

export interface ForecastVerdictAndScenariosProps {
  forecast: ForecastResult;
  billView: BillViewMode;
  vatMode: VatMode;
  vatLabel: string;
  viewLabel: string;
  verdictKind: VerdictKind;
  headline: string;
  subline: string;
  bullets: string[];
  zeroConsumption: boolean;
  expectedSpotAnchorDkkExMoms: number;
  medianSpotExMoms?: number;
  fixedRateNote: string | null;
  fixedRatesDiffer: boolean;
  analysisPending: boolean;
}

export function ForecastVerdictAndScenarios({
  forecast,
  billView,
  vatMode,
  vatLabel,
  viewLabel,
  verdictKind,
  headline,
  subline,
  bullets,
  zeroConsumption,
  expectedSpotAnchorDkkExMoms,
  medianSpotExMoms,
  fixedRateNote,
  fixedRatesDiffer,
  analysisPending,
}: ForecastVerdictAndScenariosProps) {
  const recTheme = VERDICT_THEME[verdictKind];
  const RecIcon = recTheme.Icon;
  const showInterdayNote =
    forecast.interdayFlexPct !== undefined && Math.abs(forecast.interdayFlexPct) >= 1.5;

  const downside = forecast.downsideProtectionDkkYrExMoms;
  const roundedDownsideDisplay = Math.round(dkkExMomsToDisplayDkk(downside, vatMode));
  const premYr = forecast.expectedRiskPremiumDkkYrExMoms;
  const roundedPremDisplay = Math.round(dkkExMomsToDisplayDkk(premYr, vatMode));

  return (
    <>
      <div className={`space-y-4 rounded-2xl border ${recTheme.borderCls} ${recTheme.bgCls} p-5`}>
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div className="max-w-2xl space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold ${recTheme.badgeCls}`}>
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
                          Timing-faktoren (»capture ratio«) er den spotpris, du betaler i forhold til døgnets gennemsnit. 100&nbsp;% = du betaler gennemsnittet. Under 100&nbsp;% = du bruger mest strøm, når den er billig (godt for variabel). Over 100&nbsp;% = du bruger mere i dyre timer.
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
            <h3 className="text-xl font-bold leading-snug text-slate-900">{headline}</h3>
            <p className="text-sm font-semibold text-slate-800 tabular-nums">{subline}</p>
            <ul className="space-y-1.5 text-xs text-slate-700 tabular-nums sm:text-sm">
              {bullets.map((bullet, idx) => (
                <li key={idx} className="flex items-start gap-2">
                  <span aria-hidden="true" className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-slate-400" />
                  <span>{bullet}</span>
                </li>
              ))}
            </ul>
            {fixedRateNote && (
              <p className="text-xs text-slate-600 tabular-nums">
                Fastpris brugt: {fixedRateNote}
                {fixedRatesDiffer ? " – derfor kan historik og prognose give forskellige resultater." : ""}
              </p>
            )}
            {forecast.meanSimulatedSpotExMoms !== undefined && medianSpotExMoms !== undefined && (
              <p className="text-xs text-slate-600 tabular-nums">
                Simuleret gns. spotpris:{" "}
                <strong className="text-slate-800">{formatOre(forecast.meanSimulatedSpotExMoms, vatMode, 1)}</strong>{" "}
                (anker {formatOre(expectedSpotAnchorDkkExMoms, vatMode, 0)} · median/P50{" "}
                {formatOre(medianSpotExMoms, vatMode, 1)}). Elpriser har højreskæve pristoppe, så medianen ligger ofte lidt under gennemsnittet.
                {analysisPending && (
                  <span className="ml-1.5 inline-flex rounded bg-amber-100 px-1.5 py-0.5 font-medium text-amber-900">
                    Opdaterer…
                  </span>
                )}
              </p>
            )}
          </div>

          <div className="grid shrink-0 grid-cols-2 gap-x-5 gap-y-3.5 border-t border-slate-200/80 pt-4 tabular-nums lg:w-80 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-6">
            <div>
              <p className="text-xs text-slate-600">
                Fastprisens{" "}
                <span className="whitespace-nowrap">
                  merpris{" "}
                  <InfoTip label="fastprisens merpris (risikopræmie)">
                    Også kaldet risikopræmie: hvad fastpris i gennemsnit forventes at koste ekstra pr.&nbsp;år i forhold til variabel på tværs af de 600 simulerede forløb (ofte højere end median/P50 pga. højreskæve pristoppe). Negativ = fastpris er forventet billigst.
                  </InfoTip>
                </span>
              </p>
              <p className="mt-0.5 text-base font-bold text-slate-900">
                {roundedPremDisplay > 0 ? "+" : roundedPremDisplay < 0 ? "−" : ""}
                {perYear(formatDkk(roundedPremDisplay === 0 ? 0 : Math.abs(premYr), vatMode, 0))}
              </p>
            </div>
            <div>
              <p className="text-xs text-slate-600">
                Dårligt år{" "}
                <span className="whitespace-nowrap">
                  (P90){" "}
                  <InfoTip label="P10, P50 og P90" align="right">
                    P90: kun 10&nbsp;% risiko for, at det bliver dyrere end dette. P50: normalår (halvdelen af forløbene er dyrere, halvdelen billigere). P10: et billigt år – kun 10&nbsp;% af forløbene er billigere.
                  </InfoTip>
                </span>
              </p>
              {roundedDownsideDisplay > 0 ? (
                <p className="mt-0.5 text-sm font-bold text-amber-800">
                  Variabel +{perYear(formatDkk(downside, vatMode, 0))}
                  <span className="block text-xs font-normal text-slate-600">mere end fastpris</span>
                </p>
              ) : (
                <p className="mt-0.5 text-sm font-bold text-slate-900">
                  {nbsp("0 kr.")}
                  <span className="block text-xs font-normal text-slate-600">variabel er stadig ikke dyrest</span>
                </p>
              )}
            </div>
            <div className="border-t border-slate-200/70 pt-3">
              <p className="text-xs text-slate-600">Chance for at variabel er billigst</p>
              <p className="mt-0.5 text-base font-bold text-slate-900">
                {formatPct(forecast.probVariableWinsPct, 0)}
              </p>
            </div>
            <div className="border-t border-slate-200/70 pt-3">
              <p className="text-xs text-slate-600">
                Break-even{" "}
                <span className="whitespace-nowrap">
                  fastpris{" "}
                  <InfoTip label="break-even fastpris" align="right">
                    Den fastpris (energipris, {vatLabel}), hvor fast og variabel forventet koster det samme. En fastpris under dette tal er forventet billigst.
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

      <article className="space-y-3 rounded-2xl border border-slate-200/90 bg-white p-4 sm:p-5">
        <div className="flex items-start gap-2">
          <Activity className="mt-0.5 h-4 w-4 shrink-0 text-slate-600" aria-hidden="true" />
          <div className="min-w-0">
            <h3 className="text-sm font-bold text-slate-900">
              Månedlig energiomkostning – usikkerhedsbånd{" "}
              <span className="whitespace-nowrap">
                ({vatLabel}
                {billView === "full" ? ", ekskl. nettarif og afgift" : ""}){" "}
                <InfoTip label="usikkerhedsbåndet">
                  Båndet viser spændet fra P10 (billigt år) til P90 (dyrt år – kun 10&nbsp;% risiko for at det bliver dyrere).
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

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {forecast.scenarios.map((sc) => {
          const varAmt = billView === "full" ? sc.variableFullExMoms : sc.variableEnergyExMoms;
          const fixAmt = billView === "full" ? sc.fixedFullExMoms : sc.fixedEnergyExMoms;
          const roundedDiff = Math.round(dkkExMomsToDisplayDkk(sc.diffExMoms, vatMode));
          const varWins = roundedDiff > 0;
          const isTie = roundedDiff === 0;
          const isStress = sc.id === "stress2022";
          return (
            <article
              key={sc.id}
              className={`flex flex-col justify-between gap-3 rounded-2xl border p-4 ${
                isStress ? "border-amber-300 bg-amber-50/40" : "border-slate-200/90 bg-white"
              }`}
            >
              <div>
                <h4 className="text-sm font-bold text-slate-900">{sc.label}</h4>
                <p className="mt-0.5 text-xs text-slate-600">{sc.subtitle}</p>
              </div>
              <div className="space-y-1 text-xs tabular-nums">
                <div className="flex justify-between">
                  <span className="text-slate-600">Variabel ({viewLabel}):</span>
                  <span className="font-semibold text-emerald-700">{formatDkk(varAmt, vatMode, 0)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600">Fastpris ({viewLabel}):</span>
                  <span className="font-semibold text-blue-700">{formatDkk(fixAmt, vatMode, 0)}</span>
                </div>
                <div className="flex justify-between text-xs text-slate-600">
                  <span>Gns. spotpris:</span>
                  <span>{formatOre(sc.avgSpotExMoms, vatMode, 1)}</span>
                </div>
              </div>
              <div
                className={`flex items-center gap-1.5 border-t border-slate-200/80 pt-2.5 text-xs font-semibold tabular-nums ${
                  isTie ? "text-slate-700" : varWins ? "text-emerald-800" : "text-blue-800"
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`h-2 w-2 shrink-0 rounded-full ${
                    isTie ? "bg-slate-400" : varWins ? "bg-emerald-600" : "bg-blue-600"
                  }`}
                />
                <span>
                  {isTie
                    ? "Dødt løb"
                    : varWins
                      ? `Variabel sparer ${formatDkk(sc.diffExMoms, vatMode, 0)}`
                      : `Fastpris sparer ${formatDkk(Math.abs(sc.diffExMoms), vatMode, 0)}`}
                </span>
              </div>
            </article>
          );
        })}
      </div>

      <details className="group overflow-hidden rounded-2xl border border-slate-200/90 bg-white">
        <summary className="flex min-h-11 list-none items-center justify-between gap-3 px-4 py-3 text-left text-xs font-semibold text-slate-900 hover:bg-slate-50 cursor-pointer sm:px-5 sm:text-sm [&::-webkit-details-marker]:hidden">
          <span>Tjekliste: Tager beregningen højde for alt?</span>
          <ChevronDown className="h-4 w-4 shrink-0 text-slate-600 transition-transform group-open:rotate-180" aria-hidden="true" />
        </summary>
        <div className="border-t border-slate-200/80 bg-slate-50/50 px-4 py-4 sm:px-5">
          <ol className="list-inside list-decimal space-y-2.5 text-xs text-slate-700 sm:text-sm">
            <li><strong className="text-slate-900">Bindingstid:</strong> Private elkunder i DK må højst bindes i <strong>6&nbsp;mdr.</strong> efter forbrugeraftaleloven – også selv om selskabet markedsfører 12 eller 24&nbsp;mdr. fastpris.</li>
            <li><strong className="text-slate-900">Kvartalspris vs. ægte 6–24&nbsp;mdr. fastpris:</strong> En kvartals- eller månedspris skifter løbende med markedet og giver ikke langsigtet beskyttelse mod et energichok. Brug derfor kun ægte fastprisaftaler til sammenligningen herover.</li>
            <li><strong className="text-slate-900">Aconto, betalingsgebyrer og spottillæg:</strong> Beregningen medtager abonnement og spottillæg, men tjek selv betalingsmåde (Betalingsservice vs. gratis MobilePay/kort), evt. oprettelsesgebyr og acontobetaling.</li>
            <li><strong className="text-slate-900">Elvarme- og elbil-refusion:</strong> I 2026–2027 giver refusionen 0&nbsp;kr. forskel pga. den midlertidige elafgift på ca. {formatOre(0.008, vatMode, 1)} ({vatLabel}). Refusionen er primært relevant i 2024–2025 og igen fra 2028+.</li>
            <li><strong className="text-slate-900">Negative spotpriser og aktiv flytning af forbrug:</strong> Prognosen bevarer både din døgnrytme og eventuel flytning til billige døgn (smartladning) samt negative spotpriser i historiske profiler.</li>
            <li><strong className="text-slate-900">Spot-ankerets usikkerhed:</strong> Ingen kender gas-, vejr- eller vindpriser 12–24&nbsp;mdr. frem. Brug knapperne <em>Anbefalet</em>, <em>3-års snit</em>, <em>Balanceret</em> og <em>Seneste 12&nbsp;mdr.</em> til at teste, hvor robust konklusionen er.</li>
          </ol>
        </div>
      </details>
    </>
  );
}
