/**
 * Shared helpers for the consumption file parsers (CSV/XLSX/JSON).
 */

import type { ConsumptionDataset, ConsumptionPoint, PriceArea } from "../../types/domain";
import { normalizeConsumptionPoints } from "./normalize";

export type EnergyUnit = "kwh" | "wh" | "mwh";

/** Hard upload limit. A 3-year quarter-hour Eloverblik CSV is ~5–8 MB, so 30 MB is generous. */
export const MAX_UPLOAD_BYTES = 30 * 1024 * 1024;

export function fileTooLargeMessage(sizeBytes: number): string {
  const mb = (sizeBytes / (1024 * 1024)).toFixed(1).replace(".", ",");
  return `Filen er for stor (${mb}\u00a0MB). Maksimum er 30\u00a0MB – eksportér en kortere periode (3 års timedata fylder typisk under 8\u00a0MB).`;
}

const PRODUCTION_KEYWORDS = [
  "produktion",
  "production",
  "overskud",
  "surplus",
  "eksport",
  "export",
  "feed-in",
  "feedin",
  "tilbagelevering",
  "indfødning",
  "indfodning",
];

const E18_TOKEN_RE = /(?:^|[^a-z0-9])e18(?:[^a-z0-9]|$)/i;
const SOLAR_TOKEN_RE = /(?:^|[^a-z0-9])(?:solar|solcelle\w*)(?:[^a-z0-9]|$)/i;
const CONSUMPTION_CONTEXT_RE =
  /(?:^|[^a-z0-9])(?:import|indkøb|indkob|forbrug|consumption|grid|net|efter|after|load)(?:[^a-z0-9]|$)/i;

export function isProductionMarker(raw: string): boolean {
  const lower = raw.toLowerCase();
  if (PRODUCTION_KEYWORDS.some((kw) => lower.includes(kw))) return true;
  if (E18_TOKEN_RE.test(lower)) return true;
  if (SOLAR_TOKEN_RE.test(lower) && !CONSUMPTION_CONTEXT_RE.test(lower)) return true;
  return false;
}

export function formatCountDa(count: number, singular: string, plural: string): string {
  const label = count === 1 ? singular : plural;
  return `${count.toLocaleString("da-DK")}\u00a0${label}`;
}

export const HA_IGNORED_STATES = new Set(["unavailable", "unknown", "none", "null", "nan", ""]);

export function unitToFactor(unit: EnergyUnit): number {
  if (unit === "mwh") return 1000;
  if (unit === "wh") return 0.001;
  return 1;
}

export function makeDatasetId(filename: string): string {
  const slug = filename
    .toLowerCase()
    .replace(/\.[a-z0-9]+$/i, "")
    .replace(/[^a-z0-9æøå]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  let hash = 2166136261;
  for (let i = 0; i < filename.length; i++) {
    hash ^= filename.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `upload-${slug || "fil"}-${(hash >>> 0).toString(36)}`;
}

export function cleanLabel(filename: string): string {
  const base = filename.split(/[\\/]/).pop() ?? filename;
  return base.trim() || "Uploadet fil";
}

export function buildDatasetFromExtracted(params: {
  points: ConsumptionPoint[];
  filename: string;
  priceArea: PriceArea;
  meteringPointId?: string;
  gridOperatorName?: string;
  productionKwhExcluded: number;
  notices?: string[];
  meteringPointIds?: string[];
}): ConsumptionDataset {
  const dataset = normalizeConsumptionPoints(params.points, {
    id: makeDatasetId(params.filename),
    label: cleanLabel(params.filename),
    source: "upload",
    priceArea: params.priceArea,
    meteringPointId: params.meteringPointId,
    gridOperatorName: params.gridOperatorName,
    productionKwhExcluded: params.productionKwhExcluded,
    maxYears: 4,
  });
  const notices = (params.notices ?? []).filter(Boolean);
  const ids = params.meteringPointIds ?? [];
  if (notices.length === 0 && ids.length <= 1) return dataset;
  return {
    ...dataset,
    quality: {
      ...dataset.quality,
      ...(notices.length > 0 ? { notices } : {}),
      ...(ids.length > 1 ? { meteringPointIds: ids } : {}),
    },
  };
}
