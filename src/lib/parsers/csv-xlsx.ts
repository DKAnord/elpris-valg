/**
 * Robust client-side parsers for Danish electricity consumption files
 * (Eloverblik, Norlys, Andel, EWII, OK, Watts, Home Assistant) in CSV/TSV/XLSX/JSON formats.
 *
 * Pipeline: decode -> rows -> header analysis -> per-row timestamp/value extraction
 * (DST aware, Excel serials as Danish wall-clock) -> per-stream post-processing
 * (cumulative readings, end-interval shift, multiple metering points) -> normalize.
 */

import type { ColumnMapping, ParseResult, PriceArea } from "../../types/domain";
import { parseJsonConsumption } from "./json-parser";
import {
  detectEnergyUnit,
  parseDanishNumber,
  parseFlexibleTimestamp,
  resolveRowTimestamp,
} from "./numbers-dates";
import {
  HA_IGNORED_STATES,
  MAX_UPLOAD_BYTES,
  buildDatasetFromExtracted,
  fileTooLargeMessage,
  formatCountDa,
  isProductionMarker,
  unitToFactor,
  type EnergyUnit,
} from "./parse-shared";
import {
  END_DATE_HEADER_EXACT,
  analyzeHeader,
  detectDelimiter,
  isCumulativeValueHeader,
  normalizeHeader,
  stripHeaderUnit,
  suggestColumnsFromSamples,
} from "./header-detect";
import { createDotThousandsByUnit, processStreams, type RawRowPoint } from "./row-postprocess";
import {
  decodeTextBytes,
  looksLikeBinaryBytes,
  looksLikeBinaryText,
  parseDelimitedText,
} from "./text-decode";
import {
  NonXlsxZipError,
  XlsxLimitError,
  extractXlsxWorkbook,
  isOle2Header,
  isZipHeader,
  type XlsxWorkbook,
} from "./xlsx-reader";

export { MAX_UPLOAD_BYTES } from "./parse-shared";

interface ParsedRowsOptions {
  filename: string;
  delimiter: string;
  priceArea: PriceArea;
  date1904OffsetDays?: number;
  explicitMapping?: ColumnMapping;
  /** XLSX numeric cells are canonical (`"1.234"` is always a decimal). */
  canonicalNumbers?: boolean;
  /** Keep only this metering point / entity. */
  meteringPointId?: string;
}

/* -------------------------------------------------------------------------- */
/* Row extraction                                                             */
/* -------------------------------------------------------------------------- */

interface RowMeta {
  meteringPointId?: string;
  gridOperatorName?: string;
  productionCol?: number;
  productionDefaultUnit?: EnergyUnit;
  unitCol?: number;
  typeCol?: number;
  meteringPointCol?: number;
  isHomeAssistant?: boolean;
  isEndInterval?: boolean;
  cumulativeHint?: boolean;
  cumulativeBookAt?: "current" | "span";
}

interface ExtractedRows {
  rows: RawRowPoint[];
  productionKwhExcluded: number;
  nonexistentDropped: number;
  nonexistentKwh: number;
  dotThousands: boolean;
}

const DK_DATE_RE = /^\d{1,2}[./-]\d{1,2}[./-]\d{4}/;
const COMMA_DECIMAL_RE = /^[+-]?\d+,\d+$/;

/** Danish locale evidence: `;` delimiter, DD-MM-YYYY dates or comma decimals in the sample. */
function detectDanishLocale(dataRows: string[][], delimiter: string): boolean {
  if (delimiter === ";") return true;
  for (const row of dataRows.slice(0, 50)) {
    for (const cell of row) {
      const c = (cell ?? "").trim();
      if (DK_DATE_RE.test(c) || COMMA_DECIMAL_RE.test(c)) return true;
    }
  }
  return false;
}

function resolveUnit(
  rowUnitRaw: string | undefined,
  cellValueRaw: string | undefined,
  defaultUnit: EnergyUnit,
): EnergyUnit {
  return detectEnergyUnit(rowUnitRaw) ?? detectEnergyUnit(cellValueRaw) ?? defaultUnit;
}

/**
 * Detects ascending vs. descending timestamp order per stream using adjacent valid pairs
 * so mixed ascending multi-metering-point files or footer rows never invert DST fall-back `02:00`.
 */
function detectDescendingByStream(
  dataRows: string[][],
  mapping: ColumnMapping,
  meta: RowMeta,
  date1904OffsetDays: number,
): Map<string, boolean> {
  const stats = new Map<string, { prev: number | null; asc: number; desc: number }>();
  const singleStream = meta.meteringPointCol === undefined;

  for (const row of dataRows) {
    if (!row || row.length === 0) continue;
    const dateRaw = (row[mapping.dateCol] ?? "").trim();
    if (!dateRaw) continue;
    const streamKey =
      meta.meteringPointCol !== undefined ? (row[meta.meteringPointCol] ?? "").trim() : "";

    let s = stats.get(streamKey);
    if (!s) {
      s = { prev: null, asc: 0, desc: 0 };
      stats.set(streamKey, s);
    }
    if (s.asc + s.desc >= 50) {
      if (singleStream) break;
      continue;
    }

    const timeRaw = mapping.timeCol !== undefined ? row[mapping.timeCol] : undefined;
    const utc = parseFlexibleTimestamp(dateRaw, {
      timeRaw,
      timezone: mapping.timezone,
      date1904OffsetDays,
    });
    if (utc === null) continue;
    if (s.prev !== null && utc !== s.prev) {
      if (utc > s.prev) s.asc += 1;
      else s.desc += 1;
    }
    s.prev = utc;
  }

  const result = new Map<string, boolean>();
  for (const [key, s] of stats) {
    result.set(key, s.desc > s.asc);
  }
  return result;
}

function extractRows(
  rows: string[][],
  mapping: ColumnMapping,
  options: ParsedRowsOptions,
  headerRowIndex: number,
  meta: RowMeta,
): ExtractedRows {
  const dataRows = rows.slice(headerRowIndex + 1);
  const out: RawRowPoint[] = [];
  let productionKwhExcluded = 0;
  let nonexistentDropped = 0;
  let nonexistentKwh = 0;
  const date1904OffsetDays = options.date1904OffsetDays ?? 0;
  const lastUtcByStream = new Map<string, number>();
  const descendingByStream = detectDescendingByStream(dataRows, mapping, meta, date1904OffsetDays);

  const danishLocale = detectDanishLocale(dataRows, options.delimiter);
  const prodDefaultUnit = meta.productionDefaultUnit ?? mapping.unit;

  const valueDotByUnit: Record<EnergyUnit, boolean> = { kwh: false, wh: false, mwh: false };
  const prodDotByUnit: Record<EnergyUnit, boolean> = { kwh: false, wh: false, mwh: false };

  // Scan the entire dataset per effective row unit (bounded memory) so mixed Wh/kWh/MWh columns
  // and late-appearing units after row 3,000 never corrupt values by 1,000×.
  if (!options.canonicalNumbers) {
    const valueTracker = createDotThousandsByUnit();
    const prodTracker = meta.productionCol !== undefined ? createDotThousandsByUnit() : null;
    for (const row of dataRows) {
      if (!row || row.length === 0) continue;
      const valRaw = (row[mapping.valueCol] ?? "").trim();
      const rowUnitRaw = meta.unitCol !== undefined ? row[meta.unitCol] : undefined;
      if (valRaw && !(meta.isHomeAssistant && HA_IGNORED_STATES.has(valRaw.toLowerCase()))) {
        valueTracker.push(resolveUnit(rowUnitRaw, valRaw, mapping.unit), valRaw);
      }
      if (prodTracker && meta.productionCol !== undefined) {
        const prodRaw = (row[meta.productionCol] ?? "").trim();
        if (prodRaw) {
          const prodUnit =
            detectEnergyUnit(prodRaw) ??
            meta.productionDefaultUnit ??
            resolveUnit(rowUnitRaw, undefined, mapping.unit);
          prodTracker.push(prodUnit, prodRaw);
        }
      }
    }
    Object.assign(valueDotByUnit, valueTracker.decideAll(danishLocale, unitToFactor));
    if (prodTracker) {
      Object.assign(prodDotByUnit, prodTracker.decideAll(danishLocale, unitToFactor));
    }
  }

  let usedValueDotThousands = false;

  for (const row of dataRows) {
    if (!row || row.length === 0) continue;
    const dateRaw = (row[mapping.dateCol] ?? "").trim();
    const valRaw = (row[mapping.valueCol] ?? "").trim();
    if (!dateRaw && !valRaw) continue;

    const streamKey =
      meta.meteringPointCol !== undefined ? (row[meta.meteringPointCol] ?? "").trim() : "";

    if (meta.isHomeAssistant && HA_IGNORED_STATES.has(valRaw.toLowerCase())) continue;

    const rowUnitRaw = meta.unitCol !== undefined ? row[meta.unitCol] : undefined;
    const valUnit = resolveUnit(rowUnitRaw, valRaw, mapping.unit);
    const numVal = parseDanishNumber(valRaw, { dotIsThousands: valueDotByUnit[valUnit] });
    const kwhCandidate = Number.isFinite(numVal) ? numVal * unitToFactor(valUnit) : Number.NaN;

    // Timestamp first: rows without a valid time never count towards any total.
    const timeRaw = mapping.timeCol !== undefined ? row[mapping.timeCol] : undefined;
    const descending = descendingByStream.get(streamKey) ?? false;
    const ts = resolveRowTimestamp(
      dateRaw,
      timeRaw,
      mapping.timezone,
      date1904OffsetDays,
      lastUtcByStream.get(streamKey),
      descending,
    );
    if (ts.utcMs === null) {
      if (ts.nonexistent) {
        nonexistentDropped += 1;
        if (Number.isFinite(kwhCandidate)) nonexistentKwh += Math.abs(kwhCandidate);
      }
      continue;
    }

    if (meta.productionCol !== undefined) {
      const prodRaw = row[meta.productionCol];
      const prodUnit =
        detectEnergyUnit(prodRaw) ??
        meta.productionDefaultUnit ??
        resolveUnit(rowUnitRaw, undefined, prodDefaultUnit);
      const prodNum = parseDanishNumber(prodRaw, { dotIsThousands: prodDotByUnit[prodUnit] });
      if (Number.isFinite(prodNum) && prodNum !== 0) {
        productionKwhExcluded += Math.abs(prodNum * unitToFactor(prodUnit));
      }
    }

    if (!Number.isFinite(kwhCandidate)) continue;
    const kwh = kwhCandidate;

    // Advance stream clock before skipping production/negative rows so DST fall-back `02:00` stays accurate.
    lastUtcByStream.set(streamKey, ts.utcMs);

    const typeRaw = meta.typeCol !== undefined ? (row[meta.typeCol] ?? "") : "";
    const productionStream = meta.isHomeAssistant && streamKey !== "" && isProductionMarker(streamKey);
    if ((typeRaw && isProductionMarker(typeRaw)) || productionStream) {
      // Cumulative production totals are not interval kWh – do not add them to the total.
      if (!meta.cumulativeHint) productionKwhExcluded += Math.abs(kwh);
      continue;
    }
    if (kwh < 0) {
      productionKwhExcluded += Math.abs(kwh);
      continue;
    }

    if (valueDotByUnit[valUnit]) usedValueDotThousands = true;
    out.push({ streamKey, utcMs: ts.utcMs, kwh });
  }

  return {
    rows: out,
    productionKwhExcluded,
    nonexistentDropped,
    nonexistentKwh,
    dotThousands: usedValueDotThousands,
  };
}

function formatKwhDa(kwh: number): string {
  return `${kwh.toLocaleString("da-DK", { maximumFractionDigits: 2 })}\u00a0kWh`;
}

/** Extracts rows, post-processes streams and builds the dataset (or a parse error). */
function buildFromRows(
  rows: string[][],
  mapping: ColumnMapping,
  options: ParsedRowsOptions,
  headerRowIndex: number,
  meta: RowMeta,
): ParseResult | null {
  const extracted = extractRows(rows, mapping, options, headerRowIndex, meta);
  const processed = processStreams(extracted.rows, {
    cumulative: meta.cumulativeHint ? "auto-hint" : "auto",
    cumulativeBookAt: meta.cumulativeBookAt ?? "span",
    isEndInterval: meta.isEndInterval ?? false,
    selectedStream: options.meteringPointId ?? mapping.meteringPointId,
  });
  if (processed.points.length === 0) return null;

  const notices = [...processed.notices];
  if (extracted.nonexistentDropped > 0) {
    notices.push(
      `${formatCountDa(extracted.nonexistentDropped, "række", "rækker")} med et klokkeslæt, der ikke findes ved overgang til sommertid (02:00–02:59), er sprunget over (${formatKwhDa(extracted.nonexistentKwh)}).`,
    );
  }
  if (extracted.dotThousands) {
    notices.push("Punktum i forbrugskolonnen er tolket som tusindtalsseparator (fx »1.234« = 1.234).");
  }
  if (meta.isEndInterval) {
    notices.push("Tidsstemplerne er intervallets sluttidspunkt og er flyttet til intervallets start.");
  }

  const singleStream = processed.streamKeys.length === 1 ? processed.streamKeys[0] : undefined;
  const selected = options.meteringPointId ?? mapping.meteringPointId;
  const meteringPointId =
    (selected && processed.streamKeys.includes(selected) ? selected : undefined) ??
    (meta.isHomeAssistant ? undefined : singleStream) ??
    (processed.streamKeys.length > 1 ? undefined : meta.meteringPointId);

  return {
    ok: true,
    dataset: buildDatasetFromExtracted({
      points: processed.points,
      filename: options.filename,
      priceArea: options.priceArea,
      meteringPointId,
      gridOperatorName: meta.gridOperatorName,
      productionKwhExcluded: extracted.productionKwhExcluded,
      notices,
      meteringPointIds: processed.streamKeys,
    }),
  };
}

function parseRows(rows: string[][], options: ParsedRowsOptions): ParseResult {
  if (rows.length === 0) {
    return {
      ok: false,
      needsMapping: false,
      error: "Filen er tom eller indeholder ingen læsbare rækker.",
    };
  }

  const match = analyzeHeader(rows);

  if (options.explicitMapping) {
    const m = options.explicitMapping;
    const used = new Set<number>([m.dateCol, m.valueCol, ...(m.timeCol !== undefined ? [m.timeCol] : [])]);
    // Explicit value wins (negative = "none"); otherwise keep the auto-detected auxiliary column.
    const pick = (explicit: number | undefined, auto: number | undefined): number | undefined => {
      if (explicit !== undefined) return explicit >= 0 && !used.has(explicit) ? explicit : undefined;
      return auto !== undefined && !used.has(auto) ? auto : undefined;
    };
    const valueNorm = normalizeHeader(match.headers[m.valueCol] ?? "");
    const dateNorm = normalizeHeader(match.headers[m.dateCol] ?? "");
    const isEndInterval =
      m.isEndInterval ??
      (END_DATE_HEADER_EXACT.has(dateNorm) || END_DATE_HEADER_EXACT.has(stripHeaderUnit(dateNorm)));
    const result = buildFromRows(rows, m, options, match.headerRowIndex, {
      meteringPointId: match.meteringPointId,
      gridOperatorName: match.gridOperatorName,
      productionCol: pick(m.productionCol, match.productionCol),
      productionDefaultUnit: match.productionDefaultUnit,
      unitCol: pick(m.unitCol, match.unitCol),
      typeCol: pick(m.typeCol, match.typeCol),
      meteringPointCol: pick(m.meteringPointCol, match.meteringPointCol),
      isHomeAssistant: match.isHomeAssistant,
      isEndInterval,
      cumulativeHint: isCumulativeValueHeader(valueNorm, match.isHomeAssistant),
      cumulativeBookAt: match.isHomeAssistant && dateNorm === "start" ? "current" : "span",
    });
    if (!result) {
      return {
        ok: false,
        needsMapping: false,
        error: "Ingen gyldige forbrugspunkter kunne læses med de valgte kolonner. Kontrollér datoformat, tidszone og forbrugskolonne.",
      };
    }
    return result;
  }

  if (match.dataRows.length === 0) {
    return {
      ok: false,
      needsMapping: false,
      error: "Filen indeholder ingen datarækker under overskriften.",
    };
  }

  const auxiliary: Partial<ColumnMapping> = {
    ...(match.productionCol !== undefined ? { productionCol: match.productionCol } : {}),
    ...(match.typeCol !== undefined ? { typeCol: match.typeCol } : {}),
    ...(match.unitCol !== undefined ? { unitCol: match.unitCol } : {}),
    ...(match.meteringPointCol !== undefined ? { meteringPointCol: match.meteringPointCol } : {}),
    ...(match.dateIsEnd ? { isEndInterval: true } : {}),
  };

  const previewRows = match.dataRows.slice(0, 5);
  if (match.confidence === "low" || match.dateCol === undefined || match.valueCol === undefined) {
    const suggested = suggestColumnsFromSamples(match.dataRows, match.headers);
    return {
      ok: false,
      needsMapping: true,
      filename: options.filename,
      delimiter: options.delimiter,
      headers: match.headers,
      previewRows,
      suggestedMapping: {
        ...suggested,
        ...auxiliary,
        ...(match.dateCol !== undefined ? { dateCol: match.dateCol } : {}),
        ...(match.timeCol !== undefined ? { timeCol: match.timeCol } : {}),
        ...(match.endDateCol !== undefined ? { endDateCol: match.endDateCol } : {}),
        ...(match.valueCol !== undefined ? { valueCol: match.valueCol } : {}),
        unit: match.defaultUnit,
        timezone: "dk",
      },
      reason:
        match.reason ??
        "Kolonnerne kunne ikke matches automatisk. Vælg venligst dato- og forbrugskolonne.",
    };
  }

  const mapping: ColumnMapping = {
    dateCol: match.dateCol,
    timeCol: match.timeCol,
    valueCol: match.valueCol,
    endDateCol: match.endDateCol,
    unit: match.defaultUnit,
    timezone: "dk",
    ...auxiliary,
  };

  const result = buildFromRows(rows, mapping, options, match.headerRowIndex, {
    meteringPointId: match.meteringPointId,
    gridOperatorName: match.gridOperatorName,
    productionCol: match.productionCol,
    productionDefaultUnit: match.productionDefaultUnit,
    unitCol: match.unitCol,
    typeCol: match.typeCol,
    meteringPointCol: match.meteringPointCol,
    isHomeAssistant: match.isHomeAssistant,
    isEndInterval: match.dateIsEnd,
    cumulativeHint: match.cumulativeHint,
    cumulativeBookAt: match.cumulativeBookAt,
  });

  if (!result) {
    return {
      ok: false,
      needsMapping: true,
      filename: options.filename,
      delimiter: options.delimiter,
      headers: match.headers,
      previewRows,
      suggestedMapping: mapping,
      reason:
        "Kolonnerne blev genkendt, men ingen rækker kunne tolkes som gyldige datoer og tal. Tjek kolonnevalget og tidszonen.",
    };
  }
  return result;
}

/* -------------------------------------------------------------------------- */
/* Entry points                                                               */
/* -------------------------------------------------------------------------- */

function parseXlsxBytes(
  bytes: Uint8Array,
  filename: string,
  priceArea: PriceArea,
  explicitMapping?: ColumnMapping,
  meteringPointId?: string,
): ParseResult {
  let workbook: XlsxWorkbook;
  try {
    workbook = extractXlsxWorkbook(bytes);
  } catch (err) {
    if (err instanceof XlsxLimitError || err instanceof NonXlsxZipError) {
      return { ok: false, needsMapping: false, error: err.message };
    }
    return {
      ok: false,
      needsMapping: false,
      error: "Kunne ikke åbne Excel-filen (.xlsx). Kontrollér at filen ikke er beskadiget eller adgangskodebeskyttet.",
    };
  }

  if (workbook.sheets.length === 0) {
    return {
      ok: false,
      needsMapping: false,
      error: "Excel-filen indeholder ingen ark med data.",
    };
  }

  // Prefer visible sheets over hidden/veryHidden backup sheets; fall back to hidden only if needed.
  const evaluateSheets = (sheets: XlsxWorkbook["sheets"]) => {
    let bestSuccess: Extract<ParseResult, { ok: true }> | null = null;
    let bestFallback: { result: ParseResult; rowCount: number } | null = null;

    for (const sheet of sheets) {
      if (sheet.rows.length === 0) continue;
      const result = parseRows(sheet.rows, {
        filename,
        delimiter: ";",
        priceArea,
        date1904OffsetDays: workbook.date1904OffsetDays,
        explicitMapping,
        canonicalNumbers: true,
        meteringPointId,
      });

      if (result.ok) {
        if (
          !bestSuccess ||
          result.dataset.quality.totalPoints > bestSuccess.dataset.quality.totalPoints
        ) {
          bestSuccess = result;
        }
        continue;
      }

      if (!bestFallback || sheet.rows.length > bestFallback.rowCount) {
        bestFallback = { result, rowCount: sheet.rows.length };
      }
    }
    return { bestSuccess, bestFallback };
  };

  const visible = evaluateSheets(workbook.sheets.filter((s) => !s.hidden));
  if (visible.bestSuccess) return visible.bestSuccess;

  const hidden = evaluateSheets(workbook.sheets.filter((s) => s.hidden));
  if (hidden.bestSuccess) return hidden.bestSuccess;
  if (visible.bestFallback) return visible.bestFallback.result;
  if (hidden.bestFallback) return hidden.bestFallback.result;

  return {
    ok: false,
    needsMapping: false,
    error: "Excel-arkene indeholdt ingen læsbare rækker.",
  };
}

export interface ParseOptions {
  /** User-confirmed column mapping (manual mapping flow). */
  mapping?: ColumnMapping;
  /** Delimiter from a previous `needsMapping` result. */
  delimiter?: string;
  /** Keep only one metering point / HA entity when the file contains several. */
  meteringPointId?: string;
}

/**
 * Parses CSV/TSV/TXT consumption text using delimiter detection, preamble stripping,
 * Danish/English header matching, and optional manual mapping fallback.
 */
export function parseConsumptionText(
  text: string,
  filename: string,
  priceArea: PriceArea = "DK1",
  options: ParseOptions = {},
): ParseResult {
  const cleanText = text.replace(/^\uFEFF/, "");
  if (!cleanText.trim()) {
    return {
      ok: false,
      needsMapping: false,
      error: options.mapping ? "Intet filindhold tilgængeligt for kolonne-kobling." : "Filen er tom.",
    };
  }

  const delimiter = options.delimiter || detectDelimiter(cleanText);
  const rows = parseDelimitedText(cleanText, delimiter);
  return parseRows(rows, {
    filename,
    delimiter,
    priceArea,
    explicitMapping: options.mapping,
    meteringPointId: options.meteringPointId,
  });
}

/**
 * Parses raw file bytes (`.xlsx`, `.json`, `.csv`, `.tsv`, `.txt`) with robust decoding
 * (BOM, UTF-16, Windows-1252). Used by the Web Worker, the main-thread fallback and the
 * manual-mapping re-parse, so every path shares one decoder.
 */
export function parseConsumptionBytes(
  bytes: Uint8Array,
  filename: string,
  priceArea: PriceArea = "DK1",
  options: ParseOptions = {},
): ParseResult {
  if (bytes.length === 0) {
    return { ok: false, needsMapping: false, error: "Filen er tom." };
  }
  if (bytes.length > MAX_UPLOAD_BYTES) {
    return { ok: false, needsMapping: false, error: fileTooLargeMessage(bytes.length) };
  }

  const ext = filename.toLowerCase().split(".").pop() ?? "";
  const meteringPointId = options.meteringPointId ?? options.mapping?.meteringPointId;

  if (isZipHeader(bytes) || ext === "xlsx") {
    return parseXlsxBytes(bytes, filename, priceArea, options.mapping, meteringPointId);
  }

  if (isOle2Header(bytes)) {
    return {
      ok: false,
      needsMapping: false,
      error:
        "Det ældre binære .xls-format understøttes ikke direkte i browseren. Eksportér filen som .xlsx eller .csv og prøv igen.",
    };
  }

  if (looksLikeBinaryBytes(bytes)) {
    return {
      ok: false,
      needsMapping: false,
      error: "Filen ser ud til at være binær eller beskadiget og kan ikke læses som forbrugsdata.",
    };
  }

  const decoded = decodeTextBytes(bytes);
  if (looksLikeBinaryText(decoded)) {
    return {
      ok: false,
      needsMapping: false,
      error: "Filen ser ud til at være binær eller beskadiget og kan ikke læses som forbrugsdata.",
    };
  }

  const trimmedStart = decoded.trimStart();
  if (!options.mapping && (ext === "json" || trimmedStart.startsWith("[") || trimmedStart.startsWith("{"))) {
    const jsonResult = parseJsonConsumption(decoded, filename, priceArea, meteringPointId);
    if (jsonResult.ok || ext === "json") return jsonResult;
  }

  return parseConsumptionText(decoded, filename, priceArea, { ...options, meteringPointId });
}

/**
 * Parses an uploaded consumption file (`.xlsx`, `.xls`, `.json`, `.csv`, `.tsv`, `.txt`).
 * The file is read exactly once.
 */
export async function parseConsumptionFile(
  file: File,
  priceArea: PriceArea = "DK1",
  options: ParseOptions = {},
): Promise<ParseResult> {
  if (file.size > MAX_UPLOAD_BYTES) {
    return { ok: false, needsMapping: false, error: fileTooLargeMessage(file.size) };
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  return parseConsumptionBytes(bytes, file.name || "forbrug.csv", priceArea, options);
}

/**
 * Re-parses CSV text or raw file bytes (including `.xlsx`) using a user-confirmed column mapping.
 * Prefer passing `bytes` so the same robust decoder (BOM/UTF-16) is used as for auto-detection.
 */
export function applyColumnMapping(params: {
  text?: string;
  bytes?: Uint8Array;
  filename: string;
  delimiter: string;
  mapping: ColumnMapping;
  priceArea: PriceArea;
  meteringPointId?: string;
}): ParseResult {
  const options: ParseOptions = {
    mapping: params.mapping,
    delimiter: params.delimiter,
    meteringPointId: params.meteringPointId,
  };
  if (params.bytes && params.bytes.length > 0) {
    return parseConsumptionBytes(params.bytes, params.filename, params.priceArea, options);
  }
  return parseConsumptionText(params.text ?? "", params.filename, params.priceArea, options);
}
