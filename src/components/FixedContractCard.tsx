import type { RefObject } from "react";
import { CalendarClock, Check, Info, RotateCcw, SlidersHorizontal } from "lucide-react";
import { formatOre } from "../lib/engine/dk-rates.ts";
import type {
  BacktestResult,
  ElectricityProduct,
  FixedContractConfig,
  PriceArea,
  VatMode,
} from "../types/domain.ts";
import {
  FIXED_RATE_RULE,
  IntroNote,
  NumberField,
  SUBSCRIPTION_RULE,
  countPeriodsForArea,
  formatCheapestChipTerm,
  formatProductMetaLine,
} from "./ContractInputs.tsx";
import {
  FixedProductPicker,
  type FixedGroupsView,
  type FixedProductGroup,
} from "./FixedProductPicker.tsx";
import {
  displayDkkToDkkExMoms,
  displayOreToDkkExMoms,
  dkkExMomsToDisplayDkk,
  dkkExMomsToDisplayOre,
  latestPeriodAmount,
} from "./uiHelpers.ts";

export type { FixedGroupsView, FixedProductGroup };

const FIXED_QUICK_PRESETS_ORE: Record<VatMode, readonly number[]> = {
  incl: [120, 150, 175, 195],
  excl: [96, 120, 140, 156],
};

const chipBase =
  "inline-flex min-h-11 items-center gap-1 rounded-full px-3 py-1.5 text-xs font-semibold tabular-nums transition-colors cursor-pointer";

export interface FixedContractCardProps {
  priceArea: PriceArea;
  vatMode: VatMode;
  vatLabel: string;
  subDecimals: 0 | 1;
  productsLoading: boolean;
  fixedContract: FixedContractConfig;
  fixedGroups: FixedGroupsView;
  fixedSearch: string;
  onFixedSearchChange: (q: string) => void;
  fixedPickerOpen: boolean;
  onTogglePicker: () => void;
  onSelectProduct: (product: ElectricityProduct) => void;
  onApplyCustom: (patch: Partial<FixedContractConfig>, label: string) => void;
  onToggleHistoricalPeriods: (checked: boolean) => void;
  cheapestFixedTermProduct?: ElectricityProduct | null;
  lastFixedProduct: ElectricityProduct | null;
  isBenchmarkProduct: (product: ElectricityProduct) => boolean;
  backtest?: BacktestResult | null;
  pickerWrapRef: RefObject<HTMLDivElement | null>;
  triggerRef: RefObject<HTMLButtonElement | null>;
}

export function FixedContractCard({
  priceArea,
  vatMode,
  vatLabel,
  subDecimals,
  productsLoading,
  fixedContract,
  fixedGroups,
  fixedSearch,
  onFixedSearchChange,
  fixedPickerOpen,
  onTogglePicker,
  onSelectProduct,
  onApplyCustom,
  onToggleHistoricalPeriods,
  cheapestFixedTermProduct,
  lastFixedProduct,
  isBenchmarkProduct,
  backtest,
  pickerWrapRef,
  triggerRef,
}: FixedContractCardProps) {
  const selectedProduct = fixedContract.mode === "product" ? (fixedContract.product ?? null) : null;
  const periodCount = selectedProduct ? countPeriodsForArea(selectedProduct, priceArea) : 0;
  const periodNoun =
    selectedProduct?.rateLockType === "monthly"
      ? "månedspriser"
      : selectedProduct?.rateLockType === "quarterly"
        ? "kvartalspriser"
        : "periodepriser";
  const usesHistoricalPeriods = periodCount > 1 && fixedContract.useHistoricalPeriods;
  const historicalAvgExMoms =
    backtest?.fixedPriceSource === "periods" ? backtest.fixedEffectiveAvgRateExMoms : undefined;
  const forecastRateText = formatOre(fixedContract.fixedPriceDkkExMoms, vatMode, 1);
  const presets = FIXED_QUICK_PRESETS_ORE[vatMode];
  const canRestoreProduct = fixedContract.mode === "custom" && lastFixedProduct !== null;
  const cheapestRate = cheapestFixedTermProduct
    ? latestPeriodAmount(cheapestFixedTermProduct.fixedPricePeriods, priceArea, 0.88)
    : null;

  return (
    <article className="flex flex-col gap-4 rounded-2xl border border-blue-200/80 bg-white p-4 sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-blue-700" aria-hidden="true" />
            <h3 className="text-sm font-bold text-slate-900">Fastpris-aftale</h3>
          </div>
          <p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs font-medium text-blue-800">
            <span className="break-words">{fixedContract.label}</span>
            {selectedProduct?.rateLockType === "quarterly" && (
              <span className="shrink-0 rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-semibold text-amber-900">
                Kvartalspris
              </span>
            )}
            {selectedProduct?.rateLockType === "monthly" && (
              <span className="shrink-0 rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-semibold text-amber-900">
                Månedspris
              </span>
            )}
          </p>
          {selectedProduct && (
            <p className="mt-0.5 text-xs text-slate-600 tabular-nums break-words">
              {formatProductMetaLine(selectedProduct, vatMode)}
            </p>
          )}
        </div>
        <button
          type="button"
          aria-pressed={fixedContract.mode === "custom"}
          onClick={() => onApplyCustom({}, "Eget fastpristilbud")}
          className={`inline-flex min-h-11 shrink-0 items-center gap-1 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
            fixedContract.mode === "custom"
              ? "border-blue-700 bg-blue-50 text-blue-900"
              : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
          }`}
        >
          <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
          Eget tilbud
        </button>
      </div>

      <FixedProductPicker
        priceArea={priceArea}
        vatMode={vatMode}
        subDecimals={subDecimals}
        productsLoading={productsLoading}
        selectedProductId={fixedContract.productId}
        fixedGroups={fixedGroups}
        fixedSearch={fixedSearch}
        onFixedSearchChange={onFixedSearchChange}
        fixedPickerOpen={fixedPickerOpen}
        onTogglePicker={onTogglePicker}
        onSelectProduct={onSelectProduct}
        pickerWrapRef={pickerWrapRef}
        triggerRef={triggerRef}
      />

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <NumberField
          name="fixed-rate"
          label={`Fastpris (øre/kWh ${vatLabel})`}
          accent="blue"
          decimals={1}
          rule={FIXED_RATE_RULE}
          displayValue={dkkExMomsToDisplayOre(fixedContract.fixedPriceDkkExMoms, vatMode)}
          onCommit={(num) =>
            onApplyCustom(
              { fixedPriceDkkExMoms: displayOreToDkkExMoms(num, vatMode) },
              "Eget fastpristilbud",
            )
          }
        />
        <NumberField
          name="fixed-subscription"
          label={`Abonnement (kr./md. ${vatLabel})`}
          accent="blue"
          decimals={subDecimals}
          rule={SUBSCRIPTION_RULE}
          displayValue={dkkExMomsToDisplayDkk(fixedContract.subscriptionMonthlyDkkExMoms, vatMode)}
          onCommit={(num) =>
            onApplyCustom(
              { subscriptionMonthlyDkkExMoms: displayDkkToDkkExMoms(num, vatMode) },
              "Eget fastpristilbud",
            )
          }
        />
      </div>

      {selectedProduct && <IntroNote product={selectedProduct} vatMode={vatMode} />}

      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Hurtigvalg af fastpris">
        <span className="text-xs text-slate-600">Hurtigvalg ({vatLabel}):</span>
        {presets.map((oreDisplay) => {
          const exMoms = displayOreToDkkExMoms(oreDisplay, vatMode);
          const active =
            fixedContract.mode === "custom" &&
            Math.abs(fixedContract.fixedPriceDkkExMoms - exMoms) < 0.002;
          return (
            <button
              key={oreDisplay}
              type="button"
              aria-pressed={active}
              aria-label={`Fastpris ${oreDisplay} øre per kWh ${vatLabel}`}
              onClick={() => onApplyCustom({ fixedPriceDkkExMoms: exMoms }, "Egen fastpris")}
              className={`${chipBase} ${
                active
                  ? "bg-blue-700 text-white ring-2 ring-blue-300"
                  : "border border-slate-300 bg-slate-50 text-slate-800 hover:border-blue-400 hover:bg-blue-50"
              }`}
            >
              {active && <Check className="h-3.5 w-3.5" aria-hidden="true" />}
              {oreDisplay}{"\u00a0"}øre
            </button>
          );
        })}
        {cheapestFixedTermProduct && cheapestRate !== null && (() => {
          const active = fixedContract.productId === cheapestFixedTermProduct.id;
          return (
            <button
              type="button"
              aria-pressed={active}
              onClick={() => onSelectProduct(cheapestFixedTermProduct)}
              title={`${cheapestFixedTermProduct.company} – ${cheapestFixedTermProduct.name}`}
              className={`${chipBase} ${
                active
                  ? "bg-blue-700 text-white ring-2 ring-blue-300"
                  : "border border-blue-300 bg-blue-50 text-blue-900 hover:border-blue-500 hover:bg-blue-100"
              }`}
            >
              {active && <Check className="h-3.5 w-3.5" aria-hidden="true" />}
              Billigste fastpris ({formatCheapestChipTerm(cheapestFixedTermProduct)},{" "}
              {formatOre(cheapestRate, vatMode, 0).replace("/kWh", "")})
            </button>
          );
        })()}
      </div>

      <div className="space-y-2 border-t border-slate-200/80 pt-3 text-xs text-slate-700">
        {periodCount > 1 && (
          <label
            htmlFor="fixed-use-historical-periods"
            className="flex min-h-11 items-center justify-between gap-3 cursor-pointer"
          >
            <span className="flex items-center gap-2">
              <CalendarClock className="h-4 w-4 shrink-0 text-blue-700" aria-hidden="true" />
              <span>
                Brug historiske {periodNoun}
                <span className="ml-1.5 inline-flex rounded-full border border-blue-200 bg-blue-50/70 px-2 py-0.5 text-[11px] font-semibold text-blue-800 tabular-nums">
                  {periodCount} perioder matchet
                </span>
              </span>
            </span>
            <input
              id="fixed-use-historical-periods"
              name="fixed-use-historical-periods"
              type="checkbox"
              checked={fixedContract.useHistoricalPeriods}
              onChange={(e) => onToggleHistoricalPeriods(e.target.checked)}
              className="h-5 w-5 shrink-0 rounded border-blue-600 text-blue-700"
            />
          </label>
        )}
        <p role="status" aria-live="polite" className="flex items-start gap-1.5 tabular-nums">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-blue-700" aria-hidden="true" />
          {usesHistoricalPeriods ? (
            <span>
              <strong className="text-slate-900">Historisk:</strong> {periodNoun}
              {historicalAvgExMoms !== undefined
                ? ` (gns. ${formatOre(historicalAvgExMoms, vatMode, 1)})`
                : ""}{" "}
              · <strong className="text-slate-900">Prognose:</strong> {forecastRateText}
            </span>
          ) : (
            <span>
              <strong className="text-slate-900">Historisk og prognose:</strong> {forecastRateText}{" "}
              i hele perioden
              {fixedContract.mode === "custom" ? " (din egen fastpris)" : ""}.
            </span>
          )}
        </p>
        {canRestoreProduct && lastFixedProduct && (
          <button
            type="button"
            onClick={() => onSelectProduct(lastFixedProduct)}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-white cursor-pointer"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            Brug{" "}
            {isBenchmarkProduct(lastFixedProduct)
              ? lastFixedProduct.name
              : `${lastFixedProduct.company} – ${lastFixedProduct.name}`}{" "}
            igen
            {countPeriodsForArea(lastFixedProduct, priceArea) > 1
              ? " (med historiske priser)"
              : ""}
          </button>
        )}
      </div>
    </article>
  );
}
