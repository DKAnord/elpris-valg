import { AlertCircle, CheckCircle2, ChevronDown, X } from "lucide-react";
import type { ConsumptionDataset, ResolvedEloverblikCharges } from "../types/domain.ts";
import { formatDateDa, formatKwh, formatNumberDa } from "./uiHelpers.ts";
import type { RetainedUploadSource } from "./useConsumptionFileUpload.ts";

export function DatasetQualityNotices({
  dataset,
  compact = false,
}: {
  dataset: ConsumptionDataset;
  compact?: boolean;
}) {
  const { warning, notices } = dataset.quality;
  if (!warning && (!notices || notices.length === 0)) return null;
  const iconCls = compact
    ? "mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700"
    : "mt-0.5 h-4 w-4 shrink-0 text-amber-700";
  const boxCls = compact
    ? "flex flex-col gap-1 border-t border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900 rounded-b-2xl sm:px-6"
    : "flex flex-col gap-1 border-b border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900 sm:px-6";

  return (
    <div role="status" aria-live="polite" className={boxCls}>
      {warning && (
        <div className="flex items-start gap-2">
          <AlertCircle className={iconCls} aria-hidden="true" />
          <span>{warning}</span>
        </div>
      )}
      {notices?.map((notice, idx) => (
        <div key={idx} className="flex items-start gap-2">
          <AlertCircle className={iconCls} aria-hidden="true" />
          <span>{notice}</span>
        </div>
      ))}
    </div>
  );
}

export function CollapsedDataSourceBar({
  customDataset,
  eloverblikCharges,
  onExpand,
}: {
  customDataset: ConsumptionDataset;
  eloverblikCharges: ResolvedEloverblikCharges | null;
  onExpand: () => void;
}) {
  const activeQuality = customDataset.quality;
  return (
    <section
      id="data-source-body"
      aria-labelledby="data-source-heading"
      className="rounded-2xl border border-emerald-200 bg-emerald-50/80 shadow-xs scroll-mt-28"
    >
      <h2 id="data-source-heading" className="sr-only">
        1. Vælg forbrugsdata
      </h2>
      <div className="flex items-center justify-between gap-2 px-4 py-2 sm:px-6">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" aria-hidden="true" />
          <span className="truncate text-xs font-semibold text-emerald-950 sm:text-sm">
            {customDataset.label}
          </span>
          <span className="hidden shrink-0 items-center rounded-full border border-emerald-200 bg-white px-2.5 py-0.5 text-[11px] font-medium text-emerald-800 tabular-nums sm:inline-flex">
            {formatNumberDa(activeQuality.coveragePct, 0)}&nbsp;% ·{" "}
            {formatDateDa(customDataset.fromUtcMs)} – {formatDateDa(customDataset.toUtcMs)}
          </span>
          {eloverblikCharges && (
            <span className="hidden shrink-0 items-center rounded-full border border-emerald-300 bg-emerald-100/80 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-900 sm:inline-flex">
              Eloverblik-tarif: {eloverblikCharges.operatorLabel}
            </span>
          )}
        </div>
        <button
          type="button"
          aria-expanded={false}
          aria-controls="data-source-body"
          onClick={onExpand}
          className="inline-flex min-h-11 sm:min-h-9 shrink-0 items-center gap-1 rounded-lg border border-emerald-300 bg-white px-3 py-1.5 text-xs font-semibold text-emerald-950 hover:bg-emerald-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-1 cursor-pointer whitespace-nowrap"
        >
          <span>Skift data</span>
          <ChevronDown className="h-4 w-4 shrink-0" aria-hidden="true" />
        </button>
      </div>
      <DatasetQualityNotices dataset={customDataset} compact />
    </section>
  );
}

export function ActiveCustomDatasetBanner({
  customDataset,
  eloverblikCharges,
  uploadedSource,
  parsing,
  onSwitchUploadMp,
  onUseDemo,
}: {
  customDataset: ConsumptionDataset;
  eloverblikCharges: ResolvedEloverblikCharges | null;
  uploadedSource: RetainedUploadSource | null;
  parsing: boolean;
  onSwitchUploadMp: (mpId: string) => void;
  onUseDemo: () => void;
}) {
  const activeQuality = customDataset.quality;
  const uploadMeteringPointIds =
    customDataset.source === "upload" && uploadedSource
      ? (activeQuality.meteringPointIds ?? [])
      : [];

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-emerald-200 bg-emerald-50/80 px-4 py-2.5 sm:px-6">
      <div className="flex flex-wrap items-center gap-2 min-w-0">
        <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" aria-hidden="true" />
        <span className="text-xs font-semibold text-emerald-950 truncate max-w-full">
          Aktivt datasæt: {customDataset.label}
        </span>
        <span className="inline-flex items-center rounded-xl sm:rounded-full bg-white px-2.5 py-0.5 text-[11px] font-medium text-emerald-800 border border-emerald-200 tabular-nums">
          {formatNumberDa(activeQuality.coveragePct, 0)}&nbsp;% dækning ·{" "}
          {formatNumberDa(activeQuality.coveredDays, 0)}&nbsp;dage ·{" "}
          {formatDateDa(customDataset.fromUtcMs)} – {formatDateDa(customDataset.toUtcMs)}
        </span>
        {eloverblikCharges && (
          <span className="inline-flex items-center rounded-xl sm:rounded-full bg-emerald-100/80 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-900 border border-emerald-300">
            Eloverblik-tarif: {eloverblikCharges.operatorLabel}
          </span>
        )}
        {activeQuality.productionKwhExcluded > 0 && (
          <span className="inline-flex items-center rounded-xl sm:rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-medium text-amber-900 border border-amber-200 tabular-nums">
            Ekskl. {formatKwh(activeQuality.productionKwhExcluded, 0)} produktion/eksport
          </span>
        )}
        {activeQuality.resolution === "day" && (
          <span className="inline-flex items-center gap-1 rounded-xl sm:rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-medium text-amber-900 border border-amber-200">
            <AlertCircle className="h-3 w-3 shrink-0" aria-hidden="true" />
            Døgnværdier (mindre præcis spotmatch)
          </span>
        )}
        {uploadMeteringPointIds.length > 1 && uploadedSource && (
          <label
            htmlFor="upload-metering-point-select"
            className="inline-flex items-center gap-1.5 text-[11px] font-medium text-emerald-950"
          >
            <span>Målepunkt:</span>
            <select
              id="upload-metering-point-select"
              name="upload-metering-point"
              disabled={parsing}
              value={uploadedSource.selectedMeteringPointId}
              onChange={(e) => onSwitchUploadMp(e.target.value)}
              className="min-h-11 sm:min-h-9 rounded-lg border border-slate-500 bg-white px-2 py-1 text-xs font-medium text-slate-900"
            >
              <option value="">Alle (lagt sammen)</option>
              {uploadMeteringPointIds.map((mpId) => (
                <option key={mpId} value={mpId}>
                  {mpId}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <button
        type="button"
        onClick={onUseDemo}
        className="inline-flex min-h-11 lg:min-h-9 items-center gap-1 text-xs font-medium text-emerald-900 underline hover:text-emerald-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-1 rounded cursor-pointer"
      >
        <X className="h-3.5 w-3.5" aria-hidden="true" />
        Brug demo-profil
      </button>
    </div>
  );
}
