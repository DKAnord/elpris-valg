import { Car, Flame, Landmark, Sun, Zap } from "lucide-react";
import { formatOre as formatOreRaw } from "../lib/engine/dk-rates.ts";
import type { BillViewMode, RiskProfile, VatMode, WhatIfModifiers } from "../types/domain.ts";
import { InfoTip } from "./charts/InfoTip.tsx";
import { nbsp } from "./charts/chartUtils.ts";

const formatOre = (v: number, vat: VatMode, d = 1) => nbsp(formatOreRaw(v, vat, d));

export interface ForecastControlsPanelProps {
  billView: BillViewMode;
  vatMode: VatMode;
  vatLabel: string;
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
  modifiers: WhatIfModifiers;
  onToggleModifier: (key: keyof WhatIfModifiers) => void;
  analysisPending: boolean;
}

export function ForecastControlsPanel({
  billView,
  vatMode,
  vatLabel,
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
  modifiers,
  onToggleModifier,
  analysisPending,
}: ForecastControlsPanelProps) {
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

  const balancedSpotAvgExMoms =
    Math.round((0.5 * trailing36mSpotAvgExMoms + 0.5 * trailing12mSpotAvgExMoms) * 100) / 100;
  const anchorPresets = [
    ...(recommendedAnchorExMoms !== undefined
      ? [{ id: "recommended", label: "Anbefalet", value: recommendedAnchorExMoms }]
      : []),
    { id: "avg36", label: "3-års snit", value: Math.round(trailing36mSpotAvgExMoms * 100) / 100 },
    { id: "balanced", label: "Balanceret", value: balancedSpotAvgExMoms },
    {
      id: "avg12",
      label: nbsp("Seneste 12 mdr."),
      value: Math.round(trailing12mSpotAvgExMoms * 100) / 100,
    },
  ] as const;

  const trailingMarkerPct = Math.max(
    0,
    Math.min(100, ((trailing12mSpotAvgExMoms - 0.2) / 1.8) * 100),
  );

  return (
    <div className="space-y-4 rounded-2xl border border-slate-200/90 bg-white p-4 sm:p-5">
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div>
          <span className="mb-1.5 block text-xs font-semibold text-slate-700">Horisont</span>
          <div
            role="group"
            aria-label="Prognosehorisont"
            className="inline-flex w-full rounded-lg border border-slate-200 bg-slate-100/80 p-0.5"
          >
            {([12, 24] as const).map((h) => (
              <button
                key={h}
                type="button"
                aria-pressed={horizonMonths === h}
                onClick={() => onHorizonChange(h)}
                className={`min-h-11 sm:min-h-9 flex-1 rounded-md px-3 py-1.5 text-xs font-semibold tabular-nums cursor-pointer ${
                  horizonMonths === h
                    ? "bg-white text-slate-900 ring-1 ring-slate-200/90"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                {h}&nbsp;mdr.
              </button>
            ))}
          </div>
        </div>

        <div>
          <span className="mb-1.5 block text-xs font-semibold text-slate-700">
            Din risikoprofil
          </span>
          <div
            role="group"
            aria-label="Risikoprofil"
            className="inline-flex w-full rounded-lg border border-slate-200 bg-slate-100/80 p-0.5"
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
                className={`min-h-11 sm:min-h-9 flex-1 rounded-md px-2 py-1.5 text-xs font-semibold whitespace-nowrap cursor-pointer ${
                  riskProfile === rp
                    ? "bg-white text-slate-900 ring-1 ring-slate-200/90"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div>
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span className="inline-flex flex-wrap items-center gap-1">
              <label htmlFor="spot-anchor-slider" className="text-xs font-semibold text-slate-700">
                Forventet gns. spotpris – anker{" "}
                <span className="whitespace-nowrap">
                  ({vatLabel}){" "}
                  <InfoTip label="anker" align="right">
                    »Ankeret« er den gennemsnitlige spotpris, simuleringen tager udgangspunkt i.
                    Prisudsving omkring niveauet simuleres ud fra historikken.{" "}
                    {anchorExplanationDa
                      ? `Standard »Anbefalet«: ${anchorExplanationDa}`
                      : "Prøv knapperne for at se, hvor følsom konklusionen er."}
                  </InfoTip>
                </span>
              </label>
            </span>
            <span className="inline-flex shrink-0 items-center gap-1.5">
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
                className="absolute top-0 flex -translate-x-1/2 flex-col items-center leading-none"
                style={{ left: `${trailingMarkerPct}%` }}
              >
                <span className="text-[10px] font-bold leading-none text-emerald-700">▲</span>
              </div>
            </div>
            <p className="mb-1.5 text-xs text-slate-600 tabular-nums">
              <span className="mr-1 font-bold text-emerald-700" aria-hidden="true">
                ▲
              </span>
              Grøn markering: seneste 12&nbsp;mdr. snit (
              {formatOre(trailing12mSpotAvgExMoms, vatMode, 0)})
            </p>
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              {anchorPresets.map((preset) => {
                const active = Math.abs(expectedSpotAnchorDkkExMoms - preset.value) < 0.006;
                const oreText = formatOre(preset.value, vatMode, 0).replace(
                  /\u2060?\/\u2060?kWh/,
                  "",
                );
                return (
                  <button
                    key={preset.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onSpotAnchorChange(preset.value)}
                    className={`min-h-11 sm:min-h-9 rounded-full px-3 sm:px-2.5 py-1 text-[11px] font-semibold tabular-nums transition-colors whitespace-nowrap cursor-pointer ${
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

      <div className="space-y-2 border-t border-slate-200/80 pt-3.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="mr-1 text-xs font-semibold text-slate-700">Hvad hvis?</span>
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
                className={`inline-flex min-h-11 sm:min-h-9 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium tabular-nums transition-colors cursor-pointer ${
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
            className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900"
          >
            2028-elafgift påvirker kun <strong>Fuld elregning</strong> (og ændrer ikke forskellen
            mellem fast og variabel). Skift til Fuld elregning øverst for at se effekten.
          </p>
        )}
      </div>
    </div>
  );
}
