import { useCallback } from "react";
import { RefreshCw } from "lucide-react";
import { ContractControls } from "./components/ContractControls.tsx";
import { DataSourcePanel } from "./components/DataSourcePanel.tsx";
import { ForecastSection } from "./components/ForecastSection.tsx";
import { HeaderBar } from "./components/HeaderBar.tsx";
import { HistoricalCharts } from "./components/HistoricalCharts.tsx";
import { MethodologyFooter } from "./components/MethodologyFooter.tsx";
import { QuickVerdictRibbon } from "./components/QuickVerdictRibbon.tsx";
import { VerdictHero } from "./components/VerdictHero.tsx";
import { buildFixedContractFromProduct, useElprisData } from "./hooks/useElprisData.ts";
import { DEMO_PROFILE_META } from "./lib/engine/demo-profiles.ts";
import type { ElectricityProduct } from "./types/domain.ts";

function AnalysisSkeleton() {
  return (
    <div
      role="status"
      aria-live="polite"
      className="space-y-4 animate-pulse"
      aria-busy="true"
      aria-label="Henter historiske spotpriser og beregner resultat"
    >
      <div className="h-32 rounded-2xl border border-slate-200/90 bg-white p-5">
        <div className="h-5 w-40 rounded-full bg-slate-200" />
        <div className="mt-3 h-8 w-72 max-w-full rounded-lg bg-slate-200" />
        <div className="mt-2 h-4 w-96 max-w-full rounded bg-slate-100" />
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {[0, 1, 2, 3].map((k) => (
          <div key={k} className="h-24 rounded-2xl border border-slate-200/90 bg-white p-4">
            <div className="h-3 w-24 rounded bg-slate-200" />
            <div className="mt-3 h-7 w-28 rounded bg-slate-200" />
          </div>
        ))}
      </div>
      <div className="h-64 rounded-2xl border border-slate-200/90 bg-white" />
    </div>
  );
}

export function App() {
  const data = useElprisData();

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
    data.fixedContract.mode === "product" ? (data.fixedContract.product ?? null) : null;

  const showSkeleton =
    (!data.spotSeries && !data.pricesError) ||
    (!!data.spotSeries && !data.backtest && data.analysisPending);

  const ribbonAnnualKwh = data.customDataset
    ? data.activeAnnualKwh
    : (DEMO_PROFILE_META.find((m) => m.id === data.demoProfileId)?.annualKwh ??
      data.activeAnnualKwh);

  return (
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
        tariffScheduleMode={data.tariffScheduleMode}
        onTariffScheduleModeChange={data.setTariffScheduleMode}
        eloverblikCharges={data.eloverblikCharges}
        onDismissEloverblikCharges={data.dismissEloverblikChargesOverride}
      />

      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto max-w-6xl space-y-4 px-4 py-4 sm:space-y-5 sm:px-6 sm:py-6 scroll-mt-28"
      >
        <QuickVerdictRibbon
          backtest={data.backtest}
          loading={showSkeleton}
          hasError={Boolean(data.pricesError)}
          billView={data.billView}
          vatMode={data.vatMode}
          windowYears={data.windowYears}
          datasetLabel={data.activeDataset?.label ?? "Valgt forbrug"}
          annualKwh={ribbonAnnualKwh}
          analysisPending={data.analysisPending}
        />

        {data.pricesError && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200/90 bg-white px-4 py-3 text-sm text-slate-900"
          >
            <div className="flex items-start gap-2.5">
              <span
                className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-amber-500"
                aria-hidden="true"
              />
              <div>
                <p className="font-semibold text-slate-900">
                  Kunne ikke hente historiske spotpriser ({data.priceArea})
                </p>
                <p className="text-xs text-slate-600">{data.pricesError}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={data.retryPrices}
              className="inline-flex min-h-11 sm:min-h-9 items-center gap-1.5 rounded-lg border border-slate-300 bg-slate-50 px-3.5 py-1.5 text-xs font-semibold text-slate-800 hover:bg-white cursor-pointer"
            >
              <RefreshCw className="h-3.5 w-3.5 text-slate-600" aria-hidden="true" />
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
          eloverblikCharges={data.eloverblikCharges}
          eloverblikChargesStatus={data.eloverblikChargesStatus}
          eloverblikChargesNoticeDa={data.eloverblikChargesNoticeDa}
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
              gridOperatorName={data.activeGridPreset.name}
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
