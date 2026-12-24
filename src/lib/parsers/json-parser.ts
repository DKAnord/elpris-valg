/**
 * JSON consumption parser (generic arrays, `[ts, kWh]` tuples, Home Assistant state records).
 */

import type { ParseResult, PriceArea } from "../../types/domain";
import {
  detectEnergyUnit,
  dkLocalToUtcMs,
  excelSerialToLocalParts,
  parseDanishNumber,
  parseFlexibleTimestamp,
  resolveRowTimestamp,
} from "./numbers-dates";
import {
  HA_IGNORED_STATES,
  buildDatasetFromExtracted,
  formatCountDa,
  isProductionMarker,
  unitToFactor,
  type EnergyUnit,
} from "./parse-shared";
import { processStreams, type RawRowPoint } from "./row-postprocess";

const MAX_JSON_SEARCH_DEPTH = 20;
const MAX_JSON_VISITED_NODES = 2_000;

const PREFERRED_ARRAY_KEYS = [
  "measurements",
  "points",
  "data",
  "values",
  "series",
  "rows",
  "items",
  "readings",
  "records",
] as const;

const TS_KEY_CANDIDATES = [
  "utcMs",
  "timestamp",
  "time",
  "start",
  "last_changed",
  "last_updated",
  "date",
  "from",
  "Fra_dato",
  "fra_dato",
] as const;

const END_TS_KEY_CANDIDATES = ["Til_dato", "til_dato", "end", "to"] as const;

const VAL_KEY_CANDIDATES = [
  "kwh",
  "kWh",
  "value",
  "state",
  "quantity",
  "amount",
  "forbrug",
  "sum",
  "mean",
] as const;

function lookupField(
  rec: Record<string, unknown>,
  lowerKeys: Map<string, string> | null,
  candidates: readonly string[],
): { key: string; value: unknown } | null {
  for (const k of candidates) {
    const v = rec[k];
    if (v !== undefined && v !== null && v !== "") return { key: k, value: v };
  }
  if (!lowerKeys) return null;
  for (const k of candidates) {
    const actualKey = lowerKeys.get(k.toLowerCase());
    if (!actualKey) continue;
    const v = rec[actualKey];
    if (v !== undefined && v !== null && v !== "") return { key: k, value: v };
  }
  return null;
}

function buildLowerKeyMap(rec: Record<string, unknown>): Map<string, string> {
  const map = new Map<string, string>();
  for (const key of Object.keys(rec)) {
    const lower = key.toLowerCase();
    if (!map.has(lower)) map.set(lower, key);
  }
  return map;
}

function looksLikeDataArray(arr: unknown[]): boolean {
  if (arr.length === 0) return false;
  const first = arr[0];
  if (Array.isArray(first)) return first.length >= 2;
  if (first && typeof first === "object") {
    const rec = first as Record<string, unknown>;
    const lower = buildLowerKeyMap(rec);
    const hasTs =
      lookupField(rec, lower, TS_KEY_CANDIDATES) !== null ||
      lookupField(rec, lower, END_TS_KEY_CANDIDATES) !== null;
    const hasVal = lookupField(rec, lower, VAL_KEY_CANDIDATES) !== null;
    return hasTs || hasVal;
  }
  return false;
}

/**
 * Iterative BFS search for the primary consumption array with depth & node caps
 * (prevents stack overflow on deeply nested JSON and avoids picking metadata arrays like `tags`).
 */
function extractJsonArray(payload: unknown): unknown[] | null {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== "object") return null;

  const queue: Array<{ node: unknown; depth: number }> = [{ node: payload, depth: 0 }];
  let cursor = 0;
  let visited = 0;
  let fallbackArray: unknown[] | null = null;

  while (cursor < queue.length && visited < MAX_JSON_VISITED_NODES) {
    const { node, depth } = queue[cursor++];
    visited += 1;
    if (!node || typeof node !== "object" || Array.isArray(node)) continue;

    const obj = node as Record<string, unknown>;
    for (const key of PREFERRED_ARRAY_KEYS) {
      const candidate = obj[key];
      if (Array.isArray(candidate) && looksLikeDataArray(candidate)) {
        return candidate;
      }
    }

    // Secondary check: any property holding a plausible consumption array (skips e.g. `tags: ["a","b"]`).
    for (const value of Object.values(obj)) {
      if (Array.isArray(value)) {
        if (looksLikeDataArray(value)) return value;
        if (!fallbackArray && value.length > 0 && typeof value[0] === "object" && value[0] !== null) {
          fallbackArray = value;
        }
      } else if (value && typeof value === "object" && depth < MAX_JSON_SEARCH_DEPTH) {
        queue.push({ node: value, depth: depth + 1 });
      }
    }
  }

  return fallbackArray;
}

/** Numeric JSON timestamp: epoch ms, epoch seconds, or Excel serial (Danish wall-clock). */
function numericTimestampToUtc(ts: number): number | null {
  if (ts > 1e11) return ts;
  if (ts > 1e9) return ts * 1000;
  const parts = excelSerialToLocalParts(ts);
  if (!parts) return null;
  return dkLocalToUtcMs(parts.year, parts.month, parts.day, parts.hour, parts.minute) + parts.second * 1000;
}

function resolveJsonTimestamp(
  tsValue: unknown,
  lastUtc: number | undefined,
  descending: boolean,
): { utcMs: number | null; nonexistent: boolean } {
  if (typeof tsValue === "number" && Number.isFinite(tsValue)) {
    return { utcMs: numericTimestampToUtc(tsValue), nonexistent: false };
  }
  if (typeof tsValue === "string") {
    return resolveRowTimestamp(tsValue, undefined, "dk", 0, lastUtc, descending);
  }
  return { utcMs: null, nonexistent: false };
}

function extractEntryFields(item: unknown): {
  streamKey: string;
  tsValue: unknown;
  isEndOnly: boolean;
  valKey?: string;
  valValue: unknown;
  typeRaw: string;
  unitRaw: string;
} | null {
  if (Array.isArray(item) && item.length >= 2) {
    return {
      streamKey: "",
      tsValue: item[0],
      isEndOnly: false,
      valKey: undefined,
      valValue: item[1],
      typeRaw: "",
      unitRaw: "",
    };
  }
  if (!item || typeof item !== "object") return null;
  const rec = item as Record<string, unknown>;

  let tsMatch = lookupField(rec, null, TS_KEY_CANDIDATES);
  let isEndOnly = false;
  if (!tsMatch) {
    tsMatch = lookupField(rec, null, END_TS_KEY_CANDIDATES);
    if (tsMatch) isEndOnly = true;
  }
  let valMatch = lookupField(rec, null, VAL_KEY_CANDIDATES);

  if (!tsMatch || !valMatch) {
    const lower = buildLowerKeyMap(rec);
    if (!tsMatch) {
      tsMatch = lookupField(rec, lower, TS_KEY_CANDIDATES);
      if (!tsMatch) {
        tsMatch = lookupField(rec, lower, END_TS_KEY_CANDIDATES);
        if (tsMatch) isEndOnly = true;
      }
    }
    if (!valMatch) {
      valMatch = lookupField(rec, lower, VAL_KEY_CANDIDATES);
    }
  }

  if (!tsMatch || !valMatch) return null;

  const attrs =
    rec.attributes && typeof rec.attributes === "object"
      ? (rec.attributes as Record<string, unknown>)
      : undefined;
  const unitRaw = String(rec.unit ?? rec.unit_of_measurement ?? attrs?.unit_of_measurement ?? "");
  const streamKey = String(rec.entity_id ?? rec.statistic_id ?? rec.meteringPointId ?? "");
  const typeRaw = String(rec.type ?? rec.Type ?? "");

  return {
    streamKey,
    tsValue: tsMatch.value,
    isEndOnly,
    valKey: valMatch.key.toLowerCase(),
    valValue: valMatch.value,
    typeRaw,
    unitRaw,
  };
}

/** Per-stream adjacent-pair order probe so fall-back DST repeated `02:00` disambiguates accurately. */
function detectJsonDescendingByStream(
  entries: Array<ReturnType<typeof extractEntryFields>>,
): Map<string, boolean> {
  const stats = new Map<string, { prev: number | null; asc: number; desc: number }>();
  for (const entry of entries) {
    if (!entry) continue;
    let s = stats.get(entry.streamKey);
    if (!s) {
      s = { prev: null, asc: 0, desc: 0 };
      stats.set(entry.streamKey, s);
    }
    if (s.asc + s.desc >= 50) continue;

    let utc: number | null = null;
    if (typeof entry.tsValue === "number" && Number.isFinite(entry.tsValue)) {
      utc = numericTimestampToUtc(entry.tsValue);
    } else if (typeof entry.tsValue === "string") {
      utc = parseFlexibleTimestamp(entry.tsValue);
    }
    if (utc === null) continue;
    if (s.prev !== null && utc !== s.prev) {
      if (utc > s.prev) s.asc += 1;
      else s.desc += 1;
    }
    s.prev = utc;
  }

  const result = new Map<string, boolean>();
  for (const [k, s] of stats) {
    result.set(k, s.desc > s.asc);
  }
  return result;
}

export function parseJsonConsumption(
  text: string,
  filename: string,
  priceArea: PriceArea,
  selectedStream?: string,
): ParseResult {
  let payload: unknown;
  try {
    payload = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    return {
      ok: false,
      needsMapping: false,
      error: "JSON-filen kunne ikke læses (ugyldig syntaks).",
    };
  }

  const arr = extractJsonArray(payload);
  if (!arr || arr.length === 0) {
    return {
      ok: false,
      needsMapping: false,
      error: "JSON-filen indeholder ingen liste med forbrugsdata.",
    };
  }

  const parsedEntries = arr.map(extractEntryFields);
  const descendingByStream = detectJsonDescendingByStream(parsedEntries);
  const lastUtcByStream = new Map<string, number>();

  const rows: RawRowPoint[] = [];
  let productionKwhExcluded = 0;
  let nonexistentDropped = 0;
  let nonexistentKwh = 0;
  let cumulativeHint = false;
  let usesStatisticsStart = false;
  let hasStartTs = false;
  let hasEndTsOnly = false;

  for (const entry of parsedEntries) {
    if (!entry) continue;
    if (typeof entry.valValue === "string" && HA_IGNORED_STATES.has(entry.valValue.toLowerCase())) {
      continue;
    }

    const rawNum =
      typeof entry.valValue === "number" ? entry.valValue : parseDanishNumber(String(entry.valValue));
    if (!Number.isFinite(rawNum)) continue;

    const unit: EnergyUnit =
      detectEnergyUnit(entry.unitRaw) ?? detectEnergyUnit(String(entry.valValue)) ?? "kwh";
    const kwh = rawNum * unitToFactor(unit);

    const descending = descendingByStream.get(entry.streamKey) ?? false;
    const ts = resolveJsonTimestamp(entry.tsValue, lastUtcByStream.get(entry.streamKey), descending);
    if (ts.utcMs === null) {
      if (ts.nonexistent) {
        nonexistentDropped += 1;
        nonexistentKwh += Math.abs(kwh);
      }
      continue;
    }

    lastUtcByStream.set(entry.streamKey, ts.utcMs);

    if (entry.isEndOnly) hasEndTsOnly = true;
    else hasStartTs = true;

    const isCumulativeKey = entry.valKey === "state" || entry.valKey === "sum";
    if (isCumulativeKey) cumulativeHint = true;
    if (entry.valKey === "sum" && !entry.isEndOnly) usesStatisticsStart = true;

    if (
      (entry.typeRaw && isProductionMarker(entry.typeRaw)) ||
      (entry.streamKey && isProductionMarker(entry.streamKey))
    ) {
      // Cumulative production totals are not interval kWh – do not count them.
      if (!isCumulativeKey) productionKwhExcluded += Math.abs(kwh);
      continue;
    }
    if (kwh < 0) {
      productionKwhExcluded += Math.abs(kwh);
      continue;
    }

    rows.push({ streamKey: entry.streamKey, utcMs: ts.utcMs, kwh });
  }

  const isEndInterval = hasEndTsOnly && !hasStartTs;
  const processed = processStreams(rows, {
    cumulative: cumulativeHint ? "auto-hint" : "auto",
    cumulativeBookAt: usesStatisticsStart ? "current" : "span",
    isEndInterval,
    selectedStream,
  });

  if (processed.points.length === 0) {
    return {
      ok: false,
      needsMapping: false,
      error: "JSON-filen indeholdt ingen genkendelige tidsstempler og kWh-værdier.",
    };
  }

  const notices = [...processed.notices];
  if (nonexistentDropped > 0) {
    const kwhLabel = `${nonexistentKwh.toLocaleString("da-DK", { maximumFractionDigits: 2 })}\u00a0kWh`;
    notices.push(
      `${formatCountDa(nonexistentDropped, "række", "rækker")} med et klokkeslæt, der ikke findes ved overgang til sommertid (02:00–02:59), er sprunget over (${kwhLabel}).`,
    );
  }
  if (isEndInterval) {
    notices.push("Tidsstemplerne er intervallets sluttidspunkt og er flyttet til intervallets start.");
  }

  const singleStream = processed.streamKeys.length === 1 ? processed.streamKeys[0] : undefined;
  const meteringPointId =
    (selectedStream && processed.streamKeys.includes(selectedStream) ? selectedStream : undefined) ??
    singleStream;

  return {
    ok: true,
    dataset: buildDatasetFromExtracted({
      points: processed.points,
      filename,
      priceArea,
      meteringPointId,
      productionKwhExcluded,
      notices,
      meteringPointIds: processed.streamKeys,
    }),
  };
}
