import { strToU8, zipSync } from "fflate";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyColumnMapping,
  parseConsumptionBytes,
  parseConsumptionText,
} from "../../src/lib/parsers/csv-xlsx";
import { analyzeHeader } from "../../src/lib/parsers/header-detect";
import { parseJsonConsumption } from "../../src/lib/parsers/json-parser";
import { normalizeConsumptionPoints } from "../../src/lib/parsers/normalize";
import {
  parseDanishNumber,
  parseExcelTimeFraction,
  parseFlexibleTimestamp,
} from "../../src/lib/parsers/numbers-dates";
import { isProductionMarker } from "../../src/lib/parsers/parse-shared";
import { differenceCumulative, shiftEndToStart } from "../../src/lib/parsers/row-postprocess";
import { decodeTextBytes } from "../../src/lib/parsers/text-decode";
import { extractXlsxWorkbook } from "../../src/lib/parsers/xlsx-reader";

function makeMinimalXlsx(files: Record<string, string | Uint8Array>, level: 0 | 6 | 9 = 6): Uint8Array {
  const payload: Record<string, Uint8Array> = {};
  for (const [k, v] of Object.entries(files)) {
    payload[k] = typeof v === "string" ? strToU8(v) : v;
  }
  return zipSync(payload, { level });
}

describe("parser security & ZIP/XML hardening", () => {
  it("rejects XLSX ZIP bomb exceeding per-entry uncompressed cap", () => {
    const hugeXml = `<worksheet><sheetData>${" ".repeat(33 * 1024 * 1024)}</sheetData></worksheet>`;
    const zipped = makeMinimalXlsx(
      {
        "[Content_Types].xml": "<Types/>",
        "xl/workbook.xml":
          '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Ark1" sheetId="1" r:id="rId1"/></sheets></workbook>',
        "xl/_rels/workbook.xml.rels":
          '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
        "xl/worksheets/sheet1.xml": hugeXml,
      },
      9,
    );
    expect(zipped.byteLength).toBeLessThan(100_000);
    const res = parseConsumptionBytes(zipped, "bomb.xlsx", "DK1");
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.needsMapping).toBe(false);
      if (!res.needsMapping) {
        expect(res.error).toMatch(/32.*MB|størrelsesgrænse/i);
      }
    }
  });

  it("rejects ZIP bomb even when local file header originalSize is spoofed to 100 bytes", () => {
    const hugeXml = `<worksheet><sheetData>${" ".repeat(33 * 1024 * 1024)}</sheetData></worksheet>`;
    const zipped = makeMinimalXlsx(
      {
        "[Content_Types].xml": "<Types/>",
        "xl/workbook.xml":
          '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Ark1" sheetId="1" r:id="rId1"/></sheets></workbook>',
        "xl/_rels/workbook.xml.rels":
          '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
        "xl/worksheets/sheet1.xml": hugeXml,
      },
      9,
    );
    // Overwrite local file header uncompressed-size field (offset +22) for sheet1.xml with 100.
    const needle = strToU8("xl/worksheets/sheet1.xml");
    const tampered = new Uint8Array(zipped);
    for (let i = 0; i <= tampered.length - needle.length; i++) {
      let match = true;
      for (let j = 0; j < needle.length; j++) {
        if (tampered[i + j] !== needle[j]) {
          match = false;
          break;
        }
      }
      if (match && i >= 30 && tampered[i - 30] === 0x50 && tampered[i - 29] === 0x4b && tampered[i - 28] === 0x03 && tampered[i - 27] === 0x04) {
        const view = new DataView(tampered.buffer, tampered.byteOffset, tampered.byteLength);
        view.setUint32(i - 8, 100, true);
        break;
      }
    }
    const res = parseConsumptionBytes(tampered, "spoofed_bomb.xlsx", "DK1");
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.needsMapping).toBe(false);
      if (!res.needsMapping) {
        expect(res.error).toMatch(/32.*MB|størrelsesgrænse/i);
      }
    }
  });

  it("rejects XLSX archive exceeding total 64 MB cap across multiple <32 MB sheets", () => {
    const sheetXml = `<worksheet><sheetData>${" ".repeat(25 * 1024 * 1024)}</sheetData></worksheet>`;
    const zipped = makeMinimalXlsx(
      {
        "[Content_Types].xml": "<Types/>",
        "xl/workbook.xml":
          '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="S1" sheetId="1" r:id="rId1"/><sheet name="S2" sheetId="2" r:id="rId2"/><sheet name="S3" sheetId="3" r:id="rId3"/></sheets></workbook>',
        "xl/_rels/workbook.xml.rels":
          '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Target="worksheets/sheet3.xml"/></Relationships>',
        "xl/worksheets/sheet1.xml": sheetXml,
        "xl/worksheets/sheet2.xml": sheetXml,
        "xl/worksheets/sheet3.xml": sheetXml,
      },
      9,
    );
    const res = parseConsumptionBytes(zipped, "total_bomb.xlsx", "DK1");
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.needsMapping).toBe(false);
      if (!res.needsMapping) {
        expect(res.error).toMatch(/64.*MB|samlede størrelsesgrænse/i);
      }
    }
  });

  it("rejects ZIP archives exceeding entry-count cap (64)", () => {
    const files: Record<string, string> = {
      "[Content_Types].xml": "<Types/>",
      "xl/workbook.xml": "<workbook/>",
    };
    for (let i = 0; i < 65; i++) {
      files[`xl/media/dummy${i}.txt`] = "x";
    }
    const zipped = makeMinimalXlsx(files, 0);
    const res = parseConsumptionBytes(zipped, "many_entries.xlsx", "DK1");
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.needsMapping).toBe(false);
      if (!res.needsMapping) {
        expect(res.error).toMatch(/for mange interne filer/i);
      }
    }
  });

  it("rejects non-XLSX .zip archives with a clear Danish error", () => {
    const zipped = makeMinimalXlsx({ "forbrug.csv": "Fra_dato;Mængde\n01-01-2025;1,0\n" });
    const res = parseConsumptionBytes(zipped, "not_excel.zip", "DK1");
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.needsMapping).toBe(false);
      if (!res.needsMapping) {
        expect(res.error).toMatch(/ZIP-filen ser ikke ud til/i);
      }
    }
  });

  it("scans malformed unclosed <row>, <c>, and <si> tags in linear time without ReDoS", () => {
    const count = 20_000;
    const zipped = makeMinimalXlsx({
      "[Content_Types].xml": "<Types/>",
      "xl/workbook.xml":
        '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>',
      "xl/_rels/workbook.xml.rels":
        '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
      "xl/sharedStrings.xml": `<sst>${"<si>".repeat(count)}</sst>`,
      "xl/worksheets/sheet1.xml": `<worksheet><sheetData>${"<row>".repeat(count)}${"<c>".repeat(count)}</sheetData></worksheet>`,
    });
    const t0 = performance.now();
    const wb = extractXlsxWorkbook(zipped);
    const elapsedMs = performance.now() - t0;
    expect(wb.sheets).toHaveLength(1);
    expect(wb.sheets[0].rows).toHaveLength(0);
    expect(elapsedMs).toBeLessThan(1_000);
  });

  it("handles <rPh>, <t/>, invalid &#999999999;, namespaces, CDATA, single quotes, date1904='1', booleans, errors, ./worksheets, hidden sheets, and >256 cols", () => {
    const zipped = makeMinimalXlsx({
      "[Content_Types].xml": "<Types/>",
      "xl/workbook.xml":
        "<x:workbook xmlns:x='http://schemas.openxmlformats.org/spreadsheetml/2006/main' xmlns:r='http://schemas.openxmlformats.org/officeDocument/2006/relationships'>" +
        "<x:workbookPr date1904='1'/>" +
        "<x:sheets>" +
        "<x:sheet name='HiddenBackup' sheetId='1' state='hidden' r:id='rId1'/>" +
        "<x:sheet name='Data' sheetId='2' r:id='rId2'/>" +
        "</x:sheets></x:workbook>",
      "xl/_rels/workbook.xml.rels":
        "<Relationships>" +
        "<Relationship Id='rId1' Target='./worksheets/sheet1.xml'/>" +
        "<Relationship Id='rId2' Target='./worksheets/sheet2.xml'/>" +
        "</Relationships>",
      "xl/sharedStrings.xml":
        "<x:sst>" +
        "<x:si><x:t><![CDATA[Mængde]]></x:t><x:rPh><x:t>FURIGANA</x:t></x:rPh></x:si>" +
        "<x:si><x:r><x:t/></x:r><x:r><x:t>01-01-2025 00:00</x:t></x:r></x:si>" +
        "<x:si><x:t>Bad&#999999999;Entity</x:t></x:si>" +
        "</x:sst>",
      "xl/worksheets/sheet1.xml":
        "<x:worksheet><x:sheetData>" +
        "<x:row r='1'><x:c r='A1' t='inlineStr'><x:is><x:t>Dato</x:t></x:is></x:c><x:c r='B1' t='inlineStr'><x:is><x:t>Forbrug</x:t></x:is></x:c></x:row>" +
        "<x:row r='2'><x:c r='A2'><x:v>44196</x:v></x:c><x:c r='B2'><x:v>99</x:v></x:c></x:row>" +
        "<x:row r='3'><x:c r='A3'><x:v>44197</x:v></x:c><x:c r='B3'><x:v>99</x:v></x:c></x:row>" +
        "</x:sheetData></x:worksheet>",
      "xl/worksheets/sheet2.xml":
        "<x:worksheet><x:sheetData>" +
        "<x:row r='1'>" +
        "<x:c r='A1' t='inlineStr'><x:is><x:t>Fra_dato</x:t></x:is></x:c>" +
        "<x:c r='B1' t='s'><x:v>0</x:v></x:c>" +
        "<x:c r='C1' t='s'><x:v>2</x:v></x:c>" +
        "<x:c r='JZ1' t='inlineStr'><x:is><x:t>WideCol</x:t></x:is></x:c>" +
        "</x:row>" +
        // 44196 with date1904='1' (+1462) = 45658 = 2025-01-01 00:00 DK local (2024-12-31T23:00Z).
        "<x:row r='2'>" +
        "<x:c r='A2'><x:v>44196</x:v></x:c>" +
        "<x:c r='B2'><x:v>1.5</x:v></x:c>" +
        "<x:c r='C2' t='b'><x:v>1</x:v></x:c>" +
        "<x:c r='JZ2'><x:v>42</x:v></x:c>" +
        "</x:row>" +
        // Boolean cell t="b" and error cell t="e" must NOT parse as numeric consumption.
        "<x:row r='3'>" +
        "<x:c r='A3' t='s'><x:v>1</x:v></x:c>" +
        "<x:c r='B3' t='b'><x:v>1</x:v></x:c>" +
        "</x:row>" +
        "<x:row r='4'>" +
        "<x:c r='A4'><x:v>44197</x:v></x:c>" +
        "<x:c r='B4' t='e'><x:v>#N/A</x:v></x:c>" +
        "</x:row>" +
        "<x:row r='5'>" +
        "<x:c r='A5'><x:v>44196.0416666667</x:v></x:c>" +
        "<x:c r='B5'><x:v>2.5</x:v></x:c>" +
        "</x:row>" +
        "</x:sheetData></x:worksheet>",
    });

    const wb = extractXlsxWorkbook(zipped);
    expect(wb.date1904OffsetDays).toBe(1462);
    expect(wb.sheets).toHaveLength(2);
    expect(wb.sheets[0].hidden).toBe(true);
    expect(wb.sheets[1].hidden).toBe(false);
    expect(wb.sheets[1].rows[0][1]).toBe("Mængde");
    expect(wb.sheets[1].rows[0][2]).toBe("BadEntity");
    expect(wb.sheets[1].rows[0][285]).toBe("WideCol");
    expect(wb.sheets[1].rows[1][2]).toBe("TRUE");
    expect(wb.sheets[1].rows[2][0]).toBe("01-01-2025 00:00");
    expect(wb.sheets[1].rows[2][1]).toBe("TRUE");
    expect(wb.sheets[1].rows[3][1]).toBe("");

    const res = parseConsumptionBytes(zipped, "ooxml_features.xlsx", "DK1");
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    // Hidden backup sheet (value 99) must NOT win over visible sheet Data (values 1.5 and 2.5).
    expect(res.dataset.points.map((p) => p.kwh)).toEqual([1.5, 2.5]);
    expect(res.dataset.points[0].utcMs).toBe(Date.UTC(2024, 11, 31, 23, 0, 0));
    expect(res.dataset.points[1].utcMs).toBe(Date.UTC(2025, 0, 1, 0, 0, 0));
  });
});

describe("parse-async worker error handling", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("does NOT fall back to main thread on worker runtime error and recovers on next upload", async () => {
    let createdCount = 0;
    let shouldFail = true;

    class MockWorker {
      onmessage: ((e: MessageEvent) => void) | null = null;
      onmessageerror: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor() {
        createdCount += 1;
      }
      postMessage(req: { id: number }) {
        queueMicrotask(() => {
          if (shouldFail) {
            this.onmessage?.({ data: { id: req.id, ok: false, error: "WORKER_BOOM" } } as MessageEvent);
          } else {
            this.onmessage?.({
              data: {
                id: req.id,
                ok: true,
                result: { ok: false, needsMapping: false, error: "OK_FROM_SECOND_CALL" },
              },
            } as MessageEvent);
          }
        });
      }
      terminate() {}
    }

    vi.stubGlobal("Worker", MockWorker);
    const { parseConsumptionBytesAsync } = await import("../../src/lib/parsers/parse-async");
    const validCsv = strToU8("Fra_dato;Mængde;Måleenhed\n01-01-2025 00:00;1,5;kWh\n");

    await expect(parseConsumptionBytesAsync(validCsv, "bad.csv", "DK1")).rejects.toThrow("WORKER_BOOM");
    expect(createdCount).toBe(1);

    shouldFail = false;
    const second = await parseConsumptionBytesAsync(validCsv, "next.csv", "DK1");
    expect(second.ok).toBe(false);
    if (!second.ok) {
      expect(second.needsMapping).toBe(false);
      if (!second.needsMapping) {
        expect(second.error).toBe("OK_FROM_SECOND_CALL");
      }
    }
    expect(createdCount).toBe(1);
  });

  it("rejects on Worker crash (onerror) without main-thread retry and recreates Worker afterwards", async () => {
    let createdCount = 0;

    class CrashingThenHealthyWorker {
      onmessage: ((e: MessageEvent) => void) | null = null;
      onmessageerror: (() => void) | null = null;
      onerror: (() => void) | null = null;
      private id: number;
      terminated = false;
      constructor() {
        createdCount += 1;
        this.id = createdCount;
      }
      postMessage(req: { id: number }) {
        queueMicrotask(() => {
          if (this.id === 1) {
            this.onerror?.();
          } else {
            this.onmessage?.({
              data: {
                id: req.id,
                ok: true,
                result: { ok: false, needsMapping: false, error: "RECOVERED" },
              },
            } as MessageEvent);
          }
        });
      }
      terminate() {
        this.terminated = true;
      }
    }

    vi.stubGlobal("Worker", CrashingThenHealthyWorker);
    const { parseConsumptionBytesAsync } = await import("../../src/lib/parsers/parse-async");
    const bytes = strToU8("Fra_dato;Mængde;Måleenhed\n01-01-2025 00:00;1,5;kWh\n");

    await expect(parseConsumptionBytesAsync(bytes, "crash.csv", "DK1")).rejects.toThrow(/Baggrundstråden/);
    expect(createdCount).toBe(1);

    const next = await parseConsumptionBytesAsync(bytes, "ok.csv", "DK1");
    expect(createdCount).toBe(2);
    expect(next.ok).toBe(false);
    if (!next.ok) {
      expect(next.needsMapping).toBe(false);
      if (!next.needsMapping) {
        expect(next.error).toBe("RECOVERED");
      }
    }
  });

  it("rejects on timeout and onmessageerror and supports AbortSignal cancellation", async () => {
    let terminated = 0;

    class HangingWorker {
      onmessage: ((e: MessageEvent) => void) | null = null;
      onmessageerror: (() => void) | null = null;
      onerror: (() => void) | null = null;
      postMessage() {}
      terminate() {
        terminated += 1;
      }
    }

    vi.stubGlobal("Worker", HangingWorker);
    const { parseConsumptionBytesAsync } = await import("../../src/lib/parsers/parse-async");
    const bytes = strToU8("Fra_dato;Mængde;Måleenhed\n01-01-2025 00:00;1,5;kWh\n");

    const controller = new AbortController();
    const abortedPromise = parseConsumptionBytesAsync(bytes, "abort.csv", "DK1", undefined, {
      signal: controller.signal,
    });
    controller.abort();
    await expect(abortedPromise).rejects.toMatchObject({ name: "AbortError" });
    expect(terminated).toBe(1);

    await expect(
      parseConsumptionBytesAsync(bytes, "slow.csv", "DK1", undefined, { timeoutMs: 25 }),
    ).rejects.toThrow(/for lang tid/i);
    expect(terminated).toBe(2);
  });
});

describe("corrupt binary, encoding, and CSV/XLSX edge cases", () => {
  it("rejects corrupt binary files immediately instead of opening manual column mapper", () => {
    const corrupt = new Uint8Array([
      0x00, 0xff, 0xfe, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02, 0x03,
      0x04, 0x05, 0x06,
    ]);
    const res = parseConsumptionBytes(corrupt, "corrupt.csv", "DK1");
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.needsMapping).toBe(false);
      if (!res.needsMapping) {
        expect(res.error).toMatch(/binær|beskadiget/i);
      }
    }
  });

  it("keeps valid UTF-8 files containing literal U+FFFD intact instead of re-decoding as Windows-1252", () => {
    const original = "Adresse;Østervej 1 \uFFFD Aarhus\nFra_dato;Mængde;Måleenhed\n01-01-2025 00:00;1,5;kWh\n";
    const bytes = strToU8(original);
    expect(decodeTextBytes(bytes)).toBe(original);
    const res = parseConsumptionBytes(bytes, "utf8_fffd.csv", "DK1");
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.dataset.points.map((p) => p.kwh)).toEqual([1.5]);
  });

  it("handles mixed Wh/kWh/MWh columns accurately both early and past row 3,000", () => {
    // Case 1.2: 60 Wh rows + 1 kWh + 1 MWh
    const earlyLines = ["Fra_dato;Mængde;Måleenhed"];
    const baseUtc = Date.UTC(2025, 0, 1, 0, 0, 0);
    for (let i = 0; i < 60; i++) {
      const iso = new Date(baseUtc + i * 3_600_000).toISOString();
      earlyLines.push(`${iso};${i % 2 === 0 ? "1.234" : "850"};Wh`);
    }
    earlyLines.push(`${new Date(baseUtc + 60 * 3_600_000).toISOString()};1.234;kWh`);
    earlyLines.push(`${new Date(baseUtc + 61 * 3_600_000).toISOString()};0.002;MWh`);

    const earlyRes = parseConsumptionText(earlyLines.join("\n"), "mixed_early.csv", "DK1");
    expect(earlyRes.ok).toBe(true);
    if (!earlyRes.ok) return;
    expect(earlyRes.dataset.points[0].kwh).toBeCloseTo(1.234, 6);
    expect(earlyRes.dataset.points[1].kwh).toBeCloseTo(0.85, 6);
    expect(earlyRes.dataset.points[60].kwh).toBeCloseTo(1.234, 6);
    expect(earlyRes.dataset.points[61].kwh).toBeCloseTo(2.0, 6);

    // Case E1: 3,005 Wh rows followed by 1.234 kWh past row 3,000
    const lateLines = ["Fra_dato;Mængde;Måleenhed"];
    for (let i = 0; i < 3005; i++) {
      const iso = new Date(baseUtc + i * 3_600_000).toISOString();
      lateLines.push(`${iso};${i % 2 === 0 ? "1.234" : "850"};Wh`);
    }
    lateLines.push(`${new Date(baseUtc + 3005 * 3_600_000).toISOString()};1.234;kWh`);

    const lateRes = parseConsumptionText(lateLines.join("\n"), "mixed_late.csv", "DK1");
    expect(lateRes.ok).toBe(true);
    if (!lateRes.ok) return;
    expect(lateRes.dataset.points[0].kwh).toBeCloseTo(1.234, 6);
    expect(lateRes.dataset.points[3005].kwh).toBeCloseTo(1.234, 6);
  });

  it("detects sort order per stream so multi-MP ascending and footer files preserve DST fall-back 02:00", () => {
    const multiCsv = [
      "MålepunktsID;Fra_dato;Mængde;Måleenhed",
      "MP1;26-10-2025 01:00:00;1,0;kWh",
      "MP1;26-10-2025 02:00:00;1,1;kWh",
      "MP1;26-10-2025 02:00:00;1,2;kWh",
      "MP1;26-10-2025 03:00:00;1,3;kWh",
      "MP2;26-10-2024 01:00:00;0,5;kWh",
      "MP2;26-10-2024 02:00:00;0,6;kWh",
    ].join("\n");
    const mp1Only = parseConsumptionText(multiCsv, "multi_asc.csv", "DK1", { meteringPointId: "MP1" });
    expect(mp1Only.ok).toBe(true);
    if (!mp1Only.ok) return;
    expect(mp1Only.dataset.points).toHaveLength(4);
    expect(mp1Only.dataset.points.map((p) => p.kwh)).toEqual([1.0, 1.1, 1.2, 1.3]);

    const footerCsv = [
      "Fra_dato;Mængde;Måleenhed",
      "26-10-2025 01:00:00;1,0;kWh",
      "26-10-2025 02:00:00;1,1;kWh",
      "26-10-2025 02:00:00;1,2;kWh",
      "26-10-2025 03:00:00;1,3;kWh",
      "01-01-2025 00:00:00;0,4;kWh",
    ].join("\n");
    const footerRes = parseConsumptionText(footerCsv, "footer.csv", "DK1");
    expect(footerRes.ok).toBe(true);
    if (!footerRes.ok) return;
    expect(footerRes.dataset.points).toHaveLength(5);
  });

  it("falls back to CSV when non-.json file starts with [Eksport 2025]", () => {
    const csv = "[Eksport 2025]\nFra_dato;Mængde;Måleenhed\n01-01-2025 00:00;1,5;kWh\n";
    const res = parseConsumptionBytes(strToU8(csv), "eksport.csv", "DK1");
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.dataset.points.map((p) => p.kwh)).toEqual([1.5]);
  });

  it("uses productionCol's own header unit and advances stream clock on skipped Produktion DST row", () => {
    const prodUnitCsv = [
      "Fra_dato;Forbrug (Wh);Produktion (kWh)",
      "01-01-2025 00:00;500;2,5",
      "01-01-2025 01:00;750;0",
    ].join("\n");
    const prodRes = parseConsumptionText(prodUnitCsv, "prod_unit.csv", "DK1");
    expect(prodRes.ok).toBe(true);
    if (!prodRes.ok) return;
    expect(prodRes.dataset.points.map((p) => p.kwh)).toEqual([0.5, 0.75]);
    expect(prodRes.dataset.quality.productionKwhExcluded).toBeCloseTo(2.5, 6);

    const skippedDstCsv = [
      "Fra_dato;Mængde;Måleenhed;Type",
      "26-10-2025 01:00:00;1,0;kWh;Forbrug",
      "26-10-2025 02:00:00;0,9;kWh;Produktion",
      "26-10-2025 02:00:00;1,2;kWh;Forbrug",
      "26-10-2025 03:00:00;1,3;kWh;Forbrug",
    ].join("\n");
    const dstRes = parseConsumptionText(skippedDstCsv, "dst_prod.csv", "DK1");
    expect(dstRes.ok).toBe(true);
    if (!dstRes.ok) return;
    expect(dstRes.dataset.points.map((p) => p.utcMs)).toEqual([
      Date.UTC(2025, 9, 25, 23, 0, 0),
      Date.UTC(2025, 9, 26, 1, 0, 0), // 02:00 CET (not CEST!)
      Date.UTC(2025, 9, 26, 2, 0, 0),
    ]);
  });

  it("uses Danish grammar, pluralization, quotes, and accents in parser error/notice messages", () => {
    const emptyMapped = applyColumnMapping({
      text: "   ",
      filename: "empty.csv",
      delimiter: ";",
      mapping: { dateCol: 0, valueCol: 1, unit: "kwh", timezone: "dk" },
      priceArea: "DK1",
    });
    expect(emptyMapped.ok).toBe(false);
    if (!emptyMapped.ok && !emptyMapped.needsMapping) {
      expect(emptyMapped.error).toBe("Intet filindhold tilgængeligt for kolonne-kobling.");
    }

    const oneSpring = [
      "Fra_dato;Mængde;Måleenhed",
      "30-03-2025 01:00:00;0,5;kWh",
      "30-03-2025 02:00:00;9,9;kWh",
      "30-03-2025 03:00:00;0,6;kWh",
    ].join("\n");
    const res = parseConsumptionText(oneSpring, "one_spring.csv", "DK1");
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.dataset.quality.notices?.[0]).toContain("1\u00a0række med et klokkeslæt");
    expect(res.dataset.quality.notices?.[0]).not.toContain("række(r)");
  });

  it("respects explicit unitCol: -1 override in manual column mapping", () => {
    const csv = [
      "Dato;Forbrug;Enhed",
      "01-01-2025 00:00;500;Wh",
      "01-01-2025 01:00;250;Wh",
    ].join("\n");
    const res = applyColumnMapping({
      text: csv,
      filename: "override_unit.csv",
      delimiter: ";",
      priceArea: "DK1",
      mapping: {
        dateCol: 0,
        valueCol: 1,
        unitCol: -1,
        unit: "kwh",
        timezone: "dk",
      },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.dataset.points.map((p) => p.kwh)).toEqual([500, 250]);
  });
});

describe("row-postprocess, header-detect, numbers-dates, parse-shared", () => {
  it("differences short HA cumulative meter with 1 reset + 1 glitch instead of returning 101,225 kWh", () => {
    const csv = [
      "entity_id,state,last_changed",
      "sensor.el,100.0,2025-01-01T00:00:00Z",
      "sensor.el,101.5,2025-01-01T01:00:00Z",
      "sensor.el,103.0,2025-01-01T02:00:00Z",
      "sensor.el,104.5,2025-01-01T03:00:00Z",
      "sensor.el,106.0,2025-01-01T04:00:00Z",
      "sensor.el,107.5,2025-01-01T05:00:00Z",
      "sensor.el,109.0,2025-01-01T06:00:00Z",
      "sensor.el,110.5,2025-01-01T07:00:00Z",
      "sensor.el,112.0,2025-01-01T08:00:00Z",
      "sensor.el,unavailable,2025-01-01T09:00:00Z",
      "sensor.el,12.5,2025-01-01T10:00:00Z",
      "sensor.el,14.0,2025-01-01T11:00:00Z",
      "sensor.el,99999.0,2025-01-01T12:00:00Z",
      "sensor.el,15.5,2025-01-01T13:00:00Z",
      "sensor.el,17.0,2025-01-01T14:00:00Z",
      "sensor.el,unknown,2025-01-01T15:00:00Z",
    ].join("\n");
    const res = parseConsumptionText(csv, "ha_glitch_reset.csv", "DK1");
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const total = res.dataset.points.reduce((acc, p) => acc + p.kwh, 0);
    expect(total).toBeCloseTo(16.5, 4);
    expect((res.dataset.quality.notices ?? []).join(" ")).toMatch(/tæller|målerstand/i);
  });

  it("shifts mixed hourly/15-min end-interval rows by local step and keeps 72h outage span", () => {
    const start = Date.UTC(2025, 0, 1, 0, 0, 0);
    const mixedPoints = [
      { utcMs: start + 1 * 3_600_000, kwh: 1 },
      { utcMs: start + 2 * 3_600_000, kwh: 1 },
      { utcMs: start + 3 * 3_600_000, kwh: 1 },
      { utcMs: start + 3 * 3_600_000 + 15 * 60_000, kwh: 0.25 },
      { utcMs: start + 3 * 3_600_000 + 30 * 60_000, kwh: 0.25 },
    ];
    const shifted = shiftEndToStart(mixedPoints);
    expect(shifted.map((p) => p.utcMs)).toEqual([
      start,
      start + 1 * 3_600_000,
      start + 2 * 3_600_000,
      start + 3 * 3_600_000,
      start + 3 * 3_600_000 + 15 * 60_000,
    ]);

    const outage = differenceCumulative(
      [
        { utcMs: start, kwh: 100 },
        { utcMs: start + 1 * 3_600_000, kwh: 100.5 },
        { utcMs: start + 2 * 3_600_000, kwh: 101.0 },
        { utcMs: start + 74 * 3_600_000, kwh: 137.0 },
      ],
      "span",
    );
    const outageTotal = outage.points.reduce((acc, p) => acc + p.kwh, 0);
    expect(outageTotal).toBeCloseTo(37.0, 4);
    expect(outage.glitches).toBe(0);
  });

  it("keeps end-interval shift cadence-accurate across missing gaps and mixed transitions", () => {
    const base = Date.UTC(2025, 0, 1, 9, 0, 0);
    const H = 3_600_000;
    const M = 60_000;

    // 1. Hourly end-interval series with a 1-hour missing gap (10:00, 11:00, 13:00, 14:00 UTC)
    const hourlyGapped = shiftEndToStart([
      { utcMs: base + 1 * H, kwh: 1 },
      { utcMs: base + 2 * H, kwh: 2 },
      { utcMs: base + 4 * H, kwh: 3 },
      { utcMs: base + 5 * H, kwh: 4 },
    ]);
    expect(hourlyGapped.map((p) => p.utcMs)).toEqual([
      base + 0 * H,
      base + 1 * H,
      base + 3 * H,
      base + 4 * H,
    ]);

    // 2. 15-min end-interval series with 15m (30m delta), 30m (45m delta), and 45m (60m delta) gaps
    const q15Gapped = shiftEndToStart([
      { utcMs: base + 15 * M, kwh: 1 },
      { utcMs: base + 30 * M, kwh: 2 },
      { utcMs: base + 60 * M, kwh: 3 },
      { utcMs: base + 75 * M, kwh: 4 },
      { utcMs: base + 120 * M, kwh: 5 },
      { utcMs: base + 135 * M, kwh: 6 },
      { utcMs: base + 195 * M, kwh: 7 },
      { utcMs: base + 210 * M, kwh: 8 },
    ]);
    expect(q15Gapped.map((p) => p.utcMs)).toEqual([
      base + 0 * M,
      base + 15 * M,
      base + 45 * M,
      base + 60 * M,
      base + 105 * M,
      base + 120 * M,
      base + 180 * M,
      base + 195 * M,
    ]);

    // 3. 15-min boundary gaps (immediately after row 0 and immediately before last row)
    const boundaryFirst = shiftEndToStart([
      { utcMs: base + 15 * M, kwh: 1 },
      { utcMs: base + 45 * M, kwh: 2 },
      { utcMs: base + 60 * M, kwh: 3 },
      { utcMs: base + 75 * M, kwh: 4 },
    ]);
    expect(boundaryFirst.map((p) => p.utcMs)).toEqual([
      base + 0 * M,
      base + 30 * M,
      base + 45 * M,
      base + 60 * M,
    ]);

    const boundaryLast = shiftEndToStart([
      { utcMs: base + 15 * M, kwh: 1 },
      { utcMs: base + 30 * M, kwh: 2 },
      { utcMs: base + 45 * M, kwh: 3 },
      { utcMs: base + 75 * M, kwh: 4 },
    ]);
    expect(boundaryLast.map((p) => p.utcMs)).toEqual([
      base + 0 * M,
      base + 15 * M,
      base + 30 * M,
      base + 60 * M,
    ]);

    // 4. Mixed majority-15-min file (detectStepMs === 15m) still shifts hourly rows by 60m
    const mixedMajority15 = shiftEndToStart([
      { utcMs: base + 1 * H, kwh: 1 },
      { utcMs: base + 2 * H, kwh: 2 },
      { utcMs: base + 3 * H, kwh: 3 },
      { utcMs: base + 3 * H + 15 * M, kwh: 0.25 },
      { utcMs: base + 3 * H + 30 * M, kwh: 0.25 },
      { utcMs: base + 3 * H + 45 * M, kwh: 0.25 },
      { utcMs: base + 4 * H, kwh: 0.25 },
      { utcMs: base + 4 * H + 15 * M, kwh: 0.25 },
      { utcMs: base + 4 * H + 30 * M, kwh: 0.25 },
    ]);
    expect(mixedMajority15.map((p) => p.utcMs)).toEqual([
      base + 0 * H,
      base + 1 * H,
      base + 2 * H,
      base + 3 * H,
      base + 3 * H + 15 * M,
      base + 3 * H + 30 * M,
      base + 3 * H + 45 * M,
      base + 4 * H,
      base + 4 * H + 15 * M,
    ]);

    // 5. End-to-end Danish "Til dato" CSV with a 1-hour gap (missing 11:00–12:00)
    const csv = [
      "Til dato;Forbrug (kWh)",
      "01-01-2025 10:00;1,0",
      "01-01-2025 11:00;2,0",
      "01-01-2025 13:00;3,0",
      "01-01-2025 14:00;4,0",
    ].join("\n");
    const parsed = parseConsumptionText(csv, "til_dato_gap.csv", "DK1");
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    // 01-01-2025 13:00 CET (12:00 UTC) covers 12:00–13:00 CET -> start 12:00 CET (11:00 UTC)
    expect(parsed.dataset.points.map((p) => p.utcMs)).toEqual([
      Date.UTC(2025, 0, 1, 8, 0, 0),
      Date.UTC(2025, 0, 1, 9, 0, 0),
      Date.UTC(2025, 0, 1, 11, 0, 0),
      Date.UTC(2025, 0, 1, 12, 0, 0),
    ]);
    expect(parsed.dataset.quality.gapCount).toBe(1);
  });

  it("keeps 'Til dato' paired with 'Tidsinterval' and scores HA 'sum' above 'mean'", () => {
    const endRange = analyzeHeader([
      ["Til dato", "Tidsinterval", "Forbrug (kWh)"],
      ["01-01-2025", "00:00 - 01:00", "1,5"],
    ]);
    expect(endRange.dateCol).toBe(0);
    expect(endRange.timeCol).toBe(1);
    expect(endRange.dateIsEnd).toBe(true);

    const haLts = analyzeHeader([
      ["statistic_id", "unit", "start", "mean", "sum"],
      ["sensor.el", "kWh", "2025-01-01T00:00:00Z", "1.0", "100.0"],
    ]);
    expect(haLts.valueCol).toBe(4);
    expect(haLts.cumulativeHint).toBe(true);
  });

  it("fixes Excel timeRaw='1', 0.9999999 rounding, scientific notation, Danish offset, and 1e999", () => {
    expect(parseExcelTimeFraction("0.9999999")).toEqual({ hour: 0, minute: 0, second: 0, dayCarry: 1 });
    expect(parseExcelTimeFraction("1")).toEqual({ hour: 0, minute: 0, second: 0, dayCarry: 1 });
    expect(parseExcelTimeFraction("4.1666666666666664E-2")).toEqual({
      hour: 1,
      minute: 0,
      second: 0,
      dayCarry: 0,
    });
    // 45658 = 2025-01-01, timeRaw="1" (24:00) -> 2025-01-02 00:00 CET = 2025-01-01T23:00Z
    expect(parseFlexibleTimestamp("45658", { timeRaw: "1" })).toBe(Date.UTC(2025, 0, 1, 23, 0, 0));
    expect(parseFlexibleTimestamp("45658", { timeRaw: "0.9999999" })).toBe(
      Date.UTC(2025, 0, 1, 23, 0, 0),
    );
    // 4.56580416666667E+4 = 2025-01-01 01:00 CET = 2025-01-01T00:00Z
    expect(parseFlexibleTimestamp("4.56580416666667E+4")).toBe(Date.UTC(2025, 0, 1, 0, 0, 0));
    // Text date with hour "1" stays 01:00 CET = 00:00Z
    expect(parseFlexibleTimestamp("01-01-2025", { timeRaw: "1" })).toBe(
      Date.UTC(2025, 0, 1, 0, 0, 0),
    );
    // Explicit offset on Danish date
    expect(parseFlexibleTimestamp("26-10-2025 02:00+01:00")).toBe(Date.UTC(2025, 9, 26, 1, 0, 0));
    // Overflow scientific notation must return NaN (never Infinity)
    expect(parseDanishNumber("1e999")).toBeNaN();
  });

  it("does not drop consumption entities matching 'office18' or 'grid_after_solar'", () => {
    expect(isProductionMarker("sensor.office18_energy_kwh")).toBe(false);
    expect(isProductionMarker("sensor.house_grid_after_solar_kwh")).toBe(false);
    expect(isProductionMarker("sensor.e18_energy")).toBe(true);
    expect(isProductionMarker("sensor.solar_production_kwh")).toBe(true);
    expect(isProductionMarker("sensor.solar_kwh")).toBe(true);
  });
});

describe("json-parser fixes", () => {
  it("handles deeply nested JSON without stack overflow and prefers measurements over tags", () => {
    const deepJson = `${'{"a":'.repeat(15_000)}1${"}".repeat(15_000)}`;
    const deepRes = parseJsonConsumption(deepJson, "deep.json", "DK1");
    expect(deepRes.ok).toBe(false);

    const taggedJson = JSON.stringify({
      tags: ["house", "main"],
      measurements: [
        ["2025-01-01T00:00:00Z", "500 Wh"],
        ["2025-01-01T01:00:00Z", "750 Wh"],
      ],
    });
    const taggedRes = parseJsonConsumption(taggedJson, "tagged.json", "DK1");
    expect(taggedRes.ok).toBe(true);
    if (!taggedRes.ok) return;
    expect(taggedRes.dataset.points.map((p) => p.kwh)).toEqual([0.5, 0.75]);
  });

  it("preserves fall-back DST 02:00, drops spring-forward 02:00, skips state:null for sum, and differences un-identified cumulative state", () => {
    const fallbackJson = JSON.stringify([
      { timestamp: "2025-10-26 01:00:00", kwh: 0.5 },
      { timestamp: "2025-10-26 02:00:00", kwh: 1.0 },
      { timestamp: "2025-10-26 02:00:00", kwh: 2.0 },
      { timestamp: "2025-10-26 03:00:00", kwh: 2.5 },
    ]);
    const fbRes = parseJsonConsumption(fallbackJson, "fb.json", "DK1");
    expect(fbRes.ok).toBe(true);
    if (!fbRes.ok) return;
    expect(fbRes.dataset.points.map((p) => p.kwh)).toEqual([0.5, 1.0, 2.0, 2.5]);

    const springJson = JSON.stringify([
      { timestamp: "2025-03-30 01:00:00", kwh: 0.5 },
      { timestamp: "2025-03-30 02:00:00", kwh: 9.99 },
      { timestamp: "2025-03-30 03:00:00", kwh: 0.6 },
    ]);
    const spRes = parseJsonConsumption(springJson, "sp.json", "DK1");
    expect(spRes.ok).toBe(true);
    if (!spRes.ok) return;
    expect(spRes.dataset.points.map((p) => p.kwh)).toEqual([0.5, 0.6]);

    const nullStateJson = JSON.stringify([
      { statistic_id: "sensor.el", start: "2025-01-01T00:00:00Z", state: null, sum: 100.0 },
      { statistic_id: "sensor.el", start: "2025-01-01T01:00:00Z", state: null, sum: 101.5 },
      { statistic_id: "sensor.el", start: "2025-01-01T02:00:00Z", state: null, sum: 103.0 },
    ]);
    const nsRes = parseJsonConsumption(nullStateJson, "lts.json", "DK1");
    expect(nsRes.ok).toBe(true);
    if (!nsRes.ok) return;
    expect(nsRes.dataset.meteringPointId).toBe("sensor.el");
    expect(nsRes.dataset.points.map((p) => p.kwh)).toEqual([1.5, 1.5]);

    const noIdCum = JSON.stringify(
      Array.from({ length: 15 }, (_, i) => ({
        state: (500 + i * 1.5).toFixed(1),
        last_changed: new Date(Date.UTC(2025, 0, 1, i)).toISOString(),
      })),
    );
    const cumRes = parseJsonConsumption(noIdCum, "no_id.json", "DK1");
    expect(cumRes.ok).toBe(true);
    if (!cumRes.ok) return;
    const total = cumRes.dataset.points.reduce((a, p) => a + p.kwh, 0);
    expect(total).toBeCloseTo(21.0, 4);
  });
});

describe("normalize mixed hourly + 15-min and 5-min coverage", () => {
  it("reports missing month in mixed hourly + 15-min Eloverblik file instead of masking as 100%", () => {
    const pts: Array<{ utcMs: number; kwh: number }> = [];
    // Hourly: 2024-01-01 to 2025-10-01
    const hourlyEnd = Date.UTC(2025, 9, 1, 0, 0, 0);
    for (let t = Date.UTC(2024, 0, 1, 0, 0, 0); t < hourlyEnd; t += 3_600_000) {
      pts.push({ utcMs: t, kwh: 0.5 });
    }
    // 15-min: 2025-10-01 to 2026-12-20, deleting all of Nov 2026 (30 days)
    const novStart = Date.UTC(2026, 10, 1, 0, 0, 0);
    const novEnd = Date.UTC(2026, 11, 1, 0, 0, 0);
    const end = Date.UTC(2026, 11, 20, 0, 0, 0);
    for (let t = hourlyEnd; t <= end; t += 15 * 60_000) {
      if (t >= novStart && t < novEnd) continue;
      pts.push({ utcMs: t, kwh: 0.12 });
    }

    const ds = normalizeConsumptionPoints(pts, {
      id: "mixed-3y",
      label: "Mixed 3y",
      source: "upload",
      priceArea: "DK1",
    });
    expect(ds.quality.resolution).toBe("mixed");
    expect(ds.quality.coveragePct).toBeLessThan(98);
    expect(ds.quality.gapCount).toBeGreaterThanOrEqual(2800);
    expect(ds.quality.warning).toContain("manglende intervaller");
  });

  it("reports true coverage (~54.5%) and mixed resolution for 5-min HA readings with 5-day gap", () => {
    const pts: Array<{ utcMs: number; kwh: number }> = [];
    const base = Date.UTC(2025, 0, 1, 0, 0, 0);
    const fiveMin = 5 * 60_000;
    // 5 days present, 5 days missing, 1 day present
    for (let day = 0; day < 11; day++) {
      if (day >= 5 && day < 10) continue;
      for (let i = 0; i < 288; i++) {
        pts.push({ utcMs: base + (day * 288 + i) * fiveMin, kwh: 0.05 });
      }
    }

    const ds = normalizeConsumptionPoints(pts, {
      id: "ha-5m",
      label: "HA 5m",
      source: "upload",
      priceArea: "DK1",
    });
    expect(ds.quality.resolution).toBe("mixed");
    expect(ds.quality.coveragePct).toBeCloseTo(54.5, 1);
    expect(ds.quality.gapCount).toBeGreaterThanOrEqual(1439);
  });
});
