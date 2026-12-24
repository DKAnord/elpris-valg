/**
 * Robust text decoding (BOM / UTF-16 / Windows-1252 fallback) and RFC-4180 delimited parsing.
 */

const BINARY_SAMPLE_BYTES = 65_536;
const BINARY_CONTROL_RATIO_LIMIT = 0.05;

function isDisallowedControlCode(code: number): boolean {
  return code < 0x09 || (code > 0x0d && code < 0x20) || code === 0x7f;
}

/**
 * Detects raw binary payloads (NUL bytes or high ratio of C0/DEL control bytes)
 * while allowing genuine UTF-16 BOM text files (validated after decoding instead).
 */
export function looksLikeBinaryBytes(bytes: Uint8Array): boolean {
  if (bytes.length === 0) return false;
  if (
    bytes.length >= 2 &&
    ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff))
  ) {
    return false;
  }

  let offset = 0;
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    offset = 3;
  }
  const end = Math.min(bytes.length, offset + BINARY_SAMPLE_BYTES);
  const sampleLen = end - offset;
  if (sampleLen <= 0) return false;

  let controlCount = 0;
  for (let i = offset; i < end; i++) {
    const b = bytes[i];
    if (b === 0x00) return true;
    if (isDisallowedControlCode(b)) controlCount += 1;
  }
  return controlCount / sampleLen > BINARY_CONTROL_RATIO_LIMIT;
}

/** Validates decoded text (especially UTF-16 BOM files) against NUL/control garbage. */
export function looksLikeBinaryText(text: string): boolean {
  if (text.length === 0) return false;
  const end = Math.min(text.length, BINARY_SAMPLE_BYTES);
  let controlCount = 0;
  for (let i = 0; i < end; i++) {
    const code = text.charCodeAt(i);
    if (code === 0x00) return true;
    if (isDisallowedControlCode(code)) controlCount += 1;
  }
  return controlCount / end > BINARY_CONTROL_RATIO_LIMIT;
}

export function decodeTextBytes(bytes: Uint8Array): string {
  if (bytes.length === 0) return "";

  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder("utf-8").decode(bytes.subarray(3));
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  }

  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    try {
      return new TextDecoder("windows-1252").decode(bytes);
    } catch {
      return new TextDecoder("iso-8859-1").decode(bytes);
    }
  }
}

/**
 * RFC-4180 quotes-aware CSV/TSV parser supporting `\r\n`, `\n`, `\r`, and doubled quotes.
 */
export function parseDelimitedText(text: string, delimiter: string): string[][] {
  const clean = text.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = "";
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];

    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          currentField += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        currentField += ch;
      }
      continue;
    }

    if (ch === '"' && currentField.trim() === "") {
      inQuotes = true;
      currentField = "";
      continue;
    }

    if (ch === delimiter) {
      currentRow.push(currentField.trim());
      currentField = "";
      continue;
    }

    if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && clean[i + 1] === "\n") {
        i += 1;
      }
      currentRow.push(currentField.trim());
      currentField = "";
      if (currentRow.some((cell) => cell !== "")) {
        rows.push(currentRow);
      }
      currentRow = [];
      continue;
    }

    currentField += ch;
  }

  if (currentField !== "" || currentRow.length > 0) {
    currentRow.push(currentField.trim());
    if (currentRow.some((cell) => cell !== "")) {
      rows.push(currentRow);
    }
  }

  return rows;
}
