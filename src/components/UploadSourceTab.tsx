import type { RefObject } from "react";
import { AlertCircle, Loader2, ShieldCheck, Upload, X } from "lucide-react";
import type { ColumnMapping } from "../types/domain.ts";

const END_INTERVAL_HEADER_RE = /til\s*dato|end\s*date|to\s*date|slut/i;

export interface PendingMappingState {
  filename: string;
  delimiter: string;
  headers: string[];
  previewRows: string[][];
  reason: string;
  bytes: Uint8Array;
  mapping: ColumnMapping;
}

interface UploadSourceTabProps {
  parsing: boolean;
  dragOver: boolean;
  setDragOver: (val: boolean) => void;
  uploadError: string | null;
  pendingMapping: PendingMappingState | null;
  setPendingMapping: React.Dispatch<React.SetStateAction<PendingMappingState | null>>;
  fileInputRef: RefObject<HTMLInputElement | null>;
  onFileSelected: (file: File) => void;
  onApplyMapping: () => void;
}

export function UploadSourceTab({
  parsing,
  dragOver,
  setDragOver,
  uploadError,
  pendingMapping,
  setPendingMapping,
  fileInputRef,
  onFileSelected,
  onApplyMapping,
}: UploadSourceTabProps) {
  return (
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
          if (dropped) onFileSelected(dropped);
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
          <Loader2 className="h-8 w-8 animate-spin text-slate-600" aria-hidden="true" />
        ) : (
          <Upload className="h-8 w-8 text-slate-600" aria-hidden="true" />
        )}
        <p className="mt-3 text-sm font-semibold text-slate-900">
          Træk din forbrugsfil hertil – eller vælg fil
        </p>
        <p className="mt-1 text-xs text-slate-600 max-w-md">
          Understøtter CSV, TSV, TXT, Excel (.xlsx) og JSON fra Eloverblik, Norlys, Andel Energi,
          EWII, OK, Watts og Home Assistant (op til 4&nbsp;års historik tilbage til 2020).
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
            if (chosen) onFileSelected(chosen);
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
              <p className="mt-0.5 text-xs text-slate-700">{pendingMapping.reason}</p>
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
              <span className="font-medium text-slate-700">Tid-kolonne (valgfri)</span>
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
                          mapping: { ...prev.mapping, timeCol: v >= 0 ? v : undefined },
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
                          mapping: { ...prev.mapping, valueCol: Number(e.target.value) },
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
                        mapping: { ...prev.mapping, isEndInterval: e.target.checked },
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
                        <td key={cIdx} className="px-2.5 py-1.5 text-slate-700 whitespace-nowrap">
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
              onClick={onApplyMapping}
              className="min-h-11 sm:min-h-9 rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-60 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-1 cursor-pointer"
            >
              {parsing ? "Indlæser…" : "Indlæs med disse kolonner"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
