/**
 * Header-row detection, delimiter sniffing and column classification for consumption files.
 */

import type { ColumnMapping } from "../../types/domain";
import {
  EXCEL_SERIAL_RE,
  detectEnergyUnit,
  excelSerialToUtcMs,
  parseDanishNumber,
  parseFlexibleTimestamp,
} from "./numbers-dates";
import { isProductionMarker, type EnergyUnit } from "./parse-shared";
import { parseDelimitedText } from "./text-decode";

type Delimiter = ";" | "\t" | ",";

export interface HeaderMatch {
  headerRowIndex: number;
  headers: string[];
  dataRows: string[][];
  meteringPointId?: string;
  gridOperatorName?: string;
  dateCol?: number;
  timeCol?: number;
  endDateCol?: number;
  valueCol?: number;
  productionCol?: number;
  productionDefaultUnit?: EnergyUnit;
  unitCol?: number;
  typeCol?: number;
  meteringPointCol?: number;
  defaultUnit: EnergyUnit;
  isHomeAssistant: boolean;
  /** Date column is an interval END column ("Til dato") promoted because no start column exists. */
  dateIsEnd: boolean;
  /** Value column is a cumulative reading (HA `state`/`sum`, "Målerstand"). */
  cumulativeHint: boolean;
  /** HA long-term statistics (`start` + `sum`) book differences on the current row. */
  cumulativeBookAt: "current" | "span";
  confidence: "high" | "low";
  reason?: string;
}


const GSRN_RE = /\b(5713\d{14})\b/;

const DATE_HEADER_EXACT = new Set([
  "fra dato",
  "fra",
  "startdato",
  "starttidspunkt",
  "start",
  "from date",
  "from",
  "intervalstart",
  "interval start",
  "dato",
  "date",
  "timestamp",
  "datetime",
  "tidspunkt",
  "last changed",
  "last updated",
  "periode start",
  "måledato",
  "maaledato",
  "period start",
  "date time",
]);

export const END_DATE_HEADER_EXACT = new Set([
  "til dato",
  "til",
  "slutdato",
  "sluttidspunkt",
  "slut",
  "to date",
  "to",
  "end date",
  "end",
  "intervalend",
  "interval end",
  "periode slut",
  "period end",
]);

const TIME_HEADER_EXACT = new Set([
  "time",
  "tid",
  "klokkeslæt",
  "klokkeslaet",
  "kl",
  "hour",
  "tidsinterval",
  "time interval",
  "interval",
  "periode",
  "period",
  "klokke",
]);

const VALUE_HEADER_PRIORITY: Array<{ match: (norm: string) => boolean; score: number }> = [
  { match: (n) => n === "mængde" || n === "maengde" || n === "quantity", score: 100 },
  { match: (n) => n === "forbrug" || n === "nettoforbrug" || n === "elforbrug" || n === "consumption", score: 100 },
  { match: (n) => n.startsWith("forbrug ") || n.startsWith("nettoforbrug ") || n.startsWith("elforbrug "), score: 95 },
  { match: (n) => n.startsWith("mængde ") || n.startsWith("maengde ") || n.startsWith("quantity "), score: 95 },
  { match: (n) => n.includes("consumption"), score: 90 },
  { match: (n) => n === "change", score: 92 },
  { match: (n) => n === "state", score: 90 },
  { match: (n) => n === "sum", score: 88 },
  { match: (n) => n === "value" || n === "værdi" || n === "vaerdi" || n === "amount", score: 80 },
  { match: (n) => n === "mean", score: 78 },
  { match: (n) => n === "kwh" || n === "mwh" || n === "wh" || n === "energi" || n === "energy", score: 75 },
  { match: (n) => METER_READING_HEADERS.has(n), score: 70 },
  { match: (n) => n === "antal", score: 50 },
];

/** Headers that denote cumulative meter readings rather than interval consumption. */
const METER_READING_HEADERS = new Set([
  "målerstand",
  "maalerstand",
  "tællerstand",
  "taellerstand",
  "aflæsning",
  "aflaesning",
  "meter reading",
  "reading",
  "total increasing",
]);

const UNIT_HEADER_EXACT = new Set(["måleenhed", "maaleenhed", "enhed", "unit", "measurement unit", "unit of measurement"]);

const TYPE_HEADER_EXACT = new Set([
  "type",
  "målepunktstype",
  "maalepunktstype",
  "retning",
  "direction",
  "produkt",
  "kategori",
  "energitype",
  "flow",
]);

const METERING_ID_HEADER_EXACT = new Set([
  "målepunktsid",
  "maalepunktsid",
  "målepunkts id",
  "maalepunkts id",
  "målepunkt",
  "maalepunkt",
  "meteringpointid",
  "metering point id",
  "meteringpoint",
  "metering point",
  "mpid",
  "aftagenummer",
]);

const QUALITY_HEADER_EXACT = new Set(["kvalitet", "quality", "status"]);

export function normalizeHeader(raw: string): string {
  return raw
    .replace(/\uFEFF/g, "")
    .replace(/[\u00A0\u202F]/g, " ")
    .replace(/^["']+|["']+$/g, "")
    .toLowerCase()
    .replace(/[_\-./()[\]{}:]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function stripHeaderUnit(norm: string): string {
  return norm.replace(/\b(?:kwh|mwh|wh)\b/g, "").replace(/\s+/g, " ").trim();
}

export function detectDelimiter(text: string): Delimiter {
  const candidates: Delimiter[] = [";", "\t", ","];
  const sampleLines = text
    .replace(/^\uFEFF/, "")
    .split(/\r\n|\n|\r/)
    .filter((line) => line.trim() !== "")
    .slice(0, 30);

  if (sampleLines.length === 0) return ";";
  const sampleText = sampleLines.join("\n");

  let bestDelim: Delimiter = ";";
  let bestScore = -1;

  for (const delim of candidates) {
    const parsed = parseDelimitedText(sampleText, delim);
    if (parsed.length === 0) continue;

    const counts = new Map<number, number>();
    for (const row of parsed) {
      counts.set(row.length, (counts.get(row.length) ?? 0) + 1);
    }

    let modalCount = 1;
    let modalFreq = 0;
    for (const [colCount, freq] of counts.entries()) {
      if (colCount >= 2 && (freq > modalFreq || (freq === modalFreq && colCount > modalCount))) {
        modalCount = colCount;
        modalFreq = freq;
      }
    }

    if (modalCount < 2) continue;

    let keywordBonus = 0;
    for (const row of parsed.slice(0, 12)) {
      if (row.length !== modalCount) continue;
      const hits = countHeaderKeywordHits(row);
      if (hits > keywordBonus) keywordBonus = hits;
    }

    // Slight preference for semicolon in Danish exports when counts tie because `,` is decimal separator.
    const tieBonus = delim === ";" ? 0.5 : delim === "\t" ? 0.25 : 0;
    const score = modalFreq * Math.min(modalCount, 12) + keywordBonus * 8 + tieBonus;
    if (score > bestScore) {
      bestScore = score;
      bestDelim = delim;
    }
  }

  return bestDelim;
}

function isHeaderKeyword(normRaw: string): boolean {
  const norm = stripHeaderUnit(normRaw);
  if (
    DATE_HEADER_EXACT.has(normRaw) ||
    DATE_HEADER_EXACT.has(norm) ||
    END_DATE_HEADER_EXACT.has(normRaw) ||
    END_DATE_HEADER_EXACT.has(norm) ||
    TIME_HEADER_EXACT.has(normRaw) ||
    UNIT_HEADER_EXACT.has(normRaw) ||
    TYPE_HEADER_EXACT.has(normRaw) ||
    METERING_ID_HEADER_EXACT.has(normRaw) ||
    QUALITY_HEADER_EXACT.has(normRaw) ||
    normRaw === "entity id" ||
    normRaw === "statistic id" ||
    normRaw === "last changed" ||
    normRaw === "last updated"
  ) {
    return true;
  }
  return VALUE_HEADER_PRIORITY.some((rule) => rule.match(normRaw) || rule.match(norm));
}

function countHeaderKeywordHits(row: string[]): number {
  let hits = 0;
  for (const cell of row) {
    const norm = normalizeHeader(cell);
    if (norm && isHeaderKeyword(norm)) hits += 1;
  }
  return hits;
}

function isMostlyTextRow(row: string[]): boolean {
  const nonEmpty = row.filter((c) => c.trim() !== "");
  if (nonEmpty.length === 0) return false;
  let numericOrDateCount = 0;
  for (const cell of nonEmpty) {
    const trimmed = cell.trim();
    if (
      parseFlexibleTimestamp(trimmed) !== null ||
      Number.isFinite(parseDanishNumber(trimmed))
    ) {
      numericOrDateCount += 1;
    }
  }
  return numericOrDateCount / nonEmpty.length <= 0.4;
}

function extractPreambleMetadata(preambleRows: string[][]): {
  meteringPointId?: string;
  gridOperatorName?: string;
} {
  let meteringPointId: string | undefined;
  let gridOperatorName: string | undefined;

  for (const row of preambleRows) {
    const joined = row.join(" ");
    if (!meteringPointId) {
      const gsrnMatch = joined.match(GSRN_RE);
      if (gsrnMatch) {
        meteringPointId = gsrnMatch[1];
      }
    }
    if (row.length >= 2) {
      const key = normalizeHeader(row[0]);
      const val = row[1].trim();
      if (!val) continue;
      if (!meteringPointId && (key.includes("målepunkt") || key.includes("maalepunkt") || key.includes("metering"))) {
        meteringPointId = val;
      }
      if (!gridOperatorName && (key.includes("netselskab") || key.includes("netvirksomhed") || key.includes("grid operator"))) {
        gridOperatorName = val;
      }
    }
  }

  return { meteringPointId, gridOperatorName };
}

function detectHeaderRowIndex(rows: string[][]): number {
  const scanLimit = Math.min(rows.length, 100);
  const colCounts = new Map<number, number>();
  for (const row of rows.slice(0, Math.min(rows.length, 120))) {
    if (row.length >= 2) {
      colCounts.set(row.length, (colCounts.get(row.length) ?? 0) + 1);
    }
  }

  let dominantCols = 2;
  let dominantFreq = 0;
  for (const [cols, freq] of colCounts.entries()) {
    if (freq > dominantFreq || (freq === dominantFreq && cols > dominantCols)) {
      dominantCols = cols;
      dominantFreq = freq;
    }
  }

  let bestIndex = 0;
  let bestScore = -1;

  for (let i = 0; i < scanLimit; i++) {
    const row = rows[i];
    if (row.length < 2) continue;
    const hits = countHeaderKeywordHits(row);
    const textBonus = isMostlyTextRow(row) ? 10 : -15;
    const colBonus = row.length === dominantCols ? 15 : row.length >= 2 ? 2 : -10;
    let nextRowBonus = 0;
    if (rows[i + 1]) {
      const next = rows[i + 1];
      const hasDate = next.some((c) => parseFlexibleTimestamp(c) !== null);
      const hasNum = next.some((c) => Number.isFinite(parseDanishNumber(c)));
      if (hasDate) nextRowBonus += 8;
      if (hasNum) nextRowBonus += 5;
    }
    const score = hits * 18 + textBonus + colBonus + nextRowBonus;
    if (score > bestScore) {
      bestScore = score;
      bestIndex = i;
    }
  }

  return bestIndex;
}

export function suggestColumnsFromSamples(dataRows: string[][], headers: string[]): Partial<ColumnMapping> {
  const sample = dataRows.slice(0, 15);
  if (sample.length === 0) return {};

  let bestDateCol: number | undefined;
  let bestDateHits = 0;
  let bestValueCol: number | undefined;
  let bestValueScore = 0;

  for (let col = 0; col < headers.length; col++) {
    let dateHits = 0;
    let numHits = 0;
    let serialHits = 0;
    let idLikeHits = 0;

    for (const row of sample) {
      const cell = (row[col] ?? "").trim();
      if (!cell) continue;
      if (/^\d{10,}$/.test(cell)) {
        idLikeHits += 1;
        continue;
      }
      if (EXCEL_SERIAL_RE.test(cell) && excelSerialToUtcMs(Number(cell.replace(",", "."))) !== null) {
        serialHits += 1;
        dateHits += 1;
        continue;
      }
      if (parseFlexibleTimestamp(cell) !== null) {
        dateHits += 1;
        continue;
      }
      const num = parseDanishNumber(cell);
      if (Number.isFinite(num)) {
        numHits += 1;
      }
    }

    if (dateHits > bestDateHits && dateHits >= Math.ceil(sample.length * 0.4)) {
      bestDateHits = dateHits;
      bestDateCol = col;
    }

    const norm = normalizeHeader(headers[col]);
    const isExcluded =
      idLikeHits > 0 ||
      METERING_ID_HEADER_EXACT.has(norm) ||
      UNIT_HEADER_EXACT.has(norm) ||
      TYPE_HEADER_EXACT.has(norm) ||
      QUALITY_HEADER_EXACT.has(norm);
    const valScore = numHits - serialHits * 2;
    if (!isExcluded && valScore > bestValueScore && valScore >= Math.ceil(sample.length * 0.4)) {
      bestValueScore = valScore;
      bestValueCol = col;
    }
  }

  return {
    ...(bestDateCol !== undefined ? { dateCol: bestDateCol } : {}),
    ...(bestValueCol !== undefined && bestValueCol !== bestDateCol ? { valueCol: bestValueCol } : {}),
    unit: "kwh",
    timezone: "dk",
  };
}

export function isCumulativeValueHeader(norm: string, isHomeAssistant: boolean): boolean {
  const stripped = stripHeaderUnit(norm);
  if (METER_READING_HEADERS.has(norm) || METER_READING_HEADERS.has(stripped)) return true;
  return isHomeAssistant && (stripped === "state" || stripped === "sum");
}

export function analyzeHeader(rows: string[][]): HeaderMatch {
  const headerRowIndex = detectHeaderRowIndex(rows);
  const preambleRows = rows.slice(0, headerRowIndex);
  const headers = rows[headerRowIndex] ?? [];
  const dataRows = rows.slice(headerRowIndex + 1).filter((row) => row.some((c) => c.trim() !== ""));
  const meta = extractPreambleMetadata(preambleRows);

  const normHeaders = headers.map((h) => normalizeHeader(h));
  const isHomeAssistant =
    (normHeaders.includes("entity id") || normHeaders.includes("statistic id")) &&
    (normHeaders.includes("state") || normHeaders.includes("sum") || normHeaders.includes("mean")) &&
    (normHeaders.includes("last changed") || normHeaders.includes("last updated") || normHeaders.includes("start"));

  let dateCol: number | undefined;
  let endDateCol: number | undefined;
  let timeCol: number | undefined;
  let valueCol: number | undefined;
  let bestValueScore = -1;
  let productionCol: number | undefined;
  let productionDefaultUnit: EnergyUnit | undefined;
  let unitCol: number | undefined;
  let typeCol: number | undefined;
  let meteringPointCol: number | undefined;
  let defaultUnit: EnergyUnit = "kwh";
  let dateIsEnd = false;

  for (let i = 0; i < headers.length; i++) {
    const raw = headers[i];
    const norm = normHeaders[i];
    const stripped = stripHeaderUnit(norm);
    if (!norm) continue;

    if (METERING_ID_HEADER_EXACT.has(norm)) {
      meteringPointCol ??= i;
      continue;
    }
    if (norm === "entity id" || norm === "statistic id") {
      // Home Assistant: one stream per entity (treated like a metering point).
      meteringPointCol ??= i;
      continue;
    }
    if (UNIT_HEADER_EXACT.has(norm)) {
      unitCol ??= i;
      continue;
    }
    if (TYPE_HEADER_EXACT.has(norm)) {
      typeCol ??= i;
      continue;
    }
    if (QUALITY_HEADER_EXACT.has(norm)) {
      continue;
    }

    if (END_DATE_HEADER_EXACT.has(norm) || END_DATE_HEADER_EXACT.has(stripped)) {
      endDateCol ??= i;
      continue;
    }
    if (DATE_HEADER_EXACT.has(norm) || DATE_HEADER_EXACT.has(stripped)) {
      // Prefer explicit "fra dato"/"from date"/"last changed" over generic "dato".
      if (dateCol === undefined || norm.includes("fra") || norm.includes("from") || norm.includes("start")) {
        dateCol = i;
      }
      continue;
    }
    if (TIME_HEADER_EXACT.has(norm)) {
      timeCol ??= i;
      continue;
    }

    // Separate production/export column (do not confuse with consumption value column).
    if (isProductionMarker(norm) && !norm.includes("forbrug") && !norm.includes("consumption")) {
      if (productionCol === undefined) {
        productionCol = i;
        productionDefaultUnit = detectEnergyUnit(raw) ?? undefined;
      }
      continue;
    }

    for (const rule of VALUE_HEADER_PRIORITY) {
      if (rule.match(norm) || rule.match(stripped)) {
        if (rule.score > bestValueScore) {
          bestValueScore = rule.score;
          valueCol = i;
          const unitFromHeader = detectEnergyUnit(raw);
          if (unitFromHeader) defaultUnit = unitFromHeader;
        }
        break;
      }
    }
  }

  // If no explicit start date column exists, prefer END date ("Til dato") before promoting a
  // time/range column ("Tidsinterval") so "Til dato;Tidsinterval;Forbrug" stays paired cleanly.
  if (dateCol === undefined && endDateCol !== undefined) {
    // Only an END column ("Til dato") exists: book each value one interval earlier.
    dateCol = endDateCol;
    dateIsEnd = true;
  } else if (dateCol === undefined && timeCol !== undefined) {
    dateCol = timeCol;
    timeCol = undefined;
  }

  // If a candidate timeCol actually holds full dates, ignore it as separate time column.
  // Excel time cells arrive as day fractions ("0.041666…") and are kept.
  if (timeCol !== undefined && dataRows.length > 0) {
    const sampleVal = (dataRows[0][timeCol] ?? "").trim();
    if (
      sampleVal &&
      !/\d{1,2}[:.]\d{2}|^\d{1,2}$/.test(sampleVal) &&
      !/^(?:0|\d{5})?[.,]\d+$/.test(sampleVal)
    ) {
      timeCol = undefined;
    }
  }

  // Detect default unit across headers when value column header itself lacked a unit.
  if (defaultUnit === "kwh" && valueCol !== undefined) {
    const valueUnit = detectEnergyUnit(headers[valueCol]);
    if (valueUnit) defaultUnit = valueUnit;
  }

  const cumulativeHint =
    valueCol !== undefined && isCumulativeValueHeader(normHeaders[valueCol], isHomeAssistant);
  const cumulativeBookAt: "current" | "span" =
    isHomeAssistant && dateCol !== undefined && normHeaders[dateCol] === "start" ? "current" : "span";

  const confident = dateCol !== undefined && valueCol !== undefined && dateCol !== valueCol;
  const reason = !confident
    ? dateCol === undefined && valueCol === undefined
      ? "Kunne ikke genkende dato- og forbrugskolonner automatisk. Vælg kolonnerne manuelt herunder."
      : dateCol === undefined
        ? "Kunne ikke finde en tydelig datokolonne. Vælg datokolonnen manuelt."
        : "Kunne ikke finde en tydelig forbrugskolonne (kWh/Mængde). Vælg forbrugskolonnen manuelt."
    : undefined;

  return {
    headerRowIndex,
    headers,
    dataRows,
    meteringPointId: meta.meteringPointId,
    gridOperatorName: meta.gridOperatorName,
    dateCol,
    timeCol,
    endDateCol,
    valueCol,
    productionCol,
    productionDefaultUnit,
    unitCol,
    typeCol,
    meteringPointCol,
    defaultUnit,
    isHomeAssistant,
    dateIsEnd,
    cumulativeHint,
    cumulativeBookAt,
    confidence: confident ? "high" : "low",
    reason,
  };
}
