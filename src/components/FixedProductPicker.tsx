import type { RefObject } from "react";
import { Check, Search } from "lucide-react";
import {
  effectiveProductSubscriptionExMoms,
  isIntroProduct,
} from "../hooks/elprisDataHelpers.ts";
import { formatDkk, formatOre } from "../lib/engine/dk-rates.ts";
import type { ElectricityProduct, PriceArea, VatMode } from "../types/domain.ts";
import { countPeriodsForArea, formatProductMetaLine } from "./ContractInputs.tsx";
import { latestPeriodAmount } from "./uiHelpers.ts";

export interface FixedProductGroup {
  id: "fixed_term" | "rolling" | "benchmark";
  title: string;
  items: ElectricityProduct[];
}

export interface FixedGroupsView {
  groups: FixedProductGroup[];
  totalCount: number;
}

export interface FixedProductPickerProps {
  priceArea: PriceArea;
  vatMode: VatMode;
  subDecimals: 0 | 1;
  productsLoading: boolean;
  selectedProductId?: string;
  fixedGroups: FixedGroupsView;
  fixedSearch: string;
  onFixedSearchChange: (q: string) => void;
  fixedPickerOpen: boolean;
  onTogglePicker: () => void;
  onSelectProduct: (product: ElectricityProduct) => void;
  pickerWrapRef: RefObject<HTMLDivElement | null>;
  triggerRef: RefObject<HTMLButtonElement | null>;
}

export function FixedProductPicker({
  priceArea,
  vatMode,
  subDecimals,
  productsLoading,
  selectedProductId,
  fixedGroups,
  fixedSearch,
  onFixedSearchChange,
  fixedPickerOpen,
  onTogglePicker,
  onSelectProduct,
  pickerWrapRef,
  triggerRef,
}: FixedProductPickerProps) {
  return (
    <div ref={pickerWrapRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={fixedPickerOpen}
        aria-controls="fixed-product-picker"
        onClick={onTogglePicker}
        className="flex min-h-11 w-full items-center justify-between gap-2 rounded-xl border border-slate-500 bg-slate-50 px-3 py-2 text-left text-xs font-medium text-slate-800 hover:border-slate-700 hover:bg-white cursor-pointer"
      >
        <span className="flex min-w-0 items-center gap-2">
          <Search className="h-3.5 w-3.5 shrink-0 text-slate-600" aria-hidden="true" />
          <span className="break-words">
            {productsLoading
              ? "Henter fastpris-aftaler…"
              : "Vælg fastpris-produkt eller historisk referencepris"}
          </span>
        </span>
        <span className="shrink-0 text-[11px] text-slate-600 tabular-nums">
          {fixedGroups.totalCount}{"\u00a0"}stk.
        </span>
      </button>

      {fixedPickerOpen && (
        <div
          id="fixed-product-picker"
          className="mt-2 space-y-2 rounded-xl border border-slate-300 bg-white p-2 shadow-lg"
        >
          <input
            id="fixed-product-search"
            name="fixed-product-search"
            type="search"
            aria-label="Søg fastpris-produkt"
            autoFocus
            placeholder="Søg referencepris, selskab eller aftale…"
            value={fixedSearch}
            onChange={(e) => onFixedSearchChange(e.target.value)}
            className="min-h-11 w-full rounded-lg border border-slate-500 px-3 py-2 text-sm text-slate-900 placeholder:text-slate-500 focus:border-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-700"
          />
          <div className="max-h-80 space-y-2 overflow-y-auto pr-0.5">
            {fixedGroups.totalCount === 0 ? (
              <p className="px-3 py-4 text-center text-xs text-slate-600">
                Ingen fastpris-produkter matcher søgningen.
              </p>
            ) : (
              fixedGroups.groups.map((group) => (
                <div key={group.id} className="space-y-0.5">
                  <div className="sticky top-0 z-10 rounded-md bg-slate-100 px-2.5 py-1 text-[11px] font-semibold text-slate-700 tabular-nums">
                    {group.title} ({group.items.length})
                  </div>
                  <ul className="divide-y divide-slate-100">
                    {group.items.map((product) => {
                      const rate = latestPeriodAmount(product.fixedPricePeriods, priceArea, 0.88);
                      const isBench = group.id === "benchmark";
                      const periods = countPeriodsForArea(product, priceArea);
                      const selected = selectedProductId === product.id;
                      const intro = isIntroProduct(product);
                      return (
                        <li key={product.id}>
                          <button
                            type="button"
                            aria-pressed={selected}
                            onClick={() => onSelectProduct(product)}
                            className={`flex min-h-11 w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs hover:bg-blue-50/70 cursor-pointer ${
                              selected ? "bg-blue-50" : ""
                            }`}
                          >
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5 font-semibold text-slate-900">
                                {selected && (
                                  <Check
                                    className="h-3.5 w-3.5 shrink-0 text-blue-700"
                                    aria-hidden="true"
                                  />
                                )}
                                <span className="break-words">
                                  {isBench ? product.name : product.company}
                                </span>
                                {isBench && (
                                  <span className="shrink-0 rounded bg-blue-100 px-1.5 py-0.5 text-[11px] font-semibold text-blue-800">
                                    Reference · estimat
                                  </span>
                                )}
                                {product.rateLockType === "quarterly" && (
                                  <span className="shrink-0 rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-semibold text-amber-900">
                                    Kvartalspris
                                  </span>
                                )}
                                {product.rateLockType === "monthly" && (
                                  <span className="shrink-0 rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-semibold text-amber-900">
                                    Månedspris
                                  </span>
                                )}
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
                              <div className="text-[11px] text-slate-600 tabular-nums break-words">
                                {isBench ? "Historisk markedsniveau (estimat)" : product.name}
                                {periods > 1 ? ` · ${periods} perioder` : ""}
                              </div>
                              <div className="text-[11px] text-slate-600 tabular-nums break-words">
                                {formatProductMetaLine(product, vatMode)}
                              </div>
                            </div>
                            <div className="shrink-0 text-right tabular-nums">
                              <div className="font-semibold text-blue-700">
                                {formatOre(rate, vatMode, 1)}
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
                    })}
                  </ul>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
