import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";
import {
  buildFixedContractFromProduct,
  computeAnnualFixedCostExMoms,
  effectiveProductSubscriptionExMoms,
  isProductEligibleForKwh,
} from "../hooks/useElprisData.ts";
import type {
  BacktestResult,
  ElectricityProduct,
  FixedContractConfig,
  PriceArea,
  ProductsApiResponse,
  VariableContractConfig,
  VatMode,
} from "../types/domain.ts";
import { FixedContractCard, type FixedProductGroup } from "./FixedContractCard.tsx";
import { latestPeriodAmount } from "./uiHelpers.ts";
import { VariableContractCard } from "./VariableContractCard.tsx";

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
  backtest?: BacktestResult | null;
}

const DEFAULT_VAR_PICKER_CAP = 40;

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
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [varPickerOpen, fixedPickerOpen]);

  const variableCatalog = useMemo(() => {
    const list = (productsData?.products ?? []).filter((p) => p.productType === "variable");
    const q = varSearch.trim().toLowerCase();
    const matched = !q
      ? list
      : list.filter(
          (p) => p.name.toLowerCase().includes(q) || p.company.toLowerCase().includes(q),
        );
    const items = q || varShowAll ? matched : matched.slice(0, DEFAULT_VAR_PICKER_CAP);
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
    const market = (productsData?.products ?? []).filter((p) => p.productType === "fixed");
    const q = fixedSearch.trim().toLowerCase();
    const matchesSearch = (p: ElectricityProduct) =>
      !q || p.name.toLowerCase().includes(q) || p.company.toLowerCase().includes(q);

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
          (p.rateLockType === "quarterly" || p.rateLockType === "monthly") && matchesSearch(p),
      ),
      priceArea,
      annualKwh,
    );
    const benchList = sortFixedCheapestFirst(
      [
        ...benchmarks,
        ...market.filter((p) => p.rateLockType === "benchmark" && !benchmarkIds.has(p.id)),
      ].filter(matchesSearch),
      priceArea,
      annualKwh,
    );

    const groups: FixedProductGroup[] = [];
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

  const isBenchmarkProduct = (product: ElectricityProduct) =>
    product.rateLockType === "benchmark" ||
    product.isEstimate === true ||
    (productsData?.benchmarks ?? []).some((b) => b.id === product.id);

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
    if (Object.keys(patch).length === 0) setFixedPickerOpen(false);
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
    if (Object.keys(patch).length === 0) setVarPickerOpen(false);
  };

  return (
    <section aria-labelledby="contract-controls-heading" className="space-y-3 scroll-mt-28">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 id="contract-controls-heading" className="text-base font-semibold text-slate-900">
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
            className="inline-flex min-h-11 sm:min-h-9 items-center gap-1.5 rounded-full border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            <span className="h-2 w-2 shrink-0 rounded-full bg-amber-500" aria-hidden="true" />
            <span>Produktkatalog utilgængeligt – prøv igen</span>
            <RefreshCw className="h-3 w-3 shrink-0 text-slate-500" aria-hidden="true" />
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <VariableContractCard
          priceArea={priceArea}
          vatMode={vatMode}
          vatLabel={vatLabel}
          subDecimals={subDecimals}
          productsLoading={productsLoading}
          variableContract={variableContract}
          variableCatalog={variableCatalog}
          varSearch={varSearch}
          onVarSearchChange={setVarSearch}
          varPickerOpen={varPickerOpen}
          onTogglePicker={() => {
            setVarPickerOpen((v) => !v);
            setFixedPickerOpen(false);
          }}
          onShowAll={() => setVarShowAll(true)}
          onSelectProduct={selectVariableProduct}
          onApplyCustom={applyCustomVariable}
          pickerWrapRef={varPickerWrapRef}
          triggerRef={varTriggerRef}
        />

        <FixedContractCard
          priceArea={priceArea}
          vatMode={vatMode}
          vatLabel={vatLabel}
          subDecimals={subDecimals}
          productsLoading={productsLoading}
          fixedContract={fixedContract}
          fixedGroups={fixedGroups}
          fixedSearch={fixedSearch}
          onFixedSearchChange={setFixedSearch}
          fixedPickerOpen={fixedPickerOpen}
          onTogglePicker={() => {
            setFixedPickerOpen((v) => !v);
            setVarPickerOpen(false);
          }}
          onSelectProduct={selectFixedProduct}
          onApplyCustom={applyCustomFixed}
          onToggleHistoricalPeriods={(checked) => {
            onMarkFixedEdited();
            onFixedChange({
              ...fixedContract,
              useHistoricalPeriods: checked,
            });
          }}
          cheapestFixedTermProduct={cheapestFixedTermProduct}
          lastFixedProduct={lastFixedProduct}
          isBenchmarkProduct={isBenchmarkProduct}
          backtest={backtest}
          pickerWrapRef={fixedPickerWrapRef}
          triggerRef={fixedTriggerRef}
        />
      </div>
    </section>
  );
}
