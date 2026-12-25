import { strToU8, zipSync } from "fflate";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseConsumptionBytes } from "../../src/lib/parsers/csv-xlsx";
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
      if (
        match &&
        i >= 30 &&
        tampered[i - 30] === 0x50 &&
        tampered[i - 29] === 0x4b &&
        tampered[i - 28] === 0x03 &&
        tampered[i - 27] === 0x04
      ) {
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
