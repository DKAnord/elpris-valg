import type { RefObject } from "react";
import { Check, Search, SlidersHorizontal } from "lucide-react";
import {
  effectiveProductSubscriptionExMoms,
  isIntroProduct,
} from "../hooks/elprisDataHelpers.ts";
import { formatDkk, formatOre } from "../lib/engine/dk-rates.ts";
import type {
  ElectricityProduct,
  PriceArea,
  VariableContractConfig,
  VatMode,
} from "../types/domain.ts";
import {
  IntroNote,
  NumberField,
  SUBSCRIPTION_RULE,
  SURCHARGE_RULE,
  formatProductMetaLine,
} from "./ContractInputs.tsx";
import {
  displayDkkToDkkExMoms,
  displayOreToDkkExMoms,
  dkkExMomsToDisplayDkk,
  dkkExMomsToDisplayOre,
  latestPeriodAmount,
} from "./uiHelpers.ts";

export interface VariableCatalogView {
  items: ElectricityProduct[];
  matchedCount: number;
  totalCount: number;
  isTruncated: boolean;
}

export interface VariableContractCardProps {
  priceArea: PriceArea;
  vatMode: VatMode;
  vatLabel: string;
  subDecimals: 0 | 1;
  productsLoading: boolean;
  variableContract: VariableContractConfig;
  variableCatalog: VariableCatalogView;
  varSearch: string;
  onVarSearchChange: (q: string) => void;
  varPickerOpen: boolean;
  onTogglePicker: () => void;
  onShowAll: () => void;
  onSelectProduct: (product: ElectricityProduct) => void;
  onApplyCustom: (patch: Partial<VariableContractConfig>) => void;
  pickerWrapRef: RefObject<HTMLDivElement | null>;
  triggerRef: RefObject<HTMLButtonElement | null>;
}

export function VariableContractCard({
  priceArea,
  vatMode,
  vatLabel,
  subDecimals,
  productsLoading,
  variableContract,
  variableCatalog,
  varSearch,
  onVarSearchChange,
  varPickerOpen,
  onTogglePicker,
  onShowAll,
  onSelectProduct,
  onApplyCustom,
  pickerWrapRef,
  triggerRef,
}: VariableContractCardProps) {
  return (
    <article className="flex flex-col gap-4 rounded-2xl border border-emerald-200/80 bg-white p-4 sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-emerald-700" aria-hidden="true" />
            <h3 className="text-sm font-bold text-slate-900">
              Variabel aftale (spot + tillæg)
            </h3>
          </div>
          <p className="mt-1 text-xs font-medium text-emerald-800 break-words">
            {variableContract.label}
          </p>
        </div>
        <button
          type="button"
          aria-pressed={variableContract.mode === "custom"}
          onClick={() => onApplyCustom({})}
          className={`inline-flex min-h-11 shrink-0 items-center gap-1 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
            variableContract.mode === "custom"
              ? "border-emerald-700 bg-emerald-50 text-emerald-900"
              : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
          }`}
        >
          <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
          Eget tilbud
        </button>
      </div>

      <div ref={pickerWrapRef} className="relative">
        <button
          ref={triggerRef}
          type="button"
          aria-expanded={varPickerOpen}
          aria-controls="variable-product-picker"
          onClick={onTogglePicker}
          className="flex min-h-11 w-full items-center justify-between gap-2 rounded-xl border border-slate-500 bg-slate-50 px-3 py-2 text-left text-xs font-medium text-slate-800 hover:border-slate-700 hover:bg-white cursor-pointer"
        >
          <span className="flex min-w-0 items-center gap-2">
            <Search className="h-3.5 w-3.5 shrink-0 text-slate-600" aria-hidden="true" />
            <span className="break-words">
              {productsLoading
                ? "Henter elprodukter…"
                : "Skift til et variabelt produkt fra markedet"}
            </span>
          </span>
          <span className="shrink-0 text-[11px] text-slate-600 tabular-nums">
            {variableCatalog.totalCount}{"\u00a0"}stk.
          </span>
        </button>

        {varPickerOpen && (
          <div
            id="variable-product-picker"
            className="mt-2 space-y-2 rounded-xl border border-slate-300 bg-white p-2 shadow-lg"
          >
            <input
              id="variable-product-search"
              name="variable-product-search"
              type="search"
              aria-label="Søg variabelt produkt"
              autoFocus
              placeholder="Søg selskab eller produktnavn…"
              value={varSearch}
              onChange={(e) => onVarSearchChange(e.target.value)}
              className="min-h-11 w-full rounded-lg border border-slate-500 px-3 py-2 text-sm text-slate-900 placeholder:text-slate-500 focus:border-emerald-700 focus:outline-none focus:ring-2 focus:ring-emerald-700"
            />
            {variableCatalog.isTruncated && (
              <p className="px-2 text-[11px] text-slate-600 tabular-nums">
                Viser {variableCatalog.items.length} af {variableCatalog.matchedCount} – søg for at
                filtrere.
              </p>
            )}
            <ul className="max-h-72 divide-y divide-slate-100 overflow-y-auto">
              {variableCatalog.items.length === 0 ? (
                <li className="px-3 py-4 text-center text-xs text-slate-600">
                  Ingen variable produkter matcher søgningen.
                </li>
              ) : (
                variableCatalog.items.map((product) => {
                  const rate = latestPeriodAmount(product.surchargePeriods, priceArea, 0);
                  const selected = variableContract.productId === product.id;
                  const intro = isIntroProduct(product);
                  return (
                    <li key={product.id}>
                      <button
                        type="button"
                        aria-pressed={selected}
                        onClick={() => onSelectProduct(product)}
                        className={`flex min-h-11 w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs hover:bg-emerald-50/70 cursor-pointer ${
                          selected ? "bg-emerald-50" : ""
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5 font-semibold text-slate-900">
                            {selected && (
                              <Check
                                className="h-3.5 w-3.5 shrink-0 text-emerald-700"
                                aria-hidden="true"
                              />
                            )}
                            <span className="break-words">{product.company}</span>
                            {intro && (
                              <span className="shrink-0 rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-semibold text-amber-900">
                                Intro
                              </span>
                            )}
                            {product.unverified && (
                              <span className="shrink-0 rounded bg-slate-200 px-1.5 py-0.5 text-[11px] font-semibold text-slate-800">
                                Uverificeret
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-600 break-words">
                            {product.name}
                            {product.source === "curated" ? " · Reference" : ""}
                          </div>
                          <div className="text-[11px] text-slate-600 tabular-nums break-words">
                            {formatProductMetaLine(product, vatMode)}
                          </div>
                        </div>
                        <div className="shrink-0 text-right tabular-nums">
                          <div className="font-semibold text-emerald-700">
                            {rate < 0 ? "\u2212" : "+"}
                            {formatOre(Math.abs(rate), vatMode, 1)}
                          </div>
                          <div className="text-[11px] text-slate-600">
                            {formatDkk(
                              effectiveProductSubscriptionExMoms(product),
                              vatMode,
                              subDecimals,
                            )}
                            /md.
                          </div>
                        </div>
                      </button>
                    </li>
                  );
                })
              )}
            </ul>
            {variableCatalog.isTruncated && (
              <button
                type="button"
                onClick={onShowAll}
                className="min-h-11 w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-800 tabular-nums hover:bg-slate-100 cursor-pointer"
              >
                Vis alle {variableCatalog.matchedCount} produkter
              </button>
            )}
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <NumberField
          name="variable-surcharge"
          label={`Spottillæg (øre/kWh ${vatLabel})`}
          accent="emerald"
          decimals={1}
          rule={SURCHARGE_RULE}
          displayValue={dkkExMomsToDisplayOre(variableContract.surchargeDkkExMoms, vatMode)}
          onCommit={(num) =>
            onApplyCustom({ surchargeDkkExMoms: displayOreToDkkExMoms(num, vatMode) })
          }
        />
        <NumberField
          name="variable-subscription"
          label={`Abonnement (kr./md. ${vatLabel})`}
          accent="emerald"
          decimals={subDecimals}
          rule={SUBSCRIPTION_RULE}
          displayValue={dkkExMomsToDisplayDkk(
            variableContract.subscriptionMonthlyDkkExMoms,
            vatMode,
          )}
          onCommit={(num) =>
            onApplyCustom({
              subscriptionMonthlyDkkExMoms: displayDkkToDkkExMoms(num, vatMode),
            })
          }
        />
      </div>

      <div className="space-y-1.5 text-xs text-slate-600 tabular-nums">
        <p>
          Betales time for time: spotpris ({priceArea}){" "}
          {variableContract.surchargeDkkExMoms < 0 ? "\u2212" : "+"}{" "}
          <strong className="text-slate-800">
            {formatOre(Math.abs(variableContract.surchargeDkkExMoms), vatMode, 1)}
          </strong>{" "}
          +{" "}
          <strong className="text-slate-800">
            {formatDkk(variableContract.subscriptionMonthlyDkkExMoms, vatMode, subDecimals)}/md.
          </strong>
        </p>
        {variableContract.mode === "product" && variableContract.product && (
          <>
            <p className="text-xs text-slate-600">
              {formatProductMetaLine(variableContract.product, vatMode)}
            </p>
            <IntroNote product={variableContract.product} vatMode={vatMode} />
          </>
        )}
      </div>
    </article>
  );
}
