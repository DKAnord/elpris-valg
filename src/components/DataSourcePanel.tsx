import { useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  FileSpreadsheet,
  KeyRound,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import type {
  ColumnMapping,
  ConsumptionDataset,
  DemoProfileId,
  EloverblikMeteringPoint,
  PriceArea,
  WindowYears,
} from "../types/domain";
import { DEMO_PROFILE_META } from "../lib/engine/demo-profiles";
import { MAX_UPLOAD_BYTES } from "../lib/parsers/csv-xlsx";
import {
  applyColumnMappingAsync,
  parseConsumptionBytesAsync,
} from "../lib/parsers/parse-async";
import { fileTooLargeMessage } from "../lib/parsers/parse-shared";
import { formatDateDa, formatKwh, formatNumberDa } from "./uiHelpers";

type SourceTab = "demo" | "upload" | "eloverblik";

const SOURCE_TABS = [
  { id: "demo", label: "Demo-profiler", icon: Sparkles },
  { id: "upload", label: "Upload fil", icon: FileSpreadsheet },
  { id: "eloverblik", label: "Eloverblik", icon: KeyRound },
] as const;

const END_INTERVAL_HEADER_RE = /til\s*dato|end\s*date|to\s*date|slut/i;

const DEMO_MOBILE_HINTS: Record<DemoProfileId, string> = {
  lejlighed: "Jævnt forbrug",
  parcelhus: "Aften- og weekendtop",
  elbil_nat: "Ladning kl.\u00a000–05",
  elbil_aften: "Ladning kl.\u00a017–21",
  varmepumpe: "Højt vinterforbrug",
};

interface PendingMappingState {
  filename: string;
  delimiter: string;
  headers: string[];
  previewRows: string[][];
  reason: string;
  bytes: Uint8Array;
  mapping: ColumnMapping;
}

interface RetainedUploadSource {
  bytes: Uint8Array;
  filename: string;
  delimiter?: string;
  mapping?: ColumnMapping;
  selectedMeteringPointId: string;
}

interface DataSourcePanelProps {
  priceArea: PriceArea;
  demoProfileId: DemoProfileId;
  onSelectDemoProfile: (id: DemoProfileId) => void;
  customDataset: ConsumptionDataset | null;
  onUploadedDataset: (dataset: ConsumptionDataset) => void;
  onClearCustomDataset: () => void;
  activeDataset: ConsumptionDataset | null;
  // Eloverblik props
  eloverblikSession: { accessToken: string; expiresAtIso: string } | null;
  eloverblikMeteringPoints: EloverblikMeteringPoint[];
  eloverblikLoading: boolean;
  eloverblikSyncing: boolean;
  eloverblikError: string | null;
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
  onConnectEloverblik,
  onRefreshMeteringPoints,
  onSyncMeteringPoint,
  onClearEloverblikSession,
}: DataSourcePanelProps) {
  const [activeTab, setActiveTab] = useState<SourceTab>("demo");
  const [dragOver, setDragOver] = useState(false);
  const [parsing, setParsing] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [pendingMapping, setPendingMapping] =
    useState<PendingMappingState | null>(null);
  const [uploadedSource, setUploadedSource] =
    useState<RetainedUploadSource | null>(null);
  const parseSeqRef = useRef<number>(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const tabRefs = useRef<Record<SourceTab, HTMLButtonElement | null>>({
    demo: null,
    upload: null,
    eloverblik: null,
  });

  const [refreshTokenInput, setRefreshTokenInput] = useState("");
  const [selectedMpId, setSelectedMpId] = useState<string>("");
  const [syncYears, setSyncYears] = useState<WindowYears>(3);
  const [syncSuccess, setSyncSuccess] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(false);

  // Drop retained upload bytes when dataset is cleared or replaced by demo/Eloverblik,
  // and keep the panel expanded whenever no custom dataset is active.
  useEffect(() => {
    if (!customDataset) {
      setCollapsed(false);
      setUploadedSource(null);
      setSyncSuccess(null);
      return;
    }
    if (customDataset.source !== "upload") {
      setUploadedSource(null);
    }
    if (customDataset.source !== "eloverblik") {
      setSyncSuccess(null);
    }
  }, [customDataset]);

  const invalidatePendingParse = () => {
    parseSeqRef.current += 1;
    setParsing(false);
  };

  const visibleSyncSuccess =
    eloverblikError || !eloverblikSession || customDataset?.source !== "eloverblik"
      ? null
      : syncSuccess;

  const handleTabKeyDown = (e: React.KeyboardEvent, idx: number) => {
    let nextIdx: number | null = null;
    if (e.key === "ArrowRight") nextIdx = (idx + 1) % SOURCE_TABS.length;
    else if (e.key === "ArrowLeft")
      nextIdx = (idx - 1 + SOURCE_TABS.length) % SOURCE_TABS.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = SOURCE_TABS.length - 1;
    if (nextIdx === null) return;
    e.preventDefault();
    const nextTab = SOURCE_TABS[nextIdx].id;
    setActiveTab(nextTab);
    tabRefs.current[nextTab]?.focus();
  };

  const handleFile = async (file: File) => {
    const seq = ++parseSeqRef.current;
    setParsing(true);
    setUploadError(null);
    setPendingMapping(null);
    try {
      if (file.size > MAX_UPLOAD_BYTES) {
        if (parseSeqRef.current === seq) {
          setUploadError(fileTooLargeMessage(file.size));
        }
        return;
      }
      // Read the file once; retain bytes for manual re-mapping and multi-metering-point switching.
      const bytes = new Uint8Array(await file.arrayBuffer());
      const filename = file.name || "forbrug.csv";
      const result = await parseConsumptionBytesAsync(bytes, filename, priceArea);
      if (parseSeqRef.current !== seq) return;

      if (result.ok) {
        setUploadedSource({
          bytes,
          filename,
          selectedMeteringPointId: result.dataset.meteringPointId ?? "",
        });
        onUploadedDataset(result.dataset);
        setCollapsed(true);
      } else if (result.needsMapping) {
        const s = result.suggestedMapping;
        setPendingMapping({
          filename: result.filename,
          delimiter: result.delimiter,
          headers: result.headers,
          previewRows: result.previewRows,
          reason: result.reason,
          bytes,
          mapping: {
            dateCol: s.dateCol ?? 0,
            timeCol: s.timeCol,
            valueCol: s.valueCol ?? Math.min(1, Math.max(0, result.headers.length - 1)),
            endDateCol: s.endDateCol,
            unit: s.unit ?? "kwh",
            timezone: s.timezone ?? "dk",
            isEndInterval: s.isEndInterval,
            productionCol: s.productionCol,
            typeCol: s.typeCol,
            unitCol: s.unitCol,
            meteringPointCol: s.meteringPointCol,
            meteringPointId: s.meteringPointId,
          },
        });
      } else {
        setUploadError(result.error);
      }
    } catch (err: unknown) {
      if (parseSeqRef.current !== seq) return;
      setUploadError(
        err instanceof Error
          ? `Kunne ikke læse filen: ${err.message}`
          : "Ukendt fejl ved indlæsning af filen.",
      );
    } finally {
      if (parseSeqRef.current === seq) {
        setParsing(false);
      }
    }
  };

  const handleApplyMapping = async () => {
    if (!pendingMapping) return;
    const seq = ++parseSeqRef.current;
    const currentMapping = pendingMapping;
    setParsing(true);
    setUploadError(null);
    try {
      const result = await applyColumnMappingAsync({
        bytes: currentMapping.bytes,
        filename: currentMapping.filename,
        delimiter: currentMapping.delimiter,
        mapping: currentMapping.mapping,
        priceArea,
        meteringPointId: currentMapping.mapping.meteringPointId,
      });
      if (parseSeqRef.current !== seq) return;
      if (result.ok) {
        setUploadedSource({
          bytes: currentMapping.bytes,
          filename: currentMapping.filename,
          delimiter: currentMapping.delimiter,
          mapping: currentMapping.mapping,
          selectedMeteringPointId:
            currentMapping.mapping.meteringPointId ??
            result.dataset.meteringPointId ??
            "",
        });
        onUploadedDataset(result.dataset);
        setPendingMapping(null);
        setCollapsed(true);
      } else if (!result.needsMapping) {
        setUploadError(result.error);
      } else {
        setUploadError(result.reason);
      }
    } catch (err: unknown) {
      if (parseSeqRef.current !== seq) return;
      setUploadError(
        err instanceof Error
          ? `Kunne ikke læse filen: ${err.message}`
          : "Ukendt fejl ved indlæsning af filen.",
      );
    } finally {
      if (parseSeqRef.current === seq) {
        setParsing(false);
      }
    }
  };

  const handleSwitchUploadMeteringPoint = async (nextMpId: string) => {
    if (!uploadedSource) return;
    const seq = ++parseSeqRef.current;
    const src = uploadedSource;
    setParsing(true);
    setUploadError(null);
    try {
      const result =
        src.mapping && src.delimiter
          ? await applyColumnMappingAsync({
              bytes: src.bytes,
              filename: src.filename,
              delimiter: src.delimiter,
              mapping: {
                ...src.mapping,
                meteringPointId: nextMpId || undefined,
              },
              priceArea,
              meteringPointId: nextMpId || undefined,
            })
          : await parseConsumptionBytesAsync(
              src.bytes,
              src.filename,
              priceArea,
              nextMpId ? { meteringPointId: nextMpId } : undefined,
            );
      if (parseSeqRef.current !== seq) return;
      if (result.ok) {
        setUploadedSource({
          ...src,
          selectedMeteringPointId: nextMpId,
        });
        onUploadedDataset(result.dataset);
      } else if (!result.needsMapping) {
        setUploadError(result.error);
      } else {
        setUploadError(result.reason);
      }
    } catch (err: unknown) {
      if (parseSeqRef.current !== seq) return;
      setUploadError(
        err instanceof Error
          ? `Kunne ikke skifte målepunkt: ${err.message}`
          : "Ukendt fejl ved skift af målepunkt.",
      );
    } finally {
      if (parseSeqRef.current === seq) {
        setParsing(false);
      }
    }
  };

  const handleEloverblikConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    setSyncSuccess(null);
    // Clear sensitive refresh-token from React state and DOM immediately before awaiting.
    const token = refreshTokenInput;
    setRefreshTokenInput("");
    await onConnectEloverblik(token);
  };

  const effectiveMpId =
    selectedMpId &&
    eloverblikMeteringPoints.some((mp) => mp.meteringPointId === selectedMpId)
      ? selectedMpId
      : (eloverblikMeteringPoints[0]?.meteringPointId ?? "");

  const handleSync = async () => {
    if (!effectiveMpId) return;
    invalidatePendingParse();
    setSyncSuccess(null);
    const ok = await onSyncMeteringPoint(effectiveMpId, syncYears);
    if (ok) {
      setSyncSuccess(
        `Forbrugsdata for ${syncYears}\u00a0år er hentet og indlæst i beregneren.`,
      );
      setCollapsed(true);
    }
  };

  const activeQuality = customDataset?.quality;
  const uploadMeteringPointIds =
    customDataset?.source === "upload" && uploadedSource
      ? (activeQuality?.meteringPointIds ?? [])
      : [];

  if (customDataset && collapsed) {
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
          <div className="flex min-w-0 items-center gap-2">
            <CheckCircle2
              className="h-4 w-4 shrink-0 text-emerald-700"
              aria-hidden="true"
            />
            <span className="truncate text-xs font-semibold text-emerald-950 sm:text-sm">
              {customDataset.label}
            </span>
            {activeQuality && (
              <span className="hidden shrink-0 items-center rounded-full border border-emerald-200 bg-white px-2.5 py-0.5 text-[11px] font-medium text-emerald-800 tabular-nums sm:inline-flex">
                {formatNumberDa(activeQuality.coveragePct, 0)}&nbsp;% ·{" "}
                {formatDateDa(customDataset.fromUtcMs)} –{" "}
                {formatDateDa(customDataset.toUtcMs)}
              </span>
            )}
          </div>
          <button
            type="button"
            aria-expanded={false}
            aria-controls="data-source-body"
            onClick={() => setCollapsed(false)}
            className="inline-flex min-h-11 sm:min-h-9 shrink-0 items-center gap-1 rounded-lg border border-emerald-300 bg-white px-3 py-1.5 text-xs font-semibold text-emerald-950 hover:bg-emerald-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-1 cursor-pointer whitespace-nowrap"
          >
            <span>Skift data</span>
            <ChevronDown className="h-4 w-4 shrink-0" aria-hidden="true" />
          </button>
        </div>
        {(customDataset.quality.warning ||
          (customDataset.quality.notices && customDataset.quality.notices.length > 0)) && (
          <div
            role="status"
            aria-live="polite"
            className="flex flex-col gap-1 border-t border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900 rounded-b-2xl sm:px-6"
          >
            {customDataset.quality.warning && (
              <div className="flex items-start gap-2">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700" aria-hidden="true" />
                <span>{customDataset.quality.warning}</span>
              </div>
            )}
            {customDataset.quality.notices?.map((notice, idx) => (
              <div key={idx} className="flex items-start gap-2">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700" aria-hidden="true" />
                <span>{notice}</span>
              </div>
            ))}
          </div>
        )}
      </section>
    );
  }

  return (
    <section
      id="data-source-body"
      aria-labelledby="data-source-heading"
      className="rounded-2xl border border-slate-200 bg-white shadow-xs scroll-mt-28"
    >
      {/* Top header & tabs */}
      <div className="flex flex-col gap-3 border-b border-slate-200 px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
        <div className="flex items-start justify-between gap-2 min-w-0">
          <div className="min-w-0">
            <h2
              id="data-source-heading"
              className="text-base font-semibold text-slate-900"
            >
              1. Vælg forbrugsdata
            </h2>
            <p className="mt-0.5 text-xs text-slate-600 sm:text-sm">
              Test hurtigt med en typisk dansk husstand – eller brug dit eget
              timeforbrug fra Eloverblik.
            </p>
          </div>
          {customDataset && (
            <button
              type="button"
              aria-expanded={true}
              aria-controls="data-source-body"
              onClick={() => setCollapsed(true)}
              className="inline-flex min-h-11 sm:min-h-9 shrink-0 items-center gap-1 rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-800 hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-1 cursor-pointer whitespace-nowrap"
            >
              <span>Minimer</span>
              <ChevronUp className="h-4 w-4 shrink-0" aria-hidden="true" />
            </button>
          )}
        </div>

        <div
          role="tablist"
          aria-label="Kilde til forbrugsdata"
          className="inline-flex w-full sm:w-auto rounded-xl border border-slate-200 bg-slate-100/80 p-1"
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
                className={`flex flex-auto min-h-11 sm:min-h-9 min-w-0 sm:flex-initial items-center justify-center gap-1 sm:gap-1.5 rounded-lg px-1.5 sm:px-3 py-1.5 text-[11px] sm:text-xs font-semibold transition-colors whitespace-nowrap focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-1 cursor-pointer ${
                  active
                    ? "bg-white text-slate-900 shadow-xs"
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

      {/* Active custom dataset banner */}
      {customDataset && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-emerald-200 bg-emerald-50/80 px-4 py-2.5 sm:px-6">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <CheckCircle2
              className="h-4 w-4 shrink-0 text-emerald-700"
              aria-hidden="true"
            />
            <span className="text-xs font-semibold text-emerald-950 truncate max-w-full">
              Aktivt datasæt: {customDataset.label}
            </span>
            {activeQuality && (
              <span className="inline-flex items-center rounded-xl sm:rounded-full bg-white px-2.5 py-0.5 text-[11px] font-medium text-emerald-800 border border-emerald-200 tabular-nums">
                {formatNumberDa(activeQuality.coveragePct, 0)}&nbsp;% dækning ·{" "}
                {formatNumberDa(activeQuality.coveredDays, 0)}&nbsp;dage ·{" "}
                {formatDateDa(customDataset.fromUtcMs)} –{" "}
                {formatDateDa(customDataset.toUtcMs)}
              </span>
            )}
            {activeQuality && activeQuality.productionKwhExcluded > 0 && (
              <span className="inline-flex items-center rounded-xl sm:rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-medium text-amber-900 border border-amber-200 tabular-nums">
                Ekskl. {formatKwh(activeQuality.productionKwhExcluded, 0)} produktion/eksport
              </span>
            )}
            {activeQuality?.resolution === "day" && (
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
                  onChange={(e) => void handleSwitchUploadMeteringPoint(e.target.value)}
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
            onClick={() => {
              invalidatePendingParse();
              setPendingMapping(null);
              setUploadError(null);
              setUploadedSource(null);
              onClearCustomDataset();
            }}
            className="inline-flex min-h-11 lg:min-h-9 items-center gap-1 text-xs font-medium text-emerald-900 underline hover:text-emerald-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-1 rounded cursor-pointer"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
            Brug demo-profil
          </button>
        </div>
      )}

      {(customDataset?.quality.warning ||
        (customDataset?.quality.notices && customDataset.quality.notices.length > 0)) && (
        <div
          role="status"
          aria-live="polite"
          className="flex flex-col gap-1 border-b border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900 sm:px-6"
        >
          {customDataset.quality.warning && (
            <div className="flex items-start gap-2">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
              <span>{customDataset.quality.warning}</span>
            </div>
          )}
          {customDataset.quality.notices?.map((notice, idx) => (
            <div key={idx} className="flex items-start gap-2">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
              <span>{notice}</span>
            </div>
          ))}
        </div>
      )}

      {/* Tab panels */}
      <div className="p-4 sm:p-6">
        {activeTab === "demo" && (
          <div
            role="tabpanel"
            id="source-panel-demo"
            aria-labelledby="source-tab-demo"
            className="space-y-3"
          >
            {customDataset && (
              <p className="rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-xs text-emerald-900">
                Dit eget datasæt er fortsat aktivt. Vælg en profil herunder for at skifte tilbage til demo-data.
              </p>
            )}
            <div className="relative">
              <div className="flex snap-x snap-mandatory gap-2 overflow-x-auto pb-1 pr-6 sm:grid sm:grid-cols-2 sm:gap-3 sm:overflow-visible sm:pb-0 sm:pr-0 lg:grid-cols-5">
                {DEMO_PROFILE_META.map((profile) => {
                  const selected = !customDataset && demoProfileId === profile.id;
                  return (
                    <button
                      key={profile.id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => {
                        invalidatePendingParse();
                        setPendingMapping(null);
                        setUploadError(null);
                        setUploadedSource(null);
                        onSelectDemoProfile(profile.id);
                      }}
                      className={`flex min-w-[152px] shrink-0 snap-start flex-col items-start justify-between rounded-xl border p-3 text-left transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-1 cursor-pointer min-h-11 sm:min-w-0 sm:shrink sm:p-3.5 ${
                        selected
                          ? "border-slate-900 bg-slate-900 text-white shadow-sm"
                          : "border-slate-200 bg-slate-50/70 text-slate-900 hover:border-slate-300 hover:bg-white"
                      }`}
                    >
                      <div className="w-full">
                        <div className="flex items-center justify-between gap-2 w-full">
                          <span className="text-sm font-semibold leading-snug">
                            {profile.name}
                          </span>
                        </div>
                        <p
                          className={`mt-1 text-xs font-medium tabular-nums ${
                            selected ? "text-emerald-300" : "text-emerald-700"
                          }`}
                        >
                          ca. {formatKwh(profile.annualKwh, 0)}/år
                        </p>
                        <p
                          className={`mt-1 sm:hidden text-[11px] leading-snug ${
                            selected ? "text-slate-200" : "text-slate-600"
                          }`}
                        >
                          {DEMO_MOBILE_HINTS[profile.id]}
                        </p>
                        <p
                          className={`mt-2 hidden sm:block text-xs leading-relaxed ${
                            selected ? "text-slate-300" : "text-slate-600"
                          }`}
                        >
                          {profile.description}
                        </p>
                      </div>
                      <span
                        className={`mt-3 hidden sm:inline-flex rounded-lg px-2 py-1 text-[11px] font-medium leading-snug ${
                          selected
                            ? "bg-white/15 text-white"
                            : "bg-white text-slate-700 border border-slate-200"
                        }`}
                      >
                        {profile.highlight}
                      </span>
                    </button>
                  );
                })}
              </div>
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-y-0 right-0 w-4 bg-gradient-to-l from-white/75 to-transparent sm:hidden"
              />
            </div>
          </div>
        )}

        {activeTab === "upload" && (
          <div
            role="tabpanel"
            id="source-panel-upload"
            aria-labelledby="source-tab-upload"
            className="space-y-4"
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-xl sm:rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1.5 sm:py-1 text-xs font-medium text-emerald-800">
                <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                100&nbsp;% privat – filen indlæses i din browser og forlader aldrig din enhed
              </span>
            </div>

            <div
              onDragOver={(e) => {
                e.preventDefault();
                if (!parsing) setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                if (parsing) return;
                const dropped = e.dataTransfer.files?.[0];
                if (dropped) void handleFile(dropped);
              }}
              className={`flex flex-col items-center justify-center rounded-xl border-2 border-dashed px-4 py-8 text-center transition-colors ${
                dragOver
                  ? "border-emerald-600 bg-emerald-50/70"
                  : "border-slate-400 bg-slate-50/70 hover:border-slate-500"
              }`}
            >
              <p role="status" aria-live="polite" className="sr-only">
                {parsing ? "Indlæser fil…" : ""}
              </p>
              {parsing ? (
                <Loader2
                  className="h-8 w-8 animate-spin text-slate-600"
                  aria-hidden="true"
                />
              ) : (
                <Upload className="h-8 w-8 text-slate-600" aria-hidden="true" />
              )}
              <p className="mt-3 text-sm font-semibold text-slate-900">
                Træk din forbrugsfil hertil – eller vælg fil
              </p>
              <p className="mt-1 text-xs text-slate-600 max-w-md">
                Understøtter CSV, TSV, TXT, Excel (.xlsx) og JSON fra Eloverblik,
                Norlys, Andel Energi, EWII, OK, Watts og Home Assistant.
              </p>
              <input
                ref={fileInputRef}
                id="consumption-file-input"
                name="consumption-file"
                type="file"
                tabIndex={-1}
                aria-hidden="true"
                accept=".csv,.tsv,.txt,.xlsx,.xls,.json"
                className="sr-only"
                onChange={(e) => {
                  const chosen = e.target.files?.[0];
                  if (chosen) void handleFile(chosen);
                  e.target.value = "";
                }}
              />
              <button
                type="button"
                disabled={parsing}
                onClick={() => fileInputRef.current?.click()}
                className="mt-4 min-h-11 sm:min-h-9 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-slate-800 disabled:opacity-60 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2 cursor-pointer"
              >
                {parsing ? "Læser fil…" : "Vælg fil fra enhed"}
              </button>
            </div>

            {uploadError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{uploadError}</span>
              </div>
            )}

            {/* Inline manual column mapper */}
            {pendingMapping && (
              <div
                className="rounded-xl border border-amber-300 bg-amber-50/60 p-4 space-y-4"
                role="region"
                aria-label="Manuel kolonne-kobling"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">
                      Hjælp os med kolonnerne i »{pendingMapping.filename}«
                    </h3>
                    <p className="mt-0.5 text-xs text-slate-700">
                      {pendingMapping.reason}
                    </p>
                  </div>
                  <button
                    type="button"
                    aria-label="Luk kolonne-kobling"
                    onClick={() => setPendingMapping(null)}
                    className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg text-slate-600 hover:bg-white hover:text-slate-900 cursor-pointer"
                  >
                    <X className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
                  <label htmlFor="map-date-col" className="block text-xs">
                    <span className="font-medium text-slate-700">Dato-kolonne</span>
                    <select
                      id="map-date-col"
                      name="map-date-col"
                      value={pendingMapping.mapping.dateCol}
                      onChange={(e) => {
                        const nextDateCol = Number(e.target.value);
                        setPendingMapping((prev) => {
                          if (!prev) return prev;
                          const header = prev.headers[nextDateCol] ?? "";
                          const looksEnd = END_INTERVAL_HEADER_RE.test(header);
                          return {
                            ...prev,
                            mapping: {
                              ...prev.mapping,
                              dateCol: nextDateCol,
                              isEndInterval: looksEnd ? prev.mapping.isEndInterval : false,
                            },
                          };
                        });
                      }}
                      className="mt-1 min-h-11 sm:min-h-9 w-full rounded-lg border border-slate-500 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900"
                    >
                      {pendingMapping.headers.map((h, i) => (
                        <option key={`${h}-${i}`} value={i}>
                          {i + 1}: {h || "(uden navn)"}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label htmlFor="map-time-col" className="block text-xs">
                    <span className="font-medium text-slate-700">
                      Tid-kolonne (valgfri)
                    </span>
                    <select
                      id="map-time-col"
                      name="map-time-col"
                      value={pendingMapping.mapping.timeCol ?? -1}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        setPendingMapping((prev) =>
                          prev
                            ? {
                                ...prev,
                                mapping: {
                                  ...prev.mapping,
                                  timeCol: v >= 0 ? v : undefined,
                                },
                              }
                            : prev,
                        );
                      }}
                      className="mt-1 min-h-11 sm:min-h-9 w-full rounded-lg border border-slate-500 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900"
                    >
                      <option value={-1}>Indeholdt i dato-kolonne</option>
                      {pendingMapping.headers.map((h, i) => (
                        <option key={`${h}-${i}`} value={i}>
                          {i + 1}: {h || "(uden navn)"}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label htmlFor="map-value-col" className="block text-xs">
                    <span className="font-medium text-slate-700">Forbrug-kolonne</span>
                    <select
                      id="map-value-col"
                      name="map-value-col"
                      value={pendingMapping.mapping.valueCol}
                      onChange={(e) =>
                        setPendingMapping((prev) =>
                          prev
                            ? {
                                ...prev,
                                mapping: {
                                  ...prev.mapping,
                                  valueCol: Number(e.target.value),
                                },
                              }
                            : prev,
                        )
                      }
                      className="mt-1 min-h-11 sm:min-h-9 w-full rounded-lg border border-slate-500 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900"
                    >
                      {pendingMapping.headers.map((h, i) => (
                        <option key={`${h}-${i}`} value={i}>
                          {i + 1}: {h || "(uden navn)"}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label htmlFor="map-unit" className="block text-xs">
                    <span className="font-medium text-slate-700">Enhed</span>
                    <select
                      id="map-unit"
                      name="map-unit"
                      value={pendingMapping.mapping.unit}
                      onChange={(e) =>
                        setPendingMapping((prev) =>
                          prev
                            ? {
                                ...prev,
                                mapping: {
                                  ...prev.mapping,
                                  unit: e.target.value as ColumnMapping["unit"],
                                },
                              }
                            : prev,
                        )
                      }
                      className="mt-1 min-h-11 sm:min-h-9 w-full rounded-lg border border-slate-500 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900"
                    >
                      <option value="kwh">kWh</option>
                      <option value="wh">Wh</option>
                      <option value="mwh">MWh</option>
                    </select>
                  </label>

                  <label htmlFor="map-timezone" className="block text-xs">
                    <span className="font-medium text-slate-700">Tidszone</span>
                    <select
                      id="map-timezone"
                      name="map-timezone"
                      value={pendingMapping.mapping.timezone}
                      onChange={(e) =>
                        setPendingMapping((prev) =>
                          prev
                            ? {
                                ...prev,
                                mapping: {
                                  ...prev.mapping,
                                  timezone: e.target.value as ColumnMapping["timezone"],
                                },
                              }
                            : prev,
                        )
                      }
                      className="mt-1 min-h-11 sm:min-h-9 w-full rounded-lg border border-slate-500 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900"
                    >
                      <option value="dk">Dansk tid (CET/CEST)</option>
                      <option value="utc">UTC</option>
                    </select>
                  </label>
                </div>

                <label
                  htmlFor="map-is-end-interval"
                  className="inline-flex min-h-11 items-center gap-2 text-xs text-slate-800 cursor-pointer"
                >
                  <input
                    id="map-is-end-interval"
                    name="map-is-end-interval"
                    type="checkbox"
                    checked={Boolean(pendingMapping.mapping.isEndInterval)}
                    onChange={(e) =>
                      setPendingMapping((prev) =>
                        prev
                          ? {
                              ...prev,
                              mapping: {
                                ...prev.mapping,
                                isEndInterval: e.target.checked,
                              },
                            }
                          : prev,
                      )
                    }
                    className="h-5 w-5 rounded border-slate-500 text-slate-900"
                  />
                  <span>Dato er intervallets sluttid (fx »Til dato«)</span>
                </label>

                {pendingMapping.previewRows.length > 0 && (
                  <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
                    <table className="min-w-full text-left text-xs tabular-nums">
                      <thead className="bg-slate-100 text-slate-700">
                        <tr>
                          {pendingMapping.headers.map((h, i) => {
                            const isDate = i === pendingMapping.mapping.dateCol;
                            const isTime = i === pendingMapping.mapping.timeCol;
                            const isValue = i === pendingMapping.mapping.valueCol;
                            return (
                              <th
                                key={`${h}-${i}`}
                                scope="col"
                                className={`px-2.5 py-1.5 font-semibold whitespace-nowrap ${
                                  isDate || isTime
                                    ? "bg-blue-100 text-blue-900"
                                    : isValue
                                      ? "bg-emerald-100 text-emerald-900"
                                      : ""
                                }`}
                              >
                                {h || `Kolonne ${i + 1}`}
                                {isDate && " [Dato]"}
                                {isTime && " [Tid]"}
                                {isValue && " [Forbrug]"}
                              </th>
                            );
                          })}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {pendingMapping.previewRows.slice(0, 5).map((row, rIdx) => (
                          <tr key={rIdx}>
                            {pendingMapping.headers.map((_, cIdx) => (
                              <td
                                key={cIdx}
                                className="px-2.5 py-1.5 text-slate-700 whitespace-nowrap"
                              >
                                {row[cIdx] ?? ""}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                <div className="flex flex-wrap justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setPendingMapping(null)}
                    className="min-h-11 sm:min-h-9 rounded-lg border border-slate-500 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 cursor-pointer"
                  >
                    Annullér
                  </button>
                  <button
                    type="button"
                    disabled={parsing}
                    onClick={() => void handleApplyMapping()}
                    className="min-h-11 sm:min-h-9 rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-60 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-1 cursor-pointer"
                  >
                    {parsing ? "Indlæser…" : "Indlæs med disse kolonner"}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {activeTab === "eloverblik" && (
          <div
            role="tabpanel"
            id="source-panel-eloverblik"
            aria-labelledby="source-tab-eloverblik"
            className="space-y-4"
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-start sm:items-center gap-1.5 rounded-xl sm:rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1.5 sm:py-1 text-xs font-medium text-emerald-800">
                <ShieldCheck className="mt-0.5 sm:mt-0 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>
                  Sendes via vores server til Eloverblik. Indhold og nøgler gemmes og
                  logges ikke – kun din kortvarige adgangstoken gemmes i browserfanens session
                </span>
              </span>
            </div>

            {!eloverblikSession ? (
              <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                <ol className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50/70 p-4 text-xs text-slate-700">
                  <li className="flex items-start gap-2.5">
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-slate-900 text-[11px] font-bold text-white">
                      1
                    </span>
                    <span>
                      Log ind med MitID på{" "}
                      <a
                        href="https://www.eloverblik.dk"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-semibold text-blue-700 underline hover:text-blue-900"
                      >
                        eloverblik.dk
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </a>
                      .
                    </span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-slate-900 text-[11px] font-bold text-white">
                      2
                    </span>
                    <span>
                      Åbn <strong>Dataadgang</strong> (øverst i menuen) og vælg{" "}
                      <strong>Opret token</strong> for at danne en personlig
                      fornyelsesnøgle (Refresh Token – kun læseadgang til dit forbrug).
                    </span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-slate-900 text-[11px] font-bold text-white">
                      3
                    </span>
                    <span>
                      Kopiér din refresh-token og indsæt den i feltet – vi henter
                      op til 3&nbsp;års timeforbrug via vores server uden at gemme
                      dine data. <strong>Tip:</strong> Slet gerne nøglen på
                      eloverblik.dk igen, når du er færdig.
                    </span>
                  </li>
                </ol>

                <form
                  onSubmit={handleEloverblikConnect}
                  className="flex flex-col justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4"
                >
                  <div>
                    <label
                      htmlFor="eloverblik-refresh-token"
                      className="block text-xs font-semibold text-slate-900"
                    >
                      Eloverblik refresh-token
                    </label>
                    <input
                      id="eloverblik-refresh-token"
                      name="eloverblik-refresh-token"
                      type="password"
                      autoComplete="off"
                      spellCheck={false}
                      aria-describedby="eloverblik-token-hint"
                      placeholder="eyJhbGciOiJSUzI1NiIs..."
                      value={refreshTokenInput}
                      onChange={(e) => setRefreshTokenInput(e.target.value)}
                      className="mt-1.5 min-h-11 sm:min-h-9 w-full rounded-lg border border-slate-500 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-500 focus:border-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900"
                    />
                    <p id="eloverblik-token-hint" className="mt-1.5 text-[11px] text-slate-600">
                      Din refresh-token sendes via vores server til Eloverblik for
                      at blive vekslet én gang til en kortvarig adgangstoken og
                      slettes straks fra feltet.
                    </p>
                  </div>

                  <button
                    type="submit"
                    disabled={eloverblikLoading || !refreshTokenInput.trim()}
                    className="inline-flex min-h-11 sm:min-h-9 items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-slate-800 disabled:opacity-60 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-1 cursor-pointer"
                  >
                    {eloverblikLoading ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                        Forbinder til Eloverblik…
                      </>
                    ) : (
                      <>
                        <KeyRound className="h-4 w-4" aria-hidden="true" />
                        Forbind til Eloverblik
                      </>
                    )}
                  </button>
                </form>
              </div>
            ) : (
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div
                    role="status"
                    aria-live="polite"
                    className="flex items-center gap-2 text-xs font-semibold text-emerald-800"
                  >
                    <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                    <span>Aktiv Eloverblik-session i denne browserfane</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={eloverblikLoading}
                      onClick={() => void onRefreshMeteringPoints()}
                      className="inline-flex min-h-11 sm:min-h-9 items-center gap-1 rounded-lg border border-slate-500 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${eloverblikLoading ? "animate-spin" : ""}`}
                        aria-hidden="true"
                      />
                      Opdatér målepunkter
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onClearEloverblikSession();
                        setSyncSuccess(null);
                      }}
                      className="inline-flex min-h-11 sm:min-h-9 items-center gap-1 rounded-lg border border-red-300 bg-white px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      Ryd session
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <label htmlFor="eloverblik-metering-point" className="block text-xs sm:col-span-2">
                    <span className="font-medium text-slate-700">Målepunkt</span>
                    <select
                      id="eloverblik-metering-point"
                      name="eloverblik-metering-point"
                      value={effectiveMpId}
                      onChange={(e) => setSelectedMpId(e.target.value)}
                      disabled={eloverblikMeteringPoints.length === 0}
                      className="mt-1 min-h-11 sm:min-h-9 w-full rounded-lg border border-slate-500 bg-white px-3 py-2 text-xs font-medium text-slate-900 focus:border-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900"
                    >
                      {eloverblikMeteringPoints.length === 0 ? (
                        <option value="">Ingen målepunkter fundet</option>
                      ) : (
                        eloverblikMeteringPoints.map((mp) => (
                          <option
                            key={mp.meteringPointId}
                            value={mp.meteringPointId}
                          >
                            {mp.streetName
                              ? `${mp.streetName}, ${mp.postcode ?? ""} ${mp.cityName ?? ""}`.trim()
                              : `Målepunkt ${mp.meteringPointId}`}{" "}
                            ({mp.priceArea}
                            {mp.gridOperatorName ? ` · ${mp.gridOperatorName}` : ""})
                          </option>
                        ))
                      )}
                    </select>
                  </label>

                  <label htmlFor="eloverblik-sync-years" className="block text-xs">
                    <span className="font-medium text-slate-700">Periode</span>
                    <select
                      id="eloverblik-sync-years"
                      name="eloverblik-sync-years"
                      value={syncYears}
                      onChange={(e) =>
                        setSyncYears(Number(e.target.value) as WindowYears)
                      }
                      className="mt-1 min-h-11 sm:min-h-9 w-full rounded-lg border border-slate-500 bg-white px-3 py-2 text-xs font-medium text-slate-900 focus:border-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900"
                    >
                      <option value={1}>Seneste 1&nbsp;år</option>
                      <option value={2}>Seneste 2&nbsp;år</option>
                      <option value={3}>Seneste 3&nbsp;år</option>
                    </select>
                  </label>
                </div>

                {eloverblikSyncing && (
                  <div role="status" aria-live="polite" className="space-y-1.5">
                    <div className="flex items-center gap-2 text-xs text-slate-700">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      <span>
                        Henter timedata fra Eloverblik (opdeler automatisk i sikre
                        intervaller)…
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
                      <div className="h-full w-2/3 animate-pulse rounded-full bg-emerald-700" />
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    disabled={eloverblikSyncing || !effectiveMpId}
                    onClick={() => void handleSync()}
                    className="inline-flex min-h-11 sm:min-h-9 items-center gap-2 rounded-lg bg-emerald-700 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-60 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-1 cursor-pointer"
                  >
                    {eloverblikSyncing
                      ? "Synkroniserer…"
                      : `Hent ${syncYears}\u00a0års forbrug`}
                  </button>
                  {visibleSyncSuccess && (
                    <span role="status" aria-live="polite" className="text-xs font-medium text-emerald-800">
                      {visibleSyncSuccess}
                    </span>
                  )}
                </div>
              </div>
            )}

            {eloverblikError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{eloverblikError}</span>
              </div>
            )}
          </div>
        )}

        {/* Active dataset summary footer */}
        {activeDataset && !customDataset && (
          <p className="mt-3 text-[11px] text-slate-600 tabular-nums">
            Aktiv demo: <strong className="text-slate-700">{activeDataset.label}</strong>{" "}
            · {formatDateDa(activeDataset.fromUtcMs)} –{" "}
            {formatDateDa(activeDataset.toUtcMs)} ·{" "}
            {formatNumberDa(activeDataset.points.length, 0)} timedatapunkter
          </p>
        )}
      </div>
    </section>
  );
}
