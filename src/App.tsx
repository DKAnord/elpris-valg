import { useCallback } from "react";
import { AlertCircle, RefreshCw } from "lucide-react";
import type { ElectricityProduct } from "./types/domain";
import { getGridTariffPreset } from "./lib/engine/dk-rates";
import { buildFixedContractFromProduct, useElprisData } from "./hooks/useElprisData";
import { HeaderBar } from "./components/HeaderBar";
import { DataSourcePanel } from "./components/DataSourcePanel";
import { ContractControls } from "./components/ContractControls";
import { VerdictHero } from "./components/VerdictHero";
import { HistoricalCharts } from "./components/HistoricalCharts";
import { ForecastSection } from "./components/ForecastSection";
import { MethodologyFooter } from "./components/MethodologyFooter";

function AnalysisSkeleton() {
  return (
    <div
      role="status"
      aria-live="polite"
      className="space-y-4 animate-pulse"
      aria-busy="true"
      aria-label="Henter historiske spotpriser og beregner resultat"
    >
      <div className="h-32 rounded-2xl border border-slate-200 bg-white p-5">
        <div className="h-5 w-40 rounded-full bg-slate-200" />
        <div className="mt-3 h-8 w-72 max-w-full rounded-lg bg-slate-200" />
        <div className="mt-2 h-4 w-96 max-w-full rounded bg-slate-100" />
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {[0, 1, 2, 3].map((k) => (
          <div
            key={k}
            className="h-24 rounded-2xl border border-slate-200 bg-white p-4"
          >
            <div className="h-3 w-24 rounded bg-slate-200" />
            <div className="mt-3 h-7 w-28 rounded bg-slate-200" />
          </div>
        ))}
      </div>
      <div className="h-64 rounded-2xl border border-slate-200 bg-white" />
    </div>
  );
}

export function App() {
  const data = useElprisData();
  const gridPreset = getGridTariffPreset(data.gridOperatorId);

  const handleSelectFixedProduct = useCallback(
    (product: ElectricityProduct) => {
      data.markFixedEdited();
      const isBenchmark =
        product.rateLockType === "benchmark" ||
        (data.productsData?.benchmarks ?? []).some((b) => b.id === product.id);
      data.setFixedContract(
        buildFixedContractFromProduct(product, data.priceArea, isBenchmark),
      );
    },
    [data.markFixedEdited, data.priceArea, data.productsData?.benchmarks, data.setFixedContract],
  );

  const selectedFixedProduct =
    data.fixedContract.mode === "product" ? data.fixedContract.product ?? null : null;

  // Show skeleton whenever spot prices for the *current* area are not available yet
  // (spotSeries is area-keyed in useElprisData, so it is null right after an area switch).
  const showSkeleton =
    (!data.spotSeries && !data.pricesError) ||
    (!!data.spotSeries && !data.backtest && data.analysisPending);

  return (
    // overflow-x-clip (not hidden) so the sticky header keeps working: overflow:hidden creates a
    // scroll container that breaks `position: sticky` for descendants.
    <div className="min-h-screen bg-slate-50 text-slate-900 overflow-x-clip">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-slate-900 focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-white"
      >
        Spring til hovedindhold
      </a>
      <HeaderBar
        priceArea={data.priceArea}
        onPriceAreaChange={data.setPriceArea}
        windowYears={data.windowYears}
        onWindowYearsChange={data.setWindowYears}
        billView={data.billView}
        onBillViewChange={data.setBillView}
        vatMode={data.vatMode}
        onVatModeChange={data.setVatMode}
        gridOperatorId={data.gridOperatorId}
        onGridOperatorChange={data.setGridOperatorId}
        gridOperatorAreaMismatch={data.gridOperatorAreaMismatch}
      />

      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto max-w-6xl space-y-6 px-4 py-6 sm:px-6 sm:py-8 scroll-mt-28"
      >
        {/* Global error banner for spot prices */}
        {data.pricesError && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900"
          >
            <div className="flex items-start gap-2.5">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-700" aria-hidden="true" />
              <div>
                <p className="font-semibold">
                  Kunne ikke hente historiske spotpriser ({data.priceArea})
                </p>
                <p className="text-xs text-red-800">{data.pricesError}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={data.retryPrices}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-lg bg-red-700 px-4 py-2 text-sm font-semibold text-white hover:bg-red-800 cursor-pointer focus:outline-none focus-visible:ring-4 focus-visible:ring-red-400 focus-visible:ring-offset-2"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              Prøv igen
            </button>
          </div>
        )}

        <DataSourcePanel
          priceArea={data.priceArea}
          demoProfileId={data.demoProfileId}
          onSelectDemoProfile={data.selectDemoProfile}
          customDataset={data.customDataset}
          onUploadedDataset={data.setUploadedDataset}
          onClearCustomDataset={data.clearCustomDataset}
          activeDataset={data.activeDataset}
          eloverblikSession={data.eloverblikSession}
          eloverblikMeteringPoints={data.eloverblikMeteringPoints}
          eloverblikLoading={data.eloverblikLoading}
          eloverblikSyncing={data.eloverblikSyncing}
          eloverblikError={data.eloverblikError}
          onConnectEloverblik={data.connectEloverblik}
          onRefreshMeteringPoints={data.refreshEloverblikMeteringPoints}
          onSyncMeteringPoint={data.syncMeteringPoint}
          onClearEloverblikSession={data.clearEloverblikSession}
        />

        <ContractControls
          priceArea={data.priceArea}
          vatMode={data.vatMode}
          annualKwh={data.activeAnnualKwh}
          productsData={data.productsData}
          productsLoading={data.productsLoading}
          productsError={data.productsError}
          onRetryProducts={data.retryProducts}
          variableContract={data.variableContract}
          onVariableChange={data.setVariableContract}
          fixedContract={data.fixedContract}
          onFixedChange={data.setFixedContract}
          onMarkFixedEdited={data.markFixedEdited}
          cheapestFixedTermProduct={data.cheapestFixedTermProduct}
          onSelectFixedProduct={handleSelectFixedProduct}
          backtest={data.backtest}
        />

        {showSkeleton ? (
          <AnalysisSkeleton />
        ) : data.backtest && data.spotSeries ? (
          <div
            aria-busy={data.analysisPending}
            className={`space-y-6 transition-opacity duration-150 ${
              data.analysisPending ? "opacity-70" : "opacity-100"
            }`}
          >
            <p role="status" aria-live="polite" className="sr-only">
              {data.analysisPending ? "Opdaterer beregningen…" : ""}
            </p>
            <VerdictHero
              backtest={data.backtest}
              billView={data.billView}
              vatMode={data.vatMode}
              windowYears={data.windowYears}
              onWindowYearsChange={data.setWindowYears}
              gridOperatorName={gridPreset.name}
              fixedRateLockType={selectedFixedProduct?.rateLockType}
              analysisPending={data.analysisPending}
            />

            <HistoricalCharts
              backtest={data.backtest}
              billView={data.billView}
              vatMode={data.vatMode}
            />

            {data.forecast && (
              <ForecastSection
                forecast={data.forecast}
                billView={data.billView}
                vatMode={data.vatMode}
                priceArea={data.priceArea}
                horizonMonths={data.horizonMonths}
                onHorizonChange={data.setHorizonMonths}
                riskProfile={data.riskProfile}
                onRiskProfileChange={data.setRiskProfile}
                expectedSpotAnchorDkkExMoms={data.expectedSpotAnchorDkkExMoms}
                onSpotAnchorChange={data.setExpectedSpotAnchorDkkExMoms}
                recommendedAnchorExMoms={data.recommendedAnchorExMoms}
                anchorExplanationDa={data.anchorExplanationDa}
                trailing12mSpotAvgExMoms={data.trailing12mSpotAvgExMoms}
                trailing36mSpotAvgExMoms={data.trailing36mSpotAvgExMoms}
                selectedFixedProduct={selectedFixedProduct}
                cheapestFixedTermProduct={data.cheapestFixedTermProduct}
                onSelectFixedProduct={handleSelectFixedProduct}
                modifiers={data.modifiers}
                onToggleModifier={data.toggleModifier}
                backtest={data.backtest}
                forecastFixedRateExMoms={data.fixedContract.fixedPriceDkkExMoms}
                analysisPending={data.analysisPending}
              />
            )}
          </div>
        ) : null}
      </main>

      <div className="mx-auto max-w-6xl px-4 pb-8 sm:px-6">
        <MethodologyFooter />
      </div>
    </div>
  );
}

export default App;
