import { useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  Info,
  KeyRound,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import type { EloverblikChargesSyncStatus } from "../hooks/eloverblikSyncFlow.ts";
import type { EloverblikMeteringPoint, WindowYears } from "../types/domain.ts";

interface EloverblikSourceTabProps {
  eloverblikSession: { accessToken: string; expiresAtIso: string } | null;
  eloverblikMeteringPoints: EloverblikMeteringPoint[];
  eloverblikLoading: boolean;
  eloverblikSyncing: boolean;
  eloverblikError: string | null;
  eloverblikChargesStatus: EloverblikChargesSyncStatus | null;
  eloverblikChargesNoticeDa: string | null;
  visibleSyncSuccess: string | null;
  onConnectEloverblik: (refreshToken: string) => Promise<void>;
  onRefreshMeteringPoints: () => Promise<void>;
  onSyncRequest: (mpId: string, years: WindowYears) => Promise<void>;
  onClearSession: () => void;
}

export function EloverblikSourceTab({
  eloverblikSession,
  eloverblikMeteringPoints,
  eloverblikLoading,
  eloverblikSyncing,
  eloverblikError,
  eloverblikChargesStatus,
  eloverblikChargesNoticeDa,
  visibleSyncSuccess,
  onConnectEloverblik,
  onRefreshMeteringPoints,
  onSyncRequest,
  onClearSession,
}: EloverblikSourceTabProps) {
  const [refreshTokenInput, setRefreshTokenInput] = useState("");
  const [selectedMpId, setSelectedMpId] = useState<string>("");
  const [syncYears, setSyncYears] = useState<WindowYears>(3);

  const effectiveMpId =
    selectedMpId && eloverblikMeteringPoints.some((mp) => mp.meteringPointId === selectedMpId)
      ? selectedMpId
      : (eloverblikMeteringPoints[0]?.meteringPointId ?? "");

  const handleEloverblikConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    const token = refreshTokenInput;
    setRefreshTokenInput("");
    await onConnectEloverblik(token);
  };

  return (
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
            Sendes via sidens proxy til Eloverblik. Indhold og nøgler gemmes og logges ikke – kun
            din kortvarige adgangstoken gemmes i browserfanens session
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
                <strong>Opret token</strong> for at danne en personlig fornyelsesnøgle (Refresh
                Token – kun læseadgang til dit forbrug og dine tariffer).
              </span>
            </li>
            <li className="flex items-start gap-2.5">
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-slate-900 text-[11px] font-bold text-white">
                3
              </span>
              <span>
                Kopiér din refresh-token og indsæt den i feltet – vi henter op til 3&nbsp;års
                timeforbrug samt dit målepunkts nettarif og netabonnement via sidens proxy uden at
                gemme dine data. <strong>Tip:</strong> Slet gerne nøglen på eloverblik.dk igen, når
                du er færdig.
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
                Din refresh-token sendes via sidens proxy til Eloverblik for at blive vekslet én
                gang til en kortvarig adgangstoken og slettes straks fra feltet.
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
                onClick={onClearSession}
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
                    <option key={mp.meteringPointId} value={mp.meteringPointId}>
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
                onChange={(e) => setSyncYears(Number(e.target.value) as WindowYears)}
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
                  Henter timedata og målepunktets nettariffer fra Eloverblik…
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
              onClick={() => void onSyncRequest(effectiveMpId, syncYears)}
              className="inline-flex min-h-11 sm:min-h-9 items-center gap-2 rounded-lg bg-emerald-700 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-60 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-1 cursor-pointer"
            >
              {eloverblikSyncing ? "Synkroniserer…" : `Hent ${syncYears}\u00a0års forbrug og tariffer`}
            </button>
            {visibleSyncSuccess && (
              <span role="status" aria-live="polite" className="text-xs font-medium text-emerald-800">
                {visibleSyncSuccess}
              </span>
            )}
          </div>

          {eloverblikChargesNoticeDa && (
            <div
              role="status"
              aria-live="polite"
              className={`flex items-start gap-2 rounded-xl border px-3 py-2 text-xs ${
                eloverblikChargesStatus === "ok"
                  ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                  : "border-slate-200 bg-white text-slate-700"
              }`}
            >
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{eloverblikChargesNoticeDa}</span>
            </div>
          )}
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
  );
}
