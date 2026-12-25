import { useEffect, useRef, useState } from "react";
import { ChevronUp, FileSpreadsheet, KeyRound, Sparkles } from "lucide-react";
import type { EloverblikChargesSyncStatus } from "../hooks/eloverblikSyncFlow.ts";
import { DEMO_PROFILE_META } from "../lib/engine/demo-profiles.ts";
import type {
  ConsumptionDataset,
  DemoProfileId,
  EloverblikMeteringPoint,
  PriceArea,
  ResolvedEloverblikCharges,
  WindowYears,
} from "../types/domain.ts";
import {
  ActiveCustomDatasetBanner,
  CollapsedDataSourceBar,
  DatasetQualityNotices,
} from "./ActiveDatasetBanners.tsx";
import { EloverblikSourceTab } from "./EloverblikSourceTab.tsx";
import { UploadSourceTab } from "./UploadSourceTab.tsx";
import { formatDateDa, formatKwh, formatNumberDa } from "./uiHelpers.ts";
import { useConsumptionFileUpload } from "./useConsumptionFileUpload.ts";

type SourceTab = "demo" | "upload" | "eloverblik";

const SOURCE_TABS = [
  { id: "demo", label: "Demo-profiler", icon: Sparkles },
  { id: "upload", label: "Upload fil", icon: FileSpreadsheet },
  { id: "eloverblik", label: "Eloverblik", icon: KeyRound },
] as const;

const DEMO_MOBILE_HINTS: Record<DemoProfileId, string> = {
  lejlighed: "Jævnt forbrug",
  parcelhus: "Aften- og weekendtop",
  elbil_nat: "Smartladning kl.\u00a000–05",
  elbil_aften: "Aftenladning kl.\u00a017–21",
  varmepumpe: "Højt vinterforbrug",
};

interface DataSourcePanelProps {
  priceArea: PriceArea;
  demoProfileId: DemoProfileId;
  onSelectDemoProfile: (id: DemoProfileId) => void;
  customDataset: ConsumptionDataset | null;
  onUploadedDataset: (dataset: ConsumptionDataset) => void;
  onClearCustomDataset: () => void;
  activeDataset: ConsumptionDataset | null;
  eloverblikSession: { accessToken: string; expiresAtIso: string } | null;
  eloverblikMeteringPoints: EloverblikMeteringPoint[];
  eloverblikLoading: boolean;
  eloverblikSyncing: boolean;
  eloverblikError: string | null;
  eloverblikCharges?: ResolvedEloverblikCharges | null;
  eloverblikChargesStatus?: EloverblikChargesSyncStatus | null;
  eloverblikChargesNoticeDa?: string | null;
  onConnectEloverblik: (refreshToken: string) => Promise<void>;
  onRefreshMeteringPoints: () => Promise<void>;
  onSyncMeteringPoint: (mpId: string, years: WindowYears) => Promise<boolean>;
  onClearEloverblikSession: () => void;
}

export function DataSourcePanel({
  priceArea,
  demoProfileId,
  onSelectDemoProfile,
  customDataset,
  onUploadedDataset,
  onClearCustomDataset,
  activeDataset,
  eloverblikSession,
  eloverblikMeteringPoints,
  eloverblikLoading,
  eloverblikSyncing,
  eloverblikError,
  eloverblikCharges = null,
  eloverblikChargesStatus = null,
  eloverblikChargesNoticeDa = null,
  onConnectEloverblik,
  onRefreshMeteringPoints,
  onSyncMeteringPoint,
  onClearEloverblikSession,
}: DataSourcePanelProps) {
  const [activeTab, setActiveTab] = useState<SourceTab>("demo");
  const [syncSuccess, setSyncSuccess] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const tabRefs = useRef<Record<SourceTab, HTMLButtonElement | null>>({
    demo: null,
    upload: null,
    eloverblik: null,
  });

  const upload = useConsumptionFileUpload({
    priceArea,
    customDataset,
    onUploadedDataset,
    onAutoCollapse: () => setCollapsed(true),
  });

  useEffect(() => {
    if (!customDataset) {
      setCollapsed(false);
      setSyncSuccess(null);
      return;
    }
    if (customDataset.source !== "eloverblik") setSyncSuccess(null);
  }, [customDataset]);

  const visibleSyncSuccess =
    eloverblikError || !eloverblikSession || customDataset?.source !== "eloverblik"
      ? null
      : syncSuccess;

  const handleTabKeyDown = (e: React.KeyboardEvent, idx: number) => {
    let nextIdx: number | null = null;
    if (e.key === "ArrowRight") nextIdx = (idx + 1) % SOURCE_TABS.length;
    else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + SOURCE_TABS.length) % SOURCE_TABS.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = SOURCE_TABS.length - 1;
    if (nextIdx === null) return;
    e.preventDefault();
    const nextTab = SOURCE_TABS[nextIdx].id;
    setActiveTab(nextTab);
    tabRefs.current[nextTab]?.focus();
  };

  const handleSyncRequest = async (mpId: string, years: WindowYears) => {
    upload.invalidatePendingParse();
    setSyncSuccess(null);
    const ok = await onSyncMeteringPoint(mpId, years);
    if (ok) {
      setSyncSuccess(`Forbrugsdata for ${years}\u00a0år er hentet og indlæst i beregneren.`);
      setCollapsed(true);
    }
  };

  if (customDataset && collapsed) {
    return (
      <CollapsedDataSourceBar
        customDataset={customDataset}
        eloverblikCharges={eloverblikCharges}
        onExpand={() => setCollapsed(false)}
      />
    );
  }

  return (
    <section
      id="data-source-body"
      aria-labelledby="data-source-heading"
      className="space-y-3 scroll-mt-28"
    >
      <div className="flex flex-col gap-2.5 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex items-start justify-between gap-2 min-w-0">
          <div className="min-w-0">
            <h2 id="data-source-heading" className="text-base font-semibold text-slate-900">
              1. Vælg forbrugsdata
            </h2>
            <p className="mt-0.5 text-xs text-slate-600 sm:text-sm">
              Test hurtigt med en typisk dansk husstand – eller brug dit eget timeforbrug fra
              Eloverblik.
            </p>
          </div>
          {customDataset && (
            <button
              type="button"
              aria-expanded={true}
              aria-controls="data-source-body"
              onClick={() => setCollapsed(true)}
              className="inline-flex min-h-11 sm:min-h-9 shrink-0 items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
            >
              <span>Minimer</span>
              <ChevronUp className="h-4 w-4 shrink-0" aria-hidden="true" />
            </button>
          )}
        </div>

        <div
          role="tablist"
          aria-label="Kilde til forbrugsdata"
          className="inline-flex w-full sm:w-auto rounded-xl border border-slate-200 bg-slate-100/90 p-1"
        >
          {SOURCE_TABS.map(({ id, label, icon: Icon }, idx) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                ref={(el) => {
                  tabRefs.current[id] = el;
                }}
                role="tab"
                type="button"
                aria-selected={active}
                tabIndex={active ? 0 : -1}
                id={`source-tab-${id}`}
                aria-controls={`source-panel-${id}`}
                onClick={() => setActiveTab(id)}
                onKeyDown={(e) => handleTabKeyDown(e, idx)}
                className={`flex flex-auto min-h-11 sm:min-h-9 min-w-0 sm:flex-initial items-center justify-center gap-1 sm:gap-1.5 rounded-lg px-2 sm:px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                  active
                    ? "bg-white text-slate-900 ring-1 ring-slate-200/90"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                <Icon className="h-3.5 w-3.5 shrink-0 max-[350px]:hidden" aria-hidden="true" />
                <span>{label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {customDataset && (
        <div className="overflow-hidden rounded-2xl border border-emerald-200 bg-white">
          <ActiveCustomDatasetBanner
            customDataset={customDataset}
            eloverblikCharges={eloverblikCharges}
            uploadedSource={upload.uploadedSource}
            parsing={upload.parsing}
            onSwitchUploadMp={(mpId) => void upload.handleSwitchUploadMeteringPoint(mpId)}
            onUseDemo={() => {
              upload.resetUploadUi();
              onClearCustomDataset();
            }}
          />
          <DatasetQualityNotices dataset={customDataset} />
        </div>
      )}

      {activeTab === "demo" && (
        <div
          role="tabpanel"
          id="source-panel-demo"
          aria-labelledby="source-tab-demo"
          className="space-y-2.5"
        >
          {customDataset && (
            <p className="rounded-xl border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-xs text-emerald-900">
              Dit eget datasæt er fortsat aktivt. Vælg en profil herunder for at skifte tilbage til
              demo-data.
            </p>
          )}
          <div className="grid grid-cols-2 gap-2 sm:gap-3 lg:grid-cols-5">
            {DEMO_PROFILE_META.map((profile, idx) => {
              const selected = !customDataset && demoProfileId === profile.id;
              const isSpanningFifth =
                DEMO_PROFILE_META.length % 2 === 1 && idx === DEMO_PROFILE_META.length - 1;
              return (
                <button
                  key={profile.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => {
                    upload.resetUploadUi();
                    onSelectDemoProfile(profile.id);
                  }}
                  className={`flex min-h-11 flex-col items-start justify-between rounded-2xl border px-3 py-2.5 text-left transition-colors cursor-pointer sm:p-3.5 ${
                    isSpanningFifth ? "col-span-2 lg:col-span-1" : ""
                  } ${
                    selected
                      ? "border-slate-900 bg-slate-900 text-white"
                      : "border-slate-200/90 bg-white text-slate-900 hover:border-slate-300 hover:bg-slate-50/60"
                  }`}
                >
                  <div className="w-full">
                    <div
                      className={
                        isSpanningFifth
                          ? "flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 lg:block"
                          : "block"
                      }
                    >
                      <span className="text-[13px] sm:text-sm font-semibold leading-snug">
                        {profile.name}
                      </span>
                      <p
                        className={`mt-0.5 text-xs font-medium tabular-nums ${
                          selected ? "text-emerald-300" : "text-emerald-700"
                        }`}
                      >
                        ca. {formatKwh(profile.annualKwh, 0)}/år
                      </p>
                    </div>
                    <p
                      className={`mt-1 sm:hidden text-xs leading-snug ${
                        selected ? "text-slate-200" : "text-slate-600"
                      }`}
                    >
                      {DEMO_MOBILE_HINTS[profile.id]}
                    </p>
                    <p
                      className={`mt-1.5 hidden sm:block text-xs leading-snug ${
                        selected ? "text-slate-300" : "text-slate-600"
                      }`}
                    >
                      {profile.description}
                    </p>
                  </div>
                  <span
                    className={`mt-2.5 hidden sm:block w-full border-t pt-2 text-xs leading-snug ${
                      selected
                        ? "border-white/15 text-slate-200"
                        : "border-slate-200/80 text-slate-600"
                    }`}
                  >
                    {profile.highlight}
                  </span>
                </button>
              );
            })}
          </div>
          {activeDataset && !customDataset && (
            <p className="text-xs text-slate-600 tabular-nums">
              Aktiv demo: <strong className="text-slate-700">{activeDataset.label}</strong> ·{" "}
              {formatDateDa(activeDataset.fromUtcMs)} – {formatDateDa(activeDataset.toUtcMs)} ·{" "}
              {formatNumberDa(activeDataset.points.length, 0)} timedatapunkter
            </p>
          )}
        </div>
      )}

      {activeTab === "upload" && (
        <div className="rounded-2xl border border-slate-200/90 bg-white p-4 sm:p-5">
          <UploadSourceTab
            parsing={upload.parsing}
            dragOver={upload.dragOver}
            setDragOver={upload.setDragOver}
            uploadError={upload.uploadError}
            pendingMapping={upload.pendingMapping}
            setPendingMapping={upload.setPendingMapping}
            fileInputRef={upload.fileInputRef}
            onFileSelected={(f) => void upload.handleFile(f)}
            onApplyMapping={() => void upload.handleApplyMapping()}
          />
        </div>
      )}

      {activeTab === "eloverblik" && (
        <div className="rounded-2xl border border-slate-200/90 bg-white p-4 sm:p-5">
          <EloverblikSourceTab
            eloverblikSession={eloverblikSession}
            eloverblikMeteringPoints={eloverblikMeteringPoints}
            eloverblikLoading={eloverblikLoading}
            eloverblikSyncing={eloverblikSyncing}
            eloverblikError={eloverblikError}
            eloverblikChargesStatus={eloverblikChargesStatus}
            eloverblikChargesNoticeDa={eloverblikChargesNoticeDa}
            visibleSyncSuccess={visibleSyncSuccess}
            onConnectEloverblik={onConnectEloverblik}
            onRefreshMeteringPoints={onRefreshMeteringPoints}
            onSyncRequest={handleSyncRequest}
            onClearSession={() => {
              onClearEloverblikSession();
              setSyncSuccess(null);
            }}
          />
        </div>
      )}
    </section>
  );
}
