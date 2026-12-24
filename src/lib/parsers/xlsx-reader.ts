/**
 * Hardened streaming XLSX (Office Open XML) reader:
 * - Uses fflate `Unzip` + `UnzipInflate` in bounded chunks with strict path allowlist,
 *   entry-count cap, per-entry uncompressed cap, and total uncompressed cap (never trusts
 *   spoofed ZIP central-directory `originalSize`).
 * - Parses XML with a linear-time `indexOf`-based tokenizer (Worker-safe, no ReDoS, no XXE,
 *   ignores `<rPh>` phonetic runs, handles `<t/>`, CDATA, namespaces, single/double quotes,
 *   and bounds-checks numeric character references).
 */

import { Unzip, UnzipInflate } from "fflate";

const MAX_COLUMN_INDEX = 1024;
const MAX_XML_ROWS = 500_000;
const MAX_ZIP_ENTRIES = 64;
const MAX_ENTRY_UNCOMPRESSED_BYTES = 32 * 1024 * 1024;
const MAX_TOTAL_UNCOMPRESSED_BYTES = 64 * 1024 * 1024;
/** Small compressed chunks bound how much memory one synchronous Inflate call can emit before cap check. */
const UNZIP_INPUT_CHUNK_BYTES = 4096;

export class XlsxLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "XlsxLimitError";
  }
}

export class NonXlsxZipError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NonXlsxZipError";
  }
}

function decodeXmlEntities(text: string): string {
  if (!text.includes("&")) return text;
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_m, entity: string) => {
    if (entity === "amp") return "&";
    if (entity === "lt") return "<";
    if (entity === "gt") return ">";
    if (entity === "quot") return '"';
    if (entity === "apos") return "'";
    if (entity.startsWith("#x")) {
      const code = Number.parseInt(entity.slice(2), 16);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    }
    if (entity.startsWith("#")) {
      const code = Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    }
    return _m;
  });
}

function localName(qname: string): string {
  const colon = qname.indexOf(":");
  return colon >= 0 ? qname.slice(colon + 1) : qname;
}

function isXmlSpace(ch: number): boolean {
  return ch === 32 || ch === 9 || ch === 10 || ch === 13;
}

/**
 * Finds the end index (`>`) of an XML tag starting at `start` (pointing right after `<`),
 * skipping over quoted attribute values so `>` inside quotes never terminates the tag early.
 */
function findTagEnd(xml: string, start: number): number {
  let quote = 0;
  for (let i = start; i < xml.length; i++) {
    const code = xml.charCodeAt(i);
    if (quote !== 0) {
      if (code === quote) quote = 0;
    } else if (code === 34 || code === 39) {
      quote = code;
    } else if (code === 62) {
      return i;
    }
  }
  return -1;
}

/** Linear-time XML attribute reader supporting double/single quotes and optional namespace prefixes. */
function parseXmlAttributes(attrText: string): Map<string, string> {
  const attrs = new Map<string, string>();
  let i = 0;
  const len = attrText.length;

  while (i < len) {
    while (i < len && (isXmlSpace(attrText.charCodeAt(i)) || attrText.charCodeAt(i) === 47)) i += 1;
    if (i >= len) break;

    const nameStart = i;
    while (
      i < len &&
      !isXmlSpace(attrText.charCodeAt(i)) &&
      attrText.charCodeAt(i) !== 61 &&
      attrText.charCodeAt(i) !== 47
    ) {
      i += 1;
    }
    const rawName = attrText.slice(nameStart, i);
    while (i < len && isXmlSpace(attrText.charCodeAt(i))) i += 1;
    if (!rawName || i >= len || attrText.charCodeAt(i) !== 61) continue;
    i += 1; // skip '='
    while (i < len && isXmlSpace(attrText.charCodeAt(i))) i += 1;
    if (i >= len) break;

    const quote = attrText.charCodeAt(i);
    let value = "";
    if (quote === 34 || quote === 39) {
      i += 1;
      const valStart = i;
      const valEnd = attrText.indexOf(quote === 34 ? '"' : "'", valStart);
      if (valEnd === -1) {
        value = attrText.slice(valStart);
        i = len;
      } else {
        value = attrText.slice(valStart, valEnd);
        i = valEnd + 1;
      }
    } else {
      const valStart = i;
      while (i < len && !isXmlSpace(attrText.charCodeAt(i))) i += 1;
      value = attrText.slice(valStart, i);
    }

    const decoded = decodeXmlEntities(value);
    if (!attrs.has(rawName)) attrs.set(rawName, decoded);
    const local = localName(rawName);
    if (local !== rawName && !attrs.has(`__local:${local}`)) {
      attrs.set(`__local:${local}`, decoded);
    }
  }

  return attrs;
}

interface XmlHandlers {
  onOpenTag?: (name: string, rawAttrs: string, selfClosing: boolean) => void;
  onCloseTag?: (name: string) => void;
  onText?: (text: string) => void;
}

/**
 * Single-pass linear-time XML scanner (`indexOf`-driven, zero regex backtracking).
 * Safely skips processing instructions, comments, and DOCTYPE declarations (no XXE expansion),
 * emits raw CDATA content, and strips namespace prefixes from tag names.
 */
function scanXml(xml: string, handlers: XmlHandlers): void {
  const len = xml.length;
  let pos = 0;

  while (pos < len) {
    const lt = xml.indexOf("<", pos);
    if (lt === -1) {
      if (pos < len && handlers.onText) {
        handlers.onText(decodeXmlEntities(xml.slice(pos)));
      }
      return;
    }

    if (lt > pos && handlers.onText) {
      handlers.onText(decodeXmlEntities(xml.slice(pos, lt)));
    }

    if (lt + 1 >= len) return;
    const next = xml.charCodeAt(lt + 1);

    // Comment <!-- ... -->
    if (xml.startsWith("<!--", lt)) {
      const end = xml.indexOf("-->", lt + 4);
      pos = end === -1 ? len : end + 3;
      continue;
    }

    // CDATA <![CDATA[ ... ]]>
    if (xml.startsWith("<![CDATA[", lt)) {
      const end = xml.indexOf("]]>", lt + 9);
      if (end === -1) {
        if (handlers.onText) handlers.onText(xml.slice(lt + 9));
        return;
      }
      if (handlers.onText) handlers.onText(xml.slice(lt + 9, end));
      pos = end + 3;
      continue;
    }

    // Processing instruction <? ... ?>
    if (next === 63) {
      const end = xml.indexOf("?>", lt + 2);
      pos = end === -1 ? len : end + 2;
      continue;
    }

    // DOCTYPE / declaration <! ... > (never expand entities)
    if (next === 33) {
      const end = findTagEnd(xml, lt + 2);
      pos = end === -1 ? len : end + 1;
      continue;
    }

    const gt = findTagEnd(xml, lt + 1);
    if (gt === -1) return;

    // Closing tag </name>
    if (next === 47) {
      const rawName = xml.slice(lt + 2, gt).trim();
      if (rawName && handlers.onCloseTag) {
        handlers.onCloseTag(localName(rawName));
      }
      pos = gt + 1;
      continue;
    }

    let inner = xml.slice(lt + 1, gt);
    let selfClosing = false;
    let trimmedEnd = inner.length;
    while (trimmedEnd > 0 && isXmlSpace(inner.charCodeAt(trimmedEnd - 1))) trimmedEnd -= 1;
    if (trimmedEnd > 0 && inner.charCodeAt(trimmedEnd - 1) === 47) {
      selfClosing = true;
      inner = inner.slice(0, trimmedEnd - 1);
    }

    let nameEnd = 0;
    while (nameEnd < inner.length && !isXmlSpace(inner.charCodeAt(nameEnd))) nameEnd += 1;
    const rawName = inner.slice(0, nameEnd);
    const rawAttrs = inner.slice(nameEnd);

    if (rawName) {
      const name = localName(rawName);
      if (handlers.onOpenTag) handlers.onOpenTag(name, rawAttrs, selfClosing);
      if (selfClosing && handlers.onCloseTag) handlers.onCloseTag(name);
    }
    pos = gt + 1;
  }
}

function columnLettersToIndex(letters: string): number {
  let index = 0;
  for (let i = 0; i < letters.length; i++) {
    const code = letters.toUpperCase().charCodeAt(i);
    if (code < 65 || code > 90) return -1;
    index = index * 26 + (code - 64);
  }
  return index - 1;
}

function parseSharedStringsXml(xml: string): string[] {
  const result: string[] = [];
  let inSi = false;
  let inT = false;
  let rPhDepth = 0;
  let combined = "";

  scanXml(xml, {
    onOpenTag(name, _rawAttrs, selfClosing) {
      if (name === "si") {
        inSi = true;
        combined = "";
        rPhDepth = 0;
      } else if (inSi && name === "rPh") {
        if (!selfClosing) rPhDepth += 1;
      } else if (inSi && rPhDepth === 0 && name === "t") {
        inT = true;
      }
    },
    onText(text) {
      if (inSi && inT && rPhDepth === 0) combined += text;
    },
    onCloseTag(name) {
      if (name === "t") {
        inT = false;
      } else if (name === "rPh") {
        if (rPhDepth > 0) rPhDepth -= 1;
      } else if (name === "si" && inSi) {
        result.push(combined);
        inSi = false;
        inT = false;
        rPhDepth = 0;
      }
    },
  });

  return result;
}

function parseWorksheetXml(xml: string, sharedStrings: string[]): string[][] {
  const rows: string[][] = [];
  let inRow = false;
  let currentCells: string[] = [];
  let rowHasContent = false;

  let inCell = false;
  let cellType: string | undefined;
  let cellColIdx = -1;
  let inV = false;
  let inT = false;
  let rPhDepth = 0;
  let vBuf = "";
  let tBuf = "";

  scanXml(xml, {
    onOpenTag(name, rawAttrs, selfClosing) {
      if (name === "row") {
        if (rows.length >= MAX_XML_ROWS) return;
        inRow = true;
        currentCells = [];
        rowHasContent = false;
        return;
      }
      if (!inRow) return;

      if (name === "c") {
        inCell = true;
        inV = false;
        inT = false;
        rPhDepth = 0;
        vBuf = "";
        tBuf = "";
        const attrs = rawAttrs ? parseXmlAttributes(rawAttrs) : null;
        cellType = attrs?.get("t");
        const ref = attrs?.get("r");
        if (ref) {
          let letterEnd = 0;
          while (letterEnd < ref.length) {
            const code = ref.charCodeAt(letterEnd);
            if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122)) {
              letterEnd += 1;
            } else {
              break;
            }
          }
          const parsedIdx = columnLettersToIndex(ref.slice(0, letterEnd));
          cellColIdx = parsedIdx >= 0 ? parsedIdx : currentCells.length;
        } else {
          cellColIdx = currentCells.length;
        }
        return;
      }
      if (!inCell) return;

      if (name === "rPh") {
        if (!selfClosing) rPhDepth += 1;
      } else if (name === "v" && rPhDepth === 0) {
        inV = true;
      } else if (name === "t" && rPhDepth === 0) {
        inT = true;
      }
    },
    onText(text) {
      if (!inCell || rPhDepth > 0) return;
      if (inV) vBuf += text;
      else if (inT) tBuf += text;
    },
    onCloseTag(name) {
      if (name === "v") {
        inV = false;
        return;
      }
      if (name === "t") {
        inT = false;
        return;
      }
      if (name === "rPh") {
        if (rPhDepth > 0) rPhDepth -= 1;
        return;
      }
      if (name === "c" && inCell) {
        inCell = false;
        if (cellColIdx >= 0 && cellColIdx < MAX_COLUMN_INDEX) {
          let value = "";
          if (cellType === "inlineStr") {
            value = tBuf;
          } else if (cellType === "b") {
            const trimmed = vBuf.trim();
            value = trimmed === "1" ? "TRUE" : trimmed === "0" ? "FALSE" : "";
          } else if (cellType === "e") {
            value = "";
          } else if (cellType === "s") {
            const strIdx = Number.parseInt(vBuf.trim(), 10);
            value =
              Number.isFinite(strIdx) && strIdx >= 0 && strIdx < sharedStrings.length
                ? sharedStrings[strIdx]
                : "";
          } else {
            value = vBuf;
          }
          const trimmedVal = value.trim();
          while (currentCells.length <= cellColIdx) {
            currentCells.push("");
          }
          currentCells[cellColIdx] = trimmedVal;
          if (trimmedVal !== "") rowHasContent = true;
        }
        return;
      }
      if (name === "row" && inRow) {
        inRow = false;
        inCell = false;
        if (rowHasContent) {
          rows.push(currentCells);
        }
        currentCells = [];
        rowHasContent = false;
      }
    },
  });

  return rows;
}

/** Resolves `.` and `..` segments cleanly so paths like `./worksheets/sheet2.xml` normalize safely. */
function normalizeZipEntryPath(rawPath: string): string {
  const parts = rawPath.replace(/\\/g, "/").split("/");
  const resolved: string[] = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (resolved.length > 0) resolved.pop();
      continue;
    }
    resolved.push(part);
  }
  return resolved.join("/");
}

function normalizeTargetPath(target: string): string {
  const slashNorm = target.replace(/\\/g, "/");
  const prefixed = slashNorm.startsWith("/") ? slashNorm : `xl/${slashNorm}`;
  return normalizeZipEntryPath(prefixed);
}

function isAllowedOoxmlPath(normalizedLower: string): boolean {
  return (
    normalizedLower === "xl/workbook.xml" ||
    normalizedLower === "xl/_rels/workbook.xml.rels" ||
    normalizedLower === "xl/sharedstrings.xml" ||
    /^xl\/worksheets\/[^/]+\.xml$/.test(normalizedLower)
  );
}

function concatChunks(chunks: Uint8Array[], totalLength: number): Uint8Array {
  if (chunks.length === 1) return chunks[0];
  const out = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function unzipAllowlistedEntries(bytes: Uint8Array): {
  entries: Map<string, Uint8Array>;
  sawContentTypes: boolean;
} {
  const entries = new Map<string, Uint8Array>();
  let entryCount = 0;
  let totalUncompressedBytes = 0;
  let sawContentTypes = false;
  let abortError: Error | null = null;

  const unzipper = new Unzip((file) => {
    if (abortError) return;
    entryCount += 1;
    if (entryCount > MAX_ZIP_ENTRIES) {
      abortError = new XlsxLimitError(
        `Excel-filen indeholder for mange interne filer (maks. ${MAX_ZIP_ENTRIES}). Eksportér arket som .csv og prøv igen.`,
      );
      return;
    }

    const norm = normalizeZipEntryPath(file.name);
    const normLower = norm.toLowerCase();
    if (normLower === "[content_types].xml") {
      sawContentTypes = true;
      return;
    }
    if (!isAllowedOoxmlPath(normLower)) {
      return;
    }

    // Early guard for absurd declared sizes (actual emitted bytes are ALSO enforced below).
    if (file.originalSize !== undefined && file.originalSize > MAX_ENTRY_UNCOMPRESSED_BYTES) {
      abortError = new XlsxLimitError(
        "Excel-filen overstiger den sikre størrelsesgrænse ved udpakning (maks. 32\u00a0MB pr. ark). Eksportér en kortere periode som .csv.",
      );
      return;
    }

    const chunks: Uint8Array[] = [];
    let entryBytes = 0;

    file.ondata = (err, data, final) => {
      if (abortError) return;
      if (err) {
        abortError = err;
        return;
      }
      if (data && data.byteLength > 0) {
        entryBytes += data.byteLength;
        totalUncompressedBytes += data.byteLength;
        if (entryBytes > MAX_ENTRY_UNCOMPRESSED_BYTES) {
          chunks.length = 0;
          abortError = new XlsxLimitError(
            "Excel-filen overstiger den sikre størrelsesgrænse ved udpakning (maks. 32\u00a0MB pr. ark). Eksportér en kortere periode som .csv.",
          );
          file.terminate?.();
          return;
        }
        if (totalUncompressedBytes > MAX_TOTAL_UNCOMPRESSED_BYTES) {
          chunks.length = 0;
          abortError = new XlsxLimitError(
            "Excel-filen overstiger den samlede størrelsesgrænse ved udpakning (maks. 64\u00a0MB). Eksportér en kortere periode som .csv.",
          );
          file.terminate?.();
          return;
        }
        chunks.push(data);
      }
      if (final) {
        entries.set(normLower, concatChunks(chunks, entryBytes));
        chunks.length = 0;
      }
    };

    try {
      file.start();
    } catch (err) {
      abortError = err instanceof Error ? err : new Error("Kunne ikke udpakke Excel-filen.");
    }
  });

  unzipper.register(UnzipInflate);

  for (let offset = 0; offset < bytes.byteLength; offset += UNZIP_INPUT_CHUNK_BYTES) {
    const end = Math.min(bytes.byteLength, offset + UNZIP_INPUT_CHUNK_BYTES);
    const isFinal = end === bytes.byteLength;
    unzipper.push(bytes.subarray(offset, end), isFinal);
    if (abortError) throw abortError;
  }

  if (abortError) throw abortError;
  return { entries, sawContentTypes };
}

export interface XlsxSheet {
  name: string;
  rows: string[][];
  hidden?: boolean;
}

export interface XlsxWorkbook {
  date1904OffsetDays: number;
  sheets: XlsxSheet[];
}

export function extractXlsxWorkbook(bytes: Uint8Array): XlsxWorkbook {
  const { entries, sawContentTypes } = unzipAllowlistedEntries(bytes);
  const hasWorkbookOrSheet =
    entries.has("xl/workbook.xml") ||
    Array.from(entries.keys()).some((k) => /^xl\/worksheets\/[^/]+\.xml$/.test(k));

  if (!hasWorkbookOrSheet) {
    if (!sawContentTypes) {
      throw new NonXlsxZipError(
        "ZIP-filen ser ikke ud til at være en gyldig Excel-fil (.xlsx). Eksportér filen som .xlsx eller .csv.",
      );
    }
    return { date1904OffsetDays: 0, sheets: [] };
  }

  const decoder = new TextDecoder("utf-8");
  const readEntry = (path: string): string | undefined => {
    const data = entries.get(normalizeZipEntryPath(path).toLowerCase());
    return data ? decoder.decode(data) : undefined;
  };

  const sharedStringsXml = readEntry("xl/sharedStrings.xml");
  const sharedStrings = sharedStringsXml ? parseSharedStringsXml(sharedStringsXml) : [];

  const workbookXml = readEntry("xl/workbook.xml") ?? "";
  let date1904OffsetDays = 0;
  const sheetSpecs: Array<{ name: string; rid?: string; hidden: boolean }> = [];

  scanXml(workbookXml, {
    onOpenTag(name, rawAttrs) {
      if (name === "workbookPr") {
        const attrs = rawAttrs ? parseXmlAttributes(rawAttrs) : null;
        const val = (attrs?.get("date1904") ?? "").toLowerCase();
        if (val === "1" || val === "true") {
          date1904OffsetDays = 1462;
        }
      } else if (name === "sheet") {
        const attrs = rawAttrs ? parseXmlAttributes(rawAttrs) : null;
        const sheetName = attrs?.get("name") ?? `Ark ${sheetSpecs.length + 1}`;
        const rid = attrs?.get("r:id") ?? attrs?.get("__local:id");
        const state = (attrs?.get("state") ?? "").toLowerCase();
        const hidden = state === "hidden" || state === "veryhidden";
        sheetSpecs.push({ name: sheetName, rid, hidden });
      }
    },
  });

  const relsXml = readEntry("xl/_rels/workbook.xml.rels") ?? "";
  const relTargets = new Map<string, string>();
  scanXml(relsXml, {
    onOpenTag(name, rawAttrs) {
      if (name !== "Relationship") return;
      const attrs = rawAttrs ? parseXmlAttributes(rawAttrs) : null;
      const id = attrs?.get("Id");
      const target = attrs?.get("Target");
      if (id && target) {
        relTargets.set(id, normalizeTargetPath(target));
      }
    },
  });

  const sheets: XlsxSheet[] = [];
  for (const spec of sheetSpecs) {
    const path = spec.rid ? relTargets.get(spec.rid) : undefined;
    if (!path) continue;
    const sheetXml = readEntry(path);
    if (!sheetXml) continue;
    sheets.push({
      name: spec.name,
      rows: parseWorksheetXml(sheetXml, sharedStrings),
      hidden: spec.hidden,
    });
  }

  // Fallback: scan worksheets directly if workbook.xml / rels were incomplete.
  if (sheets.length === 0) {
    const sheetPaths = Array.from(entries.keys())
      .filter((k) => /^xl\/worksheets\/[^/]+\.xml$/.test(k))
      .sort();
    for (const path of sheetPaths) {
      const data = entries.get(path);
      if (!data) continue;
      const xml = decoder.decode(data);
      sheets.push({
        name: path.split("/").pop() ?? path,
        rows: parseWorksheetXml(xml, sharedStrings),
        hidden: false,
      });
    }
  }

  return { date1904OffsetDays, sheets };
}

export function isZipHeader(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b;
}

export function isOle2Header(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0xd0 &&
    bytes[1] === 0xcf &&
    bytes[2] === 0x11 &&
    bytes[3] === 0xe0
  );
}
