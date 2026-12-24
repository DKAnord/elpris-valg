import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CalendarClock,
  Check,
  Info,
  RotateCcw,
  Search,
  SlidersHorizontal,
} from "lucide-react";
import type {
  BacktestResult,
  ElectricityProduct,
  FixedContractConfig,
  PriceArea,
  ProductsApiResponse,
  VariableContractConfig,
  VatMode,
} from "../types/domain";
import { formatDkk, formatOre } from "../lib/engine/dk-rates";
import {
  buildFixedContractFromProduct,
  computeAnnualFixedCostExMoms,
  effectiveProductSubscriptionExMoms,
  isIntroProduct,
  isProductEligibleForKwh,
} from "../hooks/useElprisData";
import {
  displayDkkToDkkExMoms,
  displayOreToDkkExMoms,
  dkkExMomsToDisplayDkk,
  dkkExMomsToDisplayOre,
  latestPeriodAmount,
} from "./uiHelpers";
import {
  NumberField,
  countPeriodsForArea,
  formatCheapestChipTerm,
  formatProductMetaLine,
  type NumberRule,
} from "./ContractInputs";

interface ContractControlsProps {
  priceArea: PriceArea;
  vatMode: VatMode;
  annualKwh?: number;
  productsData: ProductsApiResponse | null;
  productsLoading: boolean;
  productsError: string | null;
  onRetryProducts: () => void;
  variableContract: VariableContractConfig;
  onVariableChange: (cfg: VariableContractConfig) => void;
  fixedContract: FixedContractConfig;
  onFixedChange: (cfg: FixedContractConfig) => void;
  onMarkFixedEdited: () => void;
  cheapestFixedTermProduct?: ElectricityProduct | null;
  onSelectFixedProduct?: (product: ElectricityProduct) => void;
  /** Latest backtest, used to show which fixed price the historical comparison actually used. */
  backtest?: BacktestResult | null;
}

const DEFAULT_VAR_PICKER_CAP = 40;

/** Quick-pick fixed prices in øre/kWh, per display VAT mode (ekskl. ≈ inkl. / 1,25). */
const FIXED_QUICK_PRESETS_ORE: Record<VatMode, readonly number[]> = {
  incl: [120, 150, 175, 195],
  excl: [96, 120, 140, 156],
};

const SURCHARGE_RULE: NumberRule = { min: -20, max: 200, unit: "øre" };
const FIXED_RATE_RULE: NumberRule = { min: 10, max: 500, unit: "øre" };
const SUBSCRIPTION_RULE: NumberRule = {
  min: 0,
  max: 500,
  unit: "kr./md.",
  belowMinMessage: "Abonnement kan ikke være negativt.",
};

const chipBase =
  "inline-flex min-h-11 items-center gap-1 rounded-full px-3 py-1.5 text-xs font-semibold tabular-nums transition-colors cursor-pointer";

function sortFixedCheapestFirst(
  list: ElectricityProduct[],
  area: PriceArea,
  annualKwh: number,
): ElectricityProduct[] {
  return [...list].sort((a, b) => {
    const aElig = isProductEligibleForKwh(a, annualKwh) ? 0 : 1;
    const bElig = isProductEligibleForKwh(b, annualKwh) ? 0 : 1;
    if (aElig !== bElig) return aElig - bElig;
    const aTotal = computeAnnualFixedCostExMoms(a, area, annualKwh);
    const bTotal = computeAnnualFixedCostExMoms(b, area, annualKwh);
    if (Math.abs(aTotal - bTotal) > 1e-6) return aTotal - bTotal;
    const aRate = latestPeriodAmount(a.fixedPricePeriods, area, Number.POSITIVE_INFINITY);
    const bRate = latestPeriodAmount(b.fixedPricePeriods, area, Number.POSITIVE_INFINITY);
    return aRate - bRate;
  });
}

function IntroNote({ product, vatMode }: { product: ElectricityProduct; vatMode: VatMode }) {
  if (!isIntroProduct(product)) return null;
  const months = product.introMonths;
  return (
    <p className="flex items-start gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-900">
      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>
        Introtilbud{months ? ` (${months}\u00a0mdr.)` : ""}: Introrabat ignoreres i
        sammenligningen. Der regnes med normalt abonnement på{" "}
        {formatDkk(effectiveProductSubscriptionExMoms(product), vatMode, 0)}/md.
      </span>
    </p>
  );
}

export function ContractControls({
  priceArea,
  vatMode,
  annualKwh = 4_500,
  productsData,
  productsLoading,
  productsError,
  onRetryProducts,
  variableContract,
  onVariableChange,
  fixedContract,
  onFixedChange,
  onMarkFixedEdited,
  cheapestFixedTermProduct,
  onSelectFixedProduct,
  backtest,
}: ContractControlsProps) {
  const [varSearch, setVarSearch] = useState("");
  const [fixedSearch, setFixedSearch] = useState("");
  const [varPickerOpen, setVarPickerOpen] = useState(false);
  const [fixedPickerOpen, setFixedPickerOpen] = useState(false);
  const [varShowAll, setVarShowAll] = useState(false);
  const varPickerWrapRef = useRef<HTMLDivElement | null>(null);
  const varTriggerRef = useRef<HTMLButtonElement | null>(null);
  const fixedPickerWrapRef = useRef<HTMLDivElement | null>(null);
  const fixedTriggerRef = useRef<HTMLButtonElement | null>(null);
  // Last selected catalog product on the fixed side, so switching to a custom price (chip or
  // typing) can be undone explicitly instead of silently losing the historical periods.
  const [lastFixedProduct, setLastFixedProduct] = useState<ElectricityProduct | null>(null);

  useEffect(() => {
    if (!varPickerOpen && !fixedPickerOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (varPickerOpen && varPickerWrapRef.current && !varPickerWrapRef.current.contains(target)) {
        setVarPickerOpen(false);
      }
      if (
        fixedPickerOpen &&
        fixedPickerWrapRef.current &&
        !fixedPickerWrapRef.current.contains(target)
      ) {
        setFixedPickerOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (varPickerOpen) {
        e.preventDefault();
        setVarPickerOpen(false);
        varTriggerRef.current?.focus();
      } else if (fixedPickerOpen) {
        e.preventDefault();
        setFixedPickerOpen(false);
        fixedTriggerRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    // Capture phase ensures Escape closes the popover even when focus is inside <input type="search">.
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [varPickerOpen, fixedPickerOpen]);

  const variableCatalog = useMemo(() => {
    const all = productsData?.products ?? [];
    const list = all.filter((p) => p.productType === "variable");
    const q = varSearch.trim().toLowerCase();
    const matched = !q
      ? list
      : list.filter(
          (p) =>
            p.name.toLowerCase().includes(q) ||
            p.company.toLowerCase().includes(q),
        );
    const items =
      q || varShowAll ? matched : matched.slice(0, DEFAULT_VAR_PICKER_CAP);
    return {
      items,
      matchedCount: matched.length,
      totalCount: list.length,
      isTruncated: !q && !varShowAll && matched.length > DEFAULT_VAR_PICKER_CAP,
    };
  }, [productsData, varSearch, varShowAll]);

  const fixedGroups = useMemo(() => {
    const benchmarks = productsData?.benchmarks ?? [];
    const benchmarkIds = new Set(benchmarks.map((b) => b.id));
    const market = (productsData?.products ?? []).filter(
      (p) => p.productType === "fixed",
    );
    const q = fixedSearch.trim().toLowerCase();
    const matchesSearch = (p: ElectricityProduct) =>
      !q ||
      p.name.toLowerCase().includes(q) ||
      p.company.toLowerCase().includes(q);

    const fixedTerm = sortFixedCheapestFirst(
      market.filter(
        (p) =>
          p.rateLockType !== "quarterly" &&
          p.rateLockType !== "monthly" &&
          p.rateLockType !== "benchmark" &&
          !benchmarkIds.has(p.id) &&
          matchesSearch(p),
      ),
      priceArea,
      annualKwh,
    );
    const rolling = sortFixedCheapestFirst(
      market.filter(
        (p) =>
          (p.rateLockType === "quarterly" || p.rateLockType === "monthly") &&
          matchesSearch(p),
      ),
      priceArea,
      annualKwh,
    );
    const benchList = sortFixedCheapestFirst(
      [
        ...benchmarks,
        ...market.filter(
          (p) => p.rateLockType === "benchmark" && !benchmarkIds.has(p.id),
        ),
      ].filter(matchesSearch),
      priceArea,
      annualKwh,
    );

    const groups: Array<{
      id: "fixed_term" | "rolling" | "benchmark";
      title: string;
      items: ElectricityProduct[];
    }> = [];
    if (fixedTerm.length > 0) {
      groups.push({
        id: "fixed_term",
        title: "Fastpris med prislås (pris låst i aftaleperioden)",
        items: fixedTerm,
      });
    }
    if (rolling.length > 0) {
      groups.push({
        id: "rolling",
        title: "Kvartals- / månedspris (skifter løbende)",
        items: rolling,
      });
    }
    if (benchList.length > 0) {
      groups.push({
        id: "benchmark",
        title: "Historiske referencepriser (estimat, 3-års tilbageblik)",
        items: benchList,
      });
    }
    return {
      groups,
      totalCount: fixedTerm.length + rolling.length + benchList.length,
    };
  }, [productsData, fixedSearch, priceArea, annualKwh]);

  const vatLabel = vatMode === "incl" ? "inkl. moms" : "ekskl. moms";
  const subDecimals: 0 | 1 = vatMode === "excl" ? 1 : 0;

  const selectVariableProduct = (product: ElectricityProduct) => {
    const rate = latestPeriodAmount(product.surchargePeriods, priceArea, 0.064);
    onVariableChange({
      mode: "product",
      productId: product.id,
      product,
      surchargeDkkExMoms: rate,
      subscriptionMonthlyDkkExMoms: effectiveProductSubscriptionExMoms(product),
      label: `${product.company} – ${product.name}`,
    });
    setVarPickerOpen(false);
    setVarSearch("");
    varTriggerRef.current?.focus();
  };

  const isBenchmarkProduct = (product: ElectricityProduct) =>
    product.rateLockType === "benchmark" ||
    product.isEstimate === true ||
    (productsData?.benchmarks ?? []).some((b) => b.id === product.id);

  const selectFixedProduct = (product: ElectricityProduct) => {
    if (onSelectFixedProduct) {
      onSelectFixedProduct(product);
    } else {
      onMarkFixedEdited();
      onFixedChange(
        buildFixedContractFromProduct(product, priceArea, isBenchmarkProduct(product)),
      );
    }
    setLastFixedProduct(product);
    setFixedPickerOpen(false);
    setFixedSearch("");
    fixedTriggerRef.current?.focus();
  };

  /** Switch fixed side to a custom price, remembering the product so it can be restored. */
  const applyCustomFixed = (patch: Partial<FixedContractConfig>, label: string) => {
    if (fixedContract.mode === "product" && fixedContract.product) {
      setLastFixedProduct(fixedContract.product);
    }
    onMarkFixedEdited();
    onFixedChange({
      ...fixedContract,
      mode: "custom",
      productId: undefined,
      product: undefined,
      useHistoricalPeriods: false,
      label,
      ...patch,
    });
  };

  const applyCustomVariable = (patch: Partial<VariableContractConfig>) => {
    onVariableChange({
      ...variableContract,
      mode: "custom",
      productId: undefined,
      product: undefined,
      label: "Eget variabelt tilbud",
      ...patch,
    });
  };

  const cheapestFixedTermRate = cheapestFixedTermProduct
    ? latestPeriodAmount(cheapestFixedTermProduct.fixedPricePeriods, priceArea, 0.88)
    : null;

  const selectedFixedProduct =
    fixedContract.mode === "product" ? fixedContract.product ?? null : null;
  const fixedPeriodCount = selectedFixedProduct
    ? countPeriodsForArea(selectedFixedProduct, priceArea)
    : 0;
  const periodNoun =
    selectedFixedProduct?.rateLockType === "monthly"
      ? "månedspriser"
      : selectedFixedProduct?.rateLockType === "quarterly"
        ? "kvartalspriser"
        : "periodepriser";
  const usesHistoricalPeriods = fixedPeriodCount > 1 && fixedContract.useHistoricalPeriods;
  const historicalAvgExMoms =
    backtest?.fixedPriceSource === "periods" ? backtest.fixedEffectiveAvgRateExMoms : undefined;
  const forecastRateText = formatOre(fixedContract.fixedPriceDkkExMoms, vatMode, 1);
  const presets = FIXED_QUICK_PRESETS_ORE[vatMode];
  const canRestoreProduct =
    fixedContract.mode === "custom" && lastFixedProduct !== null;

  return (
    <section aria-labelledby="contract-controls-heading" className="space-y-3 scroll-mt-28">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2
            id="contract-controls-heading"
            className="text-base font-semibold text-slate-900"
          >
            2. Sammenlign to elaftaler
          </h2>
          <p className="mt-0.5 text-xs text-slate-600 sm:text-sm">
            Vælg rigtige produkter fra markedet eller indtast dine egne priser ({vatLabel}).
          </p>
        </div>

        {productsData?.source === "curated_fallback" && (
          <span className="inline-flex items-center gap-1.5 rounded-xl sm:rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 text-[11px] font-medium text-amber-900">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-700" aria-hidden="true" />
            {productsData.warning ?? "Viser kuraterede referenceprodukter"}
          </span>
        )}
        {productsError && !productsData && (
          <button
            type="button"
            onClick={onRetryProducts}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-medium text-red-800 hover:bg-red-100 cursor-pointer"
          >
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            Produktkatalog utilgængeligt – prøv igen
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* VARIABLE CONTRACT CARD */}
        <article className="rounded-2xl border border-emerald-200/80 bg-white p-4 shadow-xs sm:p-5 flex flex-col gap-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="h-2.5 w-2.5 rounded-full bg-emerald-700 shrink-0" />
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
              onClick={() => {
                applyCustomVariable({});
                setVarPickerOpen(false);
              }}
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

          {/* Product picker */}
          <div ref={varPickerWrapRef} className="relative">
            <button
              ref={varTriggerRef}
              type="button"
              aria-expanded={varPickerOpen}
              aria-controls="variable-product-picker"
              onClick={() => {
                setVarPickerOpen((v) => !v);
                setFixedPickerOpen(false);
              }}
              className="flex min-h-11 w-full items-center justify-between gap-2 rounded-xl border border-slate-500 bg-slate-50 px-3 py-2 text-left text-xs font-medium text-slate-800 hover:border-slate-700 hover:bg-white cursor-pointer"
            >
              <span className="flex items-center gap-2 min-w-0">
                <Search className="h-3.5 w-3.5 shrink-0 text-slate-600" aria-hidden="true" />
                <span className="break-words">
                  {productsLoading
                    ? "Henter elprodukter…"
                    : "Skift til et variabelt produkt fra markedet"}
                </span>
              </span>
              <span className="text-[11px] text-slate-600 shrink-0 tabular-nums">
                {variableCatalog.totalCount}{"\u00a0"}stk.
              </span>
            </button>

            {varPickerOpen && (
              <div
                id="variable-product-picker"
                className="mt-2 rounded-xl border border-slate-300 bg-white p-2 shadow-lg space-y-2"
              >
                <input
                  id="variable-product-search"
                  name="variable-product-search"
                  type="search"
                  aria-label="Søg variabelt produkt"
                  autoFocus
                  placeholder="Søg selskab eller produktnavn…"
                  value={varSearch}
                  onChange={(e) => setVarSearch(e.target.value)}
                  className="min-h-11 w-full rounded-lg border border-slate-500 px-3 py-2 text-sm text-slate-900 placeholder:text-slate-500 focus:border-emerald-700 focus:outline-none focus:ring-2 focus:ring-emerald-700"
                />
                {variableCatalog.isTruncated && (
                  <p className="px-2 text-[11px] text-slate-600 tabular-nums">
                    Viser {variableCatalog.items.length} af {variableCatalog.matchedCount} – søg for at filtrere.
                  </p>
                )}
                <ul className="max-h-72 overflow-y-auto divide-y divide-slate-100">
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
                            onClick={() => selectVariableProduct(product)}
                            className={`flex min-h-11 w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs hover:bg-emerald-50/70 cursor-pointer ${
                              selected ? "bg-emerald-50" : ""
                            }`}
                          >
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5 font-semibold text-slate-900">
                                {selected && (
                                  <Check className="h-3.5 w-3.5 shrink-0 text-emerald-700" aria-hidden="true" />
                                )}
                                <span className="break-words">{product.company}</span>
                                {intro && (
                                  <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-semibold text-amber-900 shrink-0">
                                    Intro
                                  </span>
                                )}
                                {product.unverified && (
                                  <span className="rounded bg-slate-200 px-1.5 py-0.5 text-[11px] font-semibold text-slate-800 shrink-0">
                                    Uverificeret
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] text-slate-600 break-words">
                                {product.name}
                                {product.source === "curated" ? " · Reference" : ""}
                              </div>
                              <div className="text-[11px] text-slate-600 break-words">
                                {formatProductMetaLine(product, vatMode)}
                              </div>
                            </div>
                            <div className="text-right shrink-0 tabular-nums">
                              <div className="font-semibold text-emerald-700">
                                {rate < 0 ? "\u2212" : "+"}
                                {formatOre(Math.abs(rate), vatMode, 1)}
                              </div>
                              <div className="text-[11px] text-slate-600">
                                {formatDkk(effectiveProductSubscriptionExMoms(product), vatMode, subDecimals)}/md.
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
                    onClick={() => setVarShowAll(true)}
                    className="min-h-11 w-full rounded-lg border border-slate-400 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-100 cursor-pointer"
                  >
                    Vis alle {variableCatalog.matchedCount} produkter
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Numeric inputs */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <NumberField
              name="variable-surcharge"
              label={`Spottillæg (øre/kWh ${vatLabel})`}
              accent="emerald"
              decimals={1}
              rule={SURCHARGE_RULE}
              displayValue={dkkExMomsToDisplayOre(variableContract.surchargeDkkExMoms, vatMode)}
              onCommit={(num) =>
                applyCustomVariable({ surchargeDkkExMoms: displayOreToDkkExMoms(num, vatMode) })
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
                applyCustomVariable({
                  subscriptionMonthlyDkkExMoms: displayDkkToDkkExMoms(num, vatMode),
                })
              }
            />
          </div>
          <div className="space-y-1.5 text-[11px] text-slate-600">
            <p>
              Betales time for time: spotpris ({priceArea}){" "}
              {variableContract.surchargeDkkExMoms < 0 ? "\u2212" : "+"}{" "}
              <strong className="text-slate-800 tabular-nums">
                {formatOre(Math.abs(variableContract.surchargeDkkExMoms), vatMode, 1)}
              </strong>{" "}
              +{" "}
              <strong className="text-slate-800 tabular-nums">
                {formatDkk(variableContract.subscriptionMonthlyDkkExMoms, vatMode, subDecimals)}/md.
              </strong>
            </p>
            {variableContract.mode === "product" && variableContract.product && (
              <>
                <p className="text-[11px] text-slate-600">
                  {formatProductMetaLine(variableContract.product, vatMode)}
                </p>
                <IntroNote product={variableContract.product} vatMode={vatMode} />
              </>
            )}
          </div>
        </article>

        {/* FIXED CONTRACT CARD */}
        <article className="rounded-2xl border border-blue-200/80 bg-white p-4 shadow-xs sm:p-5 flex flex-col gap-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="h-2.5 w-2.5 rounded-full bg-blue-700 shrink-0" />
                <h3 className="text-sm font-bold text-slate-900">Fastpris-aftale</h3>
              </div>
              <p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs font-medium text-blue-800">
                <span className="break-words">{fixedContract.label}</span>
                {selectedFixedProduct?.rateLockType === "quarterly" && (
                  <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-semibold text-amber-900 shrink-0">
                    Kvartalspris
                  </span>
                )}
                {selectedFixedProduct?.rateLockType === "monthly" && (
                  <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-semibold text-amber-900 shrink-0">
                    Månedspris
                  </span>
                )}
              </p>
              {selectedFixedProduct && (
                <p className="mt-0.5 text-[11px] text-slate-600 break-words">
                  {formatProductMetaLine(selectedFixedProduct, vatMode)}
                </p>
              )}
            </div>
            <button
              type="button"
              aria-pressed={fixedContract.mode === "custom"}
              onClick={() => {
                applyCustomFixed({}, "Eget fastpristilbud");
                setFixedPickerOpen(false);
              }}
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

          {/* Product picker */}
          <div ref={fixedPickerWrapRef} className="relative">
            <button
              ref={fixedTriggerRef}
              type="button"
              aria-expanded={fixedPickerOpen}
              aria-controls="fixed-product-picker"
              onClick={() => {
                setFixedPickerOpen((v) => !v);
                setVarPickerOpen(false);
              }}
              className="flex min-h-11 w-full items-center justify-between gap-2 rounded-xl border border-slate-500 bg-slate-50 px-3 py-2 text-left text-xs font-medium text-slate-800 hover:border-slate-700 hover:bg-white cursor-pointer"
            >
              <span className="flex items-center gap-2 min-w-0">
                <Search className="h-3.5 w-3.5 shrink-0 text-slate-600" aria-hidden="true" />
                <span className="break-words">
                  {productsLoading
                    ? "Henter fastpris-aftaler…"
                    : "Vælg fastpris-produkt eller historisk referencepris"}
                </span>
              </span>
              <span className="text-[11px] text-slate-600 shrink-0 tabular-nums">
                {fixedGroups.totalCount}{"\u00a0"}stk.
              </span>
            </button>

            {fixedPickerOpen && (
              <div
                id="fixed-product-picker"
                className="mt-2 rounded-xl border border-slate-300 bg-white p-2 shadow-lg space-y-2"
              >
                <input
                  id="fixed-product-search"
                  name="fixed-product-search"
                  type="search"
                  aria-label="Søg fastpris-produkt"
                  autoFocus
                  placeholder="Søg referencepris, selskab eller aftale…"
                  value={fixedSearch}
                  onChange={(e) => setFixedSearch(e.target.value)}
                  className="min-h-11 w-full rounded-lg border border-slate-500 px-3 py-2 text-sm text-slate-900 placeholder:text-slate-500 focus:border-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-700"
                />
                <div className="max-h-80 overflow-y-auto space-y-2 pr-0.5">
                  {fixedGroups.totalCount === 0 ? (
                    <p className="px-3 py-4 text-center text-xs text-slate-600">
                      Ingen fastpris-produkter matcher søgningen.
                    </p>
                  ) : (
                    fixedGroups.groups.map((group) => (
                      <div key={group.id} className="space-y-0.5">
                        <div className="sticky top-0 z-10 rounded bg-slate-100 px-2.5 py-1 text-[11px] font-bold uppercase tracking-wide text-slate-700">
                          {group.title} ({group.items.length})
                        </div>
                        <ul className="divide-y divide-slate-100">
                          {group.items.map((product) => {
                            const rate = latestPeriodAmount(product.fixedPricePeriods, priceArea, 0.88);
                            const isBench = group.id === "benchmark";
                            const isQuarterly = product.rateLockType === "quarterly";
                            const isMonthly = product.rateLockType === "monthly";
                            const periods = countPeriodsForArea(product, priceArea);
                            const selected = fixedContract.productId === product.id;
                            const intro = isIntroProduct(product);
                            return (
                              <li key={product.id}>
                                <button
                                  type="button"
                                  aria-pressed={selected}
                                  onClick={() => selectFixedProduct(product)}
                                  className={`flex min-h-11 w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs hover:bg-blue-50/70 cursor-pointer ${
                                    selected ? "bg-blue-50" : ""
                                  }`}
                                >
                                  <div className="min-w-0">
                                    <div className="flex flex-wrap items-center gap-1.5 font-semibold text-slate-900">
                                      {selected && (
                                        <Check className="h-3.5 w-3.5 shrink-0 text-blue-700" aria-hidden="true" />
                                      )}
                                      <span className="break-words">
                                        {isBench ? product.name : product.company}
                                      </span>
                                      {isBench && (
                                        <span className="rounded bg-blue-100 px-1.5 py-0.5 text-[11px] font-semibold text-blue-800 shrink-0">
                                          Reference · estimat
                                        </span>
                                      )}
                                      {isQuarterly && (
                                        <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-semibold text-amber-900 shrink-0">
                                          Kvartalspris
                                        </span>
                                      )}
                                      {isMonthly && (
                                        <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-semibold text-amber-900 shrink-0">
                                          Månedspris
                                        </span>
                                      )}
                                      {intro && (
                                        <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-semibold text-amber-900 shrink-0">
                                          Intro
                                        </span>
                                      )}
                                      {product.unverified && (
                                        <span className="rounded bg-slate-200 px-1.5 py-0.5 text-[11px] font-semibold text-slate-800 shrink-0">
                                          Uverificeret
                                        </span>
                                      )}
                                    </div>
                                    <div className="text-[11px] text-slate-600 break-words">
                                      {isBench ? "Historisk markedsniveau (estimat)" : product.name}
                                      {periods > 1 ? ` · ${periods} perioder` : ""}
                                    </div>
                                    <div className="text-[11px] text-slate-600 break-words">
                                      {formatProductMetaLine(product, vatMode)}
                                    </div>
                                  </div>
                                  <div className="text-right shrink-0 tabular-nums">
                                    <div className="font-semibold text-blue-700">
                                      {formatOre(rate, vatMode, 1)}
                                    </div>
                                    <div className="text-[11px] text-slate-600">
                                      {formatDkk(effectiveProductSubscriptionExMoms(product), vatMode, subDecimals)}/md.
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

          {/* Numeric inputs */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <NumberField
              name="fixed-rate"
              label={`Fastpris (øre/kWh ${vatLabel})`}
              accent="blue"
              decimals={1}
              rule={FIXED_RATE_RULE}
              displayValue={dkkExMomsToDisplayOre(fixedContract.fixedPriceDkkExMoms, vatMode)}
              onCommit={(num) =>
                applyCustomFixed(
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
              displayValue={dkkExMomsToDisplayDkk(
                fixedContract.subscriptionMonthlyDkkExMoms,
                vatMode,
              )}
              onCommit={(num) =>
                applyCustomFixed(
                  { subscriptionMonthlyDkkExMoms: displayDkkToDkkExMoms(num, vatMode) },
                  "Eget fastpristilbud",
                )
              }
            />
          </div>

          {selectedFixedProduct && (
            <IntroNote product={selectedFixedProduct} vatMode={vatMode} />
          )}

          {/* Quick presets */}
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Hurtigvalg af fastpris">
            <span className="text-[11px] text-slate-600">Hurtigvalg ({vatLabel}):</span>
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
                  onClick={() =>
                    applyCustomFixed(
                      { fixedPriceDkkExMoms: exMoms },
                      "Egen fastpris",
                    )
                  }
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
            {cheapestFixedTermProduct && cheapestFixedTermRate !== null && (() => {
              const active = fixedContract.productId === cheapestFixedTermProduct.id;
              return (
                <button
                  type="button"
                  aria-pressed={active}
                  onClick={() => selectFixedProduct(cheapestFixedTermProduct)}
                  title={`${cheapestFixedTermProduct.company} – ${cheapestFixedTermProduct.name}`}
                  className={`${chipBase} ${
                    active
                      ? "bg-blue-700 text-white ring-2 ring-blue-300"
                      : "border border-blue-300 bg-blue-50 text-blue-900 hover:border-blue-500 hover:bg-blue-100"
                  }`}
                >
                  {active && <Check className="h-3.5 w-3.5" aria-hidden="true" />}
                  Billigste fastpris ({formatCheapestChipTerm(cheapestFixedTermProduct)},{" "}
                  {formatOre(cheapestFixedTermRate, vatMode, 0).replace("/kWh", "")})
                </button>
              );
            })()}
          </div>

          {/* What fixed price is used where – always explicit */}
          <div className="rounded-xl border border-blue-200/80 bg-blue-50/70 px-3 py-2 text-xs text-blue-950 space-y-2">
            {fixedPeriodCount > 1 ? (
              <label
                htmlFor="fixed-use-historical-periods"
                className="flex min-h-11 items-center justify-between gap-3 cursor-pointer"
              >
                <span className="flex items-center gap-2">
                  <CalendarClock className="h-4 w-4 shrink-0 text-blue-700" aria-hidden="true" />
                  <span>
                    Brug historiske {periodNoun}
                    <span className="ml-1.5 inline-flex rounded-full bg-white px-2 py-0.5 text-[11px] font-semibold text-blue-800 border border-blue-200 tabular-nums">
                      {fixedPeriodCount} perioder matchet
                    </span>
                  </span>
                </span>
                <input
                  id="fixed-use-historical-periods"
                  name="fixed-use-historical-periods"
                  type="checkbox"
                  checked={fixedContract.useHistoricalPeriods}
                  onChange={(e) => {
                    onMarkFixedEdited();
                    onFixedChange({
                      ...fixedContract,
                      useHistoricalPeriods: e.target.checked,
                    });
                  }}
                  className="h-5 w-5 shrink-0 rounded border-blue-600 text-blue-700"
                />
              </label>
            ) : null}
            <p role="status" aria-live="polite" className="flex items-start gap-1.5 tabular-nums">
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-blue-700" aria-hidden="true" />
              {usesHistoricalPeriods ? (
                <span>
                  <strong>Historisk:</strong> {periodNoun}
                  {historicalAvgExMoms !== undefined
                    ? ` (gns. ${formatOre(historicalAvgExMoms, vatMode, 1)})`
                    : ""}{" "}
                  · <strong>Prognose:</strong> {forecastRateText}
                </span>
              ) : (
                <span>
                  <strong>Historisk og prognose:</strong> {forecastRateText} i hele
                  perioden
                  {fixedContract.mode === "custom" ? " (din egen fastpris)" : ""}.
                </span>
              )}
            </p>
            {canRestoreProduct && lastFixedProduct && (
              <button
                type="button"
                onClick={() => selectFixedProduct(lastFixedProduct)}
                className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-blue-300 bg-white px-3 py-1.5 text-xs font-semibold text-blue-800 hover:bg-blue-50 cursor-pointer"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                Brug {isBenchmarkProduct(lastFixedProduct)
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
      </div>
    </section>
  );
}
