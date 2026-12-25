import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Building2, CheckCircle2, ChevronDown, Settings2, Zap } from "lucide-react";
import type { TariffScheduleMode } from "../hooks/elprisDataTypes.ts";
import { formatDkk, formatOre, GRID_TARIFF_PRESETS } from "../lib/engine/dk-rates.ts";
import type {
  BillViewMode,
  GridOperatorId,
  PriceArea,
  ResolvedEloverblikCharges,
  VatMode,
  WindowYears,
} from "../types/domain.ts";

interface HeaderBarProps {
  priceArea: PriceArea;
  onPriceAreaChange: (area: PriceArea) => void;
  windowYears: WindowYears;
  onWindowYearsChange: (years: WindowYears) => void;
  billView: BillViewMode;
  onBillViewChange: (view: BillViewMode) => void;
  vatMode: VatMode;
  onVatModeChange: (mode: VatMode) => void;
  gridOperatorId: GridOperatorId;
  onGridOperatorChange: (id: GridOperatorId) => void;
  gridOperatorAreaMismatch: boolean;
  tariffScheduleMode?: TariffScheduleMode;
  onTariffScheduleModeChange?: (mode: TariffScheduleMode) => void;
  eloverblikCharges?: ResolvedEloverblikCharges | null;
  onDismissEloverblikCharges?: () => void;
}

const BILL_VIEW_LABELS: Record<BillViewMode, string> = {
  energy: "Ren elpris",
  full: "Fuld elregning",
};

const VAT_LABELS: Record<VatMode, string> = {
  incl: "Inkl. moms",
  excl: "Ekskl. moms",
};

interface SegmentedOption<T extends string | number> {
  value: T;
  label: string;
}

function Segmented<T extends string | number>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: ReadonlyArray<SegmentedOption<T>>;
  onChange: (value: T) => void;
}) {
  return (
    <div
      className="inline-flex rounded-lg border border-slate-200 bg-slate-100/80 p-0.5"
      role="group"
      aria-label={label}
    >
      {options.map((opt) => {
        const active = value === opt.value;
        return (
          <button
            key={String(opt.value)}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(opt.value)}
            className={`min-h-11 min-w-11 sm:min-h-10 lg:min-h-9 lg:min-w-0 rounded-md px-2.5 lg:px-2 py-1.5 text-xs font-semibold tabular-nums whitespace-nowrap transition-colors cursor-pointer ${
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
  );
}

export function HeaderBar({
  priceArea,
  onPriceAreaChange,
  windowYears,
  onWindowYearsChange,
  billView,
  onBillViewChange,
  vatMode,
  onVatModeChange,
  gridOperatorId,
  onGridOperatorChange,
  gridOperatorAreaMismatch,
  tariffScheduleMode = "auto",
  onTariffScheduleModeChange,
  eloverblikCharges = null,
  onDismissEloverblikCharges,
}: HeaderBarProps) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const headerRef = useRef<HTMLElement | null>(null);
  const settingsBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!settingsOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (headerRef.current && !headerRef.current.contains(e.target as Node)) {
        setSettingsOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setSettingsOpen(false);
        settingsBtnRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [settingsOpen]);

  const gridOptions = GRID_TARIFF_PRESETS.filter(
    (preset) =>
      preset.area === "BOTH" || preset.area === priceArea || preset.id === gridOperatorId,
  );

  const summary = `${priceArea}\u00a0·\u00a0${BILL_VIEW_LABELS[billView].replace(" ", "\u00a0")}\u00a0·\u00a0${VAT_LABELS[vatMode].toLowerCase().replace(" ", "\u00a0")}`;

  return (
    <header
      ref={headerRef}
      className="border-b border-slate-200/90 bg-white/95 backdrop-blur-md sm:sticky sm:top-0 sm:z-30"
    >
      <div className="mx-auto max-w-6xl px-4 py-2.5 sm:px-6 sm:py-2">
        <div className="flex flex-col gap-2 lg:flex-row lg:flex-nowrap lg:items-center lg:justify-between lg:gap-4">
          <div className="flex items-center gap-2.5 min-w-0 shrink-0">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-slate-900 text-emerald-400 sm:h-10 sm:w-10">
              <Zap className="h-5 w-5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h1 className="text-lg font-bold tracking-tight text-slate-900 sm:text-xl leading-tight">
                Elpris Valg
              </h1>
              <p className="text-xs text-slate-600 lg:text-[13px] whitespace-nowrap">
                Fast eller variabel strøm – dit rigtige forbrug
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 sm:hidden">
            <Segmented
              label="Historisk periode"
              value={windowYears}
              onChange={onWindowYearsChange}
              options={[
                { value: 1, label: "1\u00a0år" },
                { value: 2, label: "2\u00a0år" },
                { value: 3, label: "3\u00a0år" },
              ]}
            />
            <button
              ref={settingsBtnRef}
              type="button"
              aria-expanded={settingsOpen}
              aria-controls="global-settings"
              onClick={() => setSettingsOpen((v) => !v)}
              className="flex min-h-11 min-w-0 flex-1 items-center justify-between gap-1.5 rounded-xl border border-slate-300 bg-slate-50 px-2.5 py-2 text-left text-xs font-medium text-slate-800 hover:bg-white cursor-pointer"
            >
              <span className="flex min-w-0 items-center gap-1.5 overflow-hidden">
                <Settings2 className="h-4 w-4 shrink-0 text-slate-600" aria-hidden="true" />
                <span className="truncate text-slate-700 tabular-nums">{summary}</span>
              </span>
              <ChevronDown
                className={`h-4 w-4 shrink-0 text-slate-600 transition-transform ${
                  settingsOpen ? "rotate-180" : ""
                }`}
                aria-hidden="true"
              />
            </button>
          </div>

          <div
            id="global-settings"
            className={`${settingsOpen ? "flex" : "hidden"} flex-wrap items-center gap-1.5 sm:flex lg:flex-nowrap`}
            role="group"
            aria-label="Globale sammenligningsindstillinger"
          >
            <Segmented
              label="Prisområde"
              value={priceArea}
              onChange={onPriceAreaChange}
              options={[
                { value: "DK1", label: "DK1 Vest" },
                { value: "DK2", label: "DK2 Øst" },
              ]}
            />
            <div className="hidden sm:inline-flex">
              <Segmented
                label="Historisk periode"
                value={windowYears}
                onChange={onWindowYearsChange}
                options={[
                  { value: 1, label: "1\u00a0år" },
                  { value: 2, label: "2\u00a0år" },
                  { value: 3, label: "3\u00a0år" },
                ]}
              />
            </div>
            <Segmented
              label="Visning: ren elpris eller fuld elregning"
              value={billView}
              onChange={onBillViewChange}
              options={[
                { value: "energy", label: BILL_VIEW_LABELS.energy },
                { value: "full", label: BILL_VIEW_LABELS.full },
              ]}
            />
            <Segmented
              label="Moms-visning"
              value={vatMode}
              onChange={onVatModeChange}
              options={[
                { value: "incl", label: VAT_LABELS.incl },
                { value: "excl", label: VAT_LABELS.excl },
              ]}
            />
          </div>
        </div>

        {billView === "full" && (
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <Building2 className="h-4 w-4 shrink-0 text-slate-600" aria-hidden="true" />
              <label htmlFor="netselskab-select" className="text-xs font-medium text-slate-700">
                Netselskab ({priceArea}):
              </label>
              <select
                id="netselskab-select"
                name="netselskab"
                value={gridOperatorId}
                onChange={(e) => onGridOperatorChange(e.target.value as GridOperatorId)}
                className="min-h-11 sm:min-h-9 rounded-lg border border-slate-500 bg-white px-2.5 py-1 text-sm font-medium text-slate-900 focus:border-slate-900"
              >
                {gridOptions.map((preset) => (
                  <option key={preset.id} value={preset.id}>
                    {preset.name}
                    {preset.area !== "BOTH" ? ` (${preset.area})` : ""}
                  </option>
                ))}
              </select>

              {!eloverblikCharges && onTariffScheduleModeChange && (
                <label htmlFor="tariff-schedule-select" className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700">
                  <span>Tarifsats:</span>
                  <select
                    id="tariff-schedule-select"
                    name="tariff-schedule"
                    value={String(tariffScheduleMode)}
                    onChange={(e) => {
                      const raw = e.target.value;
                      onTariffScheduleModeChange(
                        raw === "2027" ? 2027 : raw === "2026" ? 2026 : "auto",
                      );
                    }}
                    className="min-h-11 sm:min-h-9 rounded-lg border border-slate-400 bg-white px-2 py-1 text-xs font-medium text-slate-900"
                  >
                    <option value="auto">Automatisk (2026→2027)</option>
                    <option value="2026">2026-sats</option>
                    <option value="2027">2027-sats</option>
                  </select>
                </label>
              )}
            </div>

            {eloverblikCharges ? (
              <div className="flex flex-wrap items-center gap-2 text-xs text-emerald-900">
                <span className="inline-flex items-center gap-1 rounded-full border border-emerald-300 bg-emerald-100/80 px-2.5 py-0.5 font-semibold tabular-nums">
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-700" aria-hidden="true" />
                  Eloverblik: {eloverblikCharges.operatorLabel}
                  {eloverblikCharges.summaryRatesExMoms
                    ? ` · spids ${formatOre(eloverblikCharges.summaryRatesExMoms.peak, vatMode, 1)}`
                    : ""}
                  {eloverblikCharges.monthlySubscriptionDkkExMoms !== null
                    ? ` · ${formatDkk(eloverblikCharges.monthlySubscriptionDkkExMoms, vatMode, 0)}/md.`
                    : ""}
                </span>
                {onDismissEloverblikCharges && (
                  <button
                    type="button"
                    onClick={onDismissEloverblikCharges}
                    className="min-h-11 sm:min-h-9 px-1 underline hover:text-emerald-700 cursor-pointer"
                  >
                    Brug standardtarif
                  </button>
                )}
              </div>
            ) : gridOperatorAreaMismatch ? (
              <div
                role="status"
                className="flex flex-wrap items-center gap-1.5 text-xs text-amber-800 font-medium"
              >
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>Valgt netselskab ligger ikke i {priceArea}.</span>
                <button
                  type="button"
                  onClick={() => onGridOperatorChange(priceArea === "DK1" ? "avg_dk1" : "avg_dk2")}
                  className="min-h-11 sm:min-h-9 px-1 underline hover:text-amber-900 cursor-pointer"
                >
                  Skift til {priceArea}-gennemsnit
                </button>
              </div>
            ) : (
              <span className="text-xs text-slate-600">
                Nettarif, Energinet og elafgift er de samme uanset aftale.
              </span>
            )}
          </div>
        )}
      </div>
    </header>
  );
}
