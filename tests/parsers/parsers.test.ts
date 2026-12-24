import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import {
  applyColumnMapping,
  parseConsumptionFile,
  parseConsumptionText,
} from "../../src/lib/parsers/csv-xlsx";
import { normalizeConsumptionPoints } from "../../src/lib/parsers/normalize";
import {
  dkLocalToUtcMs,
  parseDanishNumber,
  parseFlexibleTimestamp,
} from "../../src/lib/parsers/numbers-dates";

function buildXlsxFile(params: {
  sheets: Array<{
    name: string;
    rows: Array<Array<{ value: string | number; type?: "s" | "inlineStr" | "n" }>>;
  }>;
  filename?: string;
}): File {
  const sharedStrings: string[] = [];
  const sharedIndex = new Map<string, number>();

  const getSharedIdx = (text: string): number => {
    const existing = sharedIndex.get(text);
    if (existing !== undefined) return existing;
    const idx = sharedStrings.length;
    sharedStrings.push(text);
    sharedIndex.set(text, idx);
    return idx;
  };

  const colLetter = (colIdx: number): string => {
    let n = colIdx + 1;
    let out = "";
    while (n > 0) {
      const rem = (n - 1) % 26;
      out = String.fromCharCode(65 + rem) + out;
      n = Math.floor((n - 1) / 26);
    }
    return out;
  };

  const escapeXml = (s: string): string =>
    s
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");

  const zipFiles: Record<string, Uint8Array> = {};

  const sheetEntriesXml = params.sheets
    .map(
      (sheet, idx) =>
        `<sheet name="${escapeXml(sheet.name)}" sheetId="${idx + 1}" r:id="rId${idx + 1}"/>`,
    )
    .join("");

  const relEntriesXml = params.sheets
    .map(
      (_sheet, idx) =>
        `<Relationship Id="rId${idx + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${idx + 1}.xml"/>`,
    )
    .join("");

  params.sheets.forEach((sheet, sheetIdx) => {
    const rowsXml = sheet.rows
      .map((row, rIdx) => {
        const cellsXml = row
          .map((cell, cIdx) => {
            const ref = `${colLetter(cIdx)}${rIdx + 1}`;
            const kind = cell.type ?? (typeof cell.value === "number" ? "n" : "s");
            if (kind === "n") {
              return `<c r="${ref}"><v>${cell.value}</v></c>`;
            }
            if (kind === "inlineStr") {
              return `<c r="${ref}" t="inlineStr"><is><t>${escapeXml(String(cell.value))}</t></is></c>`;
            }
            const idx = getSharedIdx(String(cell.value));
            return `<c r="${ref}" t="s"><v>${idx}</v></c>`;
          })
          .join("");
        return `<row r="${rIdx + 1}">${cellsXml}</row>`;
      })
      .join("");

    zipFiles[`xl/worksheets/sheet${sheetIdx + 1}.xml`] = strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowsXml}</sheetData></worksheet>`,
    );
  });

  const siXml = sharedStrings
    .map((s) => `<si><t>${escapeXml(s)}</t></si>`)
    .join("");

  zipFiles["[Content_Types].xml"] = strToU8(
    `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>`,
  );
  zipFiles["xl/workbook.xml"] = strToU8(
    `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheetEntriesXml}</sheets></workbook>`,
  );
  zipFiles["xl/_rels/workbook.xml.rels"] = strToU8(
    `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relEntriesXml}</Relationships>`,
  );
  zipFiles["xl/sharedStrings.xml"] = strToU8(
    `<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${siXml}</sst>`,
  );

  const zipped = zipSync(zipFiles);
  const copy = new Uint8Array(zipped.byteLength);
  copy.set(zipped);
  return new File([copy.buffer], params.filename ?? "forbrug.xlsx", {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
}

describe("numbers-dates", () => {
  it("parses Danish and English numbers with whitespace, NBSP, units, and unicode minus", () => {
    expect(parseDanishNumber("1.234,56")).toBeCloseTo(1234.56, 6);
    expect(parseDanishNumber("1,234.56")).toBeCloseTo(1234.56, 6);
    expect(parseDanishNumber("0,45")).toBeCloseTo(0.45, 6);
    expect(parseDanishNumber("0.45")).toBeCloseTo(0.45, 6);
    expect(parseDanishNumber("1\u00A0234,5\u00A0kWh")).toBeCloseTo(1234.5, 6);
    expect(parseDanishNumber("2,5 MWh")).toBeCloseTo(2.5, 6);
    expect(parseDanishNumber("750 Wh")).toBeCloseTo(750, 6);
    expect(parseDanishNumber("−12,34")).toBeCloseTo(-12.34, 6);
    expect(parseDanishNumber(undefined)).toBeNaN();
    expect(parseDanishNumber("ikke-et-tal")).toBeNaN();
  });

  it("converts Copenhagen DST spring-forward and fall-back timestamps accurately", () => {
    // Winter (CET = UTC+1)
    expect(dkLocalToUtcMs(2025, 1, 1, 0, 0)).toBe(Date.UTC(2024, 11, 31, 23, 0, 0));
    // Summer (CEST = UTC+2)
    expect(dkLocalToUtcMs(2025, 7, 1, 12, 0)).toBe(Date.UTC(2025, 6, 1, 10, 0, 0));

    // Spring-forward 2025-03-30: 01:00 CET -> 00:00Z, 03:00 CEST -> 01:00Z
    expect(dkLocalToUtcMs(2025, 3, 30, 1, 0)).toBe(Date.UTC(2025, 2, 30, 0, 0, 0));
    expect(dkLocalToUtcMs(2025, 3, 30, 3, 0)).toBe(Date.UTC(2025, 2, 30, 1, 0, 0));
    expect(dkLocalToUtcMs(2025, 3, 30, 4, 0)).toBe(Date.UTC(2025, 2, 30, 2, 0, 0));

    // Non-existent 02:00 on spring-forward lands cleanly at the jump instant (01:00Z)
    expect(dkLocalToUtcMs(2025, 3, 30, 2, 0)).toBe(Date.UTC(2025, 2, 30, 1, 0, 0));

    // Fall-back 2025-10-26: 01:00 CEST -> 23:00Z (Oct 25), 02:00 first (CEST) -> 00:00Z, 03:00 CET -> 02:00Z
    expect(dkLocalToUtcMs(2025, 10, 26, 1, 0)).toBe(Date.UTC(2025, 9, 25, 23, 0, 0));
    expect(dkLocalToUtcMs(2025, 10, 26, 2, 0)).toBe(Date.UTC(2025, 9, 26, 0, 0, 0));
    expect(dkLocalToUtcMs(2025, 10, 26, 3, 0)).toBe(Date.UTC(2025, 9, 26, 2, 0, 0));
  });

  it("parses flexible Eloverblik, ISO, Excel serial, date+time, and date-only timestamps", () => {
    expect(parseFlexibleTimestamp("01-01-2025 00:00:00")).toBe(Date.UTC(2024, 11, 31, 23, 0, 0));
    expect(parseFlexibleTimestamp("01-01-2025 00:00 - 01:00")).toBe(Date.UTC(2024, 11, 31, 23, 0, 0));
    expect(parseFlexibleTimestamp("01-01-2025 00:00 - 01:00", { isEndInterval: true })).toBe(
      Date.UTC(2025, 0, 1, 0, 0, 0),
    );
    expect(parseFlexibleTimestamp("01.01.2025 00:00")).toBe(Date.UTC(2024, 11, 31, 23, 0, 0));
    expect(parseFlexibleTimestamp("2025-01-01T00:00:00Z")).toBe(Date.UTC(2025, 0, 1, 0, 0, 0));
    expect(parseFlexibleTimestamp("2025-01-01T01:00:00+01:00")).toBe(Date.UTC(2025, 0, 1, 0, 0, 0));
    expect(parseFlexibleTimestamp("2025-01-01 00:00")).toBe(Date.UTC(2024, 11, 31, 23, 0, 0));
    // Excel serial 45658.041667 = 2025-01-01 01:00 Danish local time (CET = UTC+1) -> 00:00Z.
    expect(parseFlexibleTimestamp("45658.041667")).toBe(Date.UTC(2025, 0, 1, 0, 0, 0));
    expect(parseFlexibleTimestamp("2025-01-01", { timeRaw: "14:00 - 15:00" })).toBe(
      Date.UTC(2025, 0, 1, 13, 0, 0),
    );
    expect(parseFlexibleTimestamp("2025-01-01", { timezone: "utc" })).toBe(
      Date.UTC(2025, 0, 1, 0, 0, 0),
    );
    expect(parseFlexibleTimestamp("ugyldig")).toBeNull();
  });
});

describe("normalizeConsumptionPoints", () => {
  it("deduplicates identical utcMs (keeping last), preserves distinct DST fall-back hours, sorts ascending, and clips to 3 years anchored on maxUtcMs", () => {
    const fallbackCest = Date.UTC(2025, 9, 26, 0, 0, 0); // 02:00 CEST
    const fallbackCet = Date.UTC(2025, 9, 26, 1, 0, 0); // 02:00 CET
    const fourYearsEarlier = Date.UTC(2021, 5, 1, 0, 0, 0);
    const twoYearsEarlier = Date.UTC(2023, 5, 1, 0, 0, 0);

    const ds = normalizeConsumptionPoints(
      [
        { utcMs: fallbackCet, kwh: 1.5 },
        { utcMs: fallbackCest, kwh: 1.0 },
        { utcMs: fallbackCest, kwh: 1.2 }, // duplicate -> keeps last (1.2)
        { utcMs: fourYearsEarlier, kwh: 9.9 }, // outside trailing 3y window from 2025-10-26
        { utcMs: twoYearsEarlier, kwh: 0.8 },
        { utcMs: Date.UTC(2025, 9, 26, 2, 0, 0), kwh: -0.4 }, // negative -> excluded
      ],
      {
        id: "test-1",
        label: "Test",
        source: "upload",
        priceArea: "DK1",
        productionKwhExcluded: 0.6,
      },
    );

    expect(ds.points.map((p) => p.utcMs)).toEqual([twoYearsEarlier, fallbackCest, fallbackCet]);
    expect(ds.points[1].kwh).toBe(1.2);
    expect(ds.points[2].kwh).toBe(1.5);
    expect(ds.quality.productionKwhExcluded).toBeCloseTo(1.0, 3);
    expect(ds.fromUtcMs).toBe(twoYearsEarlier);
    expect(ds.toUtcMs).toBe(fallbackCet);
  });

  it("keeps datasets older than 3 years from today by anchoring clip window on dataset maxUtcMs", () => {
    const start = Date.UTC(2019, 0, 1, 0, 0, 0);
    const points = Array.from({ length: 48 }, (_, i) => ({
      utcMs: start + i * 3_600_000,
      kwh: 0.5,
    }));

    const ds = normalizeConsumptionPoints(points, {
      id: "archive",
      label: "Archive 2019",
      source: "upload",
      priceArea: "DK2",
    });

    expect(ds.points.length).toBe(48);
    expect(ds.quality.coveragePct).toBe(100);
    expect(ds.quality.gapCount).toBe(0);
    expect(ds.quality.resolution).toBe("hour");
  });
});

describe("csv-xlsx parsers", () => {
  it("parses Danish Eloverblik CSV with semicolon delimiter, comma decimals, and excluded production rows", () => {
    const csv = [
      "\uFEFFFra_dato;Til_dato;Mængde;Måleenhed;Kvalitet;Type",
      "01-01-2025 00:00:00;01-01-2025 01:00:00;0,45;kWh;Målt;Forbrug",
      "01-01-2025 01:00:00;01-01-2025 02:00:00;0,62;kWh;Målt;Forbrug",
      "01-01-2025 01:00:00;01-01-2025 02:00:00;1,35;kWh;Målt;Produktion",
      "01-01-2025 02:00:00;01-01-2025 03:00:00;500;Wh;Målt;Forbrug",
      "01-01-2025 03:00:00;01-01-2025 04:00:00;0,002;MWh;Målt;Forbrug",
    ].join("\r\n");

    const res = parseConsumptionText(csv, "eloverblik_2025.csv", "DK1");
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.dataset.quality.totalPoints).toBe(4);
    expect(res.dataset.quality.productionKwhExcluded).toBeCloseTo(1.35, 3);
    expect(res.dataset.quality.resolution).toBe("hour");
    expect(res.dataset.quality.coveragePct).toBe(100);
    expect(res.dataset.points.map((p) => p.kwh)).toEqual([0.45, 0.62, 0.5, 2]);
  });

  it("preserves both 02:00 hours on Danish DST fall-back day from naive Eloverblik CSV", () => {
    const csv = [
      "Fra_dato;Til_dato;Mængde;Måleenhed",
      "26-10-2025 01:00:00;26-10-2025 02:00:00;0,40;kWh",
      "26-10-2025 02:00:00;26-10-2025 03:00:00;0,50;kWh",
      "26-10-2025 02:00:00;26-10-2025 03:00:00;0,55;kWh",
      "26-10-2025 03:00:00;26-10-2025 04:00:00;0,60;kWh",
    ].join("\n");

    const res = parseConsumptionText(csv, "dst_fallback.csv", "DK2");
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.dataset.points.length).toBe(4);
    expect(res.dataset.points.map((p) => p.utcMs)).toEqual([
      Date.UTC(2025, 9, 25, 23, 0, 0),
      Date.UTC(2025, 9, 26, 0, 0, 0),
      Date.UTC(2025, 9, 26, 1, 0, 0),
      Date.UTC(2025, 9, 26, 2, 0, 0),
    ]);
    expect(res.dataset.points.map((p) => p.kwh)).toEqual([0.4, 0.5, 0.55, 0.6]);
  });

  it("parses English Eloverblik CSV", () => {
    const csv = [
      "From date,To date,Quantity,Unit",
      "2025-05-01 00:00:00,2025-05-01 01:00:00,1.25,kWh",
      "2025-05-01 01:00:00,2025-05-01 02:00:00,0.95,kWh",
      "2025-05-01 02:00:00,2025-05-01 03:00:00,1.10,kWh",
    ].join("\n");

    const res = parseConsumptionText(csv, "eloverblik_en.csv", "DK2");
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.dataset.priceArea).toBe("DK2");
    expect(res.dataset.points.length).toBe(3);
    expect(res.dataset.points[0].utcMs).toBe(Date.UTC(2025, 3, 30, 22, 0, 0));
    expect(res.dataset.points[0].kwh).toBeCloseTo(1.25, 3);
  });

  it("parses a real zipped .xlsx workbook picking the richest sheet with shared strings and Excel serial dates", async () => {
    const file = buildXlsxFile({
      filename: "multi_sheet.xlsx",
      sheets: [
        {
          name: "Oversigt",
          rows: [
            [{ value: "Dato" }, { value: "Forbrug" }],
            [{ value: 45658 }, { value: 1.1 }],
          ],
        },
        {
          name: "Timedata",
          rows: [
            [{ value: "Fra_dato" }, { value: "Mængde" }, { value: "Måleenhed", type: "inlineStr" }],
            [{ value: 45658.0 }, { value: 0.42 }],
            [{ value: 45658.041667 }, { value: 0.58 }],
            [{ value: 45658.083333 }, { value: 0.73 }],
          ],
        },
      ],
    });

    const res = await parseConsumptionFile(file, "DK1");
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.dataset.points.length).toBe(3);
    // Excel serials represent Danish local wall-clock time (CET = UTC+1 in Jan).
    expect(res.dataset.points[0].utcMs).toBe(Date.UTC(2024, 11, 31, 23, 0, 0));
    expect(res.dataset.points[1].utcMs).toBe(Date.UTC(2025, 0, 1, 0, 0, 0));
    expect(res.dataset.points[2].utcMs).toBe(Date.UTC(2025, 0, 1, 1, 0, 0));
    expect(res.dataset.points.map((p) => p.kwh)).toEqual([0.42, 0.58, 0.73]);
  });

  it("strips preamble metadata lines and extracts metering point id and grid operator", () => {
    const csv = [
      "Kundenummer;998877",
      'Adresse;"Eksempelvej 1, 8000 Aarhus C"',
      "MålepunktsID;571313101234567890",
      "Netselskab;Konstant Net",
      "",
      "Dato;Klokkeslæt;Forbrug (kWh)",
      "02-02-2025;00:00 - 01:00;0,80",
      "02-02-2025;01:00 - 02:00;0,70",
      "02-02-2025;02:00 - 03:00;0,65",
    ].join("\n");

    const res = parseConsumptionText(csv, "norlys_export.csv", "DK1");
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.dataset.meteringPointId).toBe("571313101234567890");
    expect(res.dataset.gridOperatorName).toBe("Konstant Net");
    expect(res.dataset.points.length).toBe(3);
    expect(res.dataset.points[0].utcMs).toBe(Date.UTC(2025, 1, 1, 23, 0, 0));
  });

  it("parses Home Assistant CSV exports and skips unavailable/unknown states", () => {
    const csv = [
      "entity_id,state,last_changed",
      "sensor.house_energy_kwh,0.45,2025-03-01T00:00:00Z",
      "sensor.house_energy_kwh,unavailable,2025-03-01T01:00:00Z",
      "sensor.house_energy_kwh,0.52,2025-03-01T02:00:00Z",
      "sensor.house_energy_kwh,unknown,2025-03-01T03:00:00Z",
      "sensor.house_energy_kwh,0.61,2025-03-01T04:00:00Z",
    ].join("\n");

    const res = parseConsumptionText(csv, "ha_history.csv", "DK1");
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.dataset.points.length).toBe(3);
    expect(res.dataset.points[0].utcMs).toBe(Date.UTC(2025, 2, 1, 0, 0, 0));
    expect(res.dataset.points.map((p) => p.kwh)).toEqual([0.45, 0.52, 0.61]);
  });

  it("returns needsMapping for unrecognized headers and succeeds via applyColumnMapping", () => {
    const csv = [
      "kol_a;kol_b;kommentar",
      "2025-04-01 00:00;1,5;test",
      "2025-04-01 01:00;2,0;test",
      "2025-04-01 02:00;1,25;test",
    ].join("\n");

    const initial = parseConsumptionText(csv, "custom.csv", "DK2");
    expect(initial.ok).toBe(false);
    if (initial.ok || !initial.needsMapping) return;

    expect(initial.delimiter).toBe(";");
    expect(initial.headers).toEqual(["kol_a", "kol_b", "kommentar"]);
    expect(initial.previewRows.length).toBe(3);
    expect(initial.suggestedMapping.dateCol).toBe(0);
    expect(initial.suggestedMapping.valueCol).toBe(1);

    const mapped = applyColumnMapping({
      text: csv,
      filename: "custom.csv",
      delimiter: initial.delimiter,
      mapping: {
        dateCol: 0,
        valueCol: 1,
        unit: "kwh",
        timezone: "dk",
      },
      priceArea: "DK2",
    });

    expect(mapped.ok).toBe(true);
    if (!mapped.ok) return;
    expect(mapped.dataset.points.length).toBe(3);
    expect(mapped.dataset.points.map((p) => p.kwh)).toEqual([1.5, 2.0, 1.25]);
  });

  it("flags daily-resolution CSV with a Danish warning", () => {
    const csv = [
      "Dato;Forbrug",
      "01-01-2025;14,2",
      "02-01-2025;15,8",
      "03-01-2025;12,9",
      "04-01-2025;13,4",
    ].join("\n");

    const res = parseConsumptionText(csv, "daily.csv", "DK1");
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.dataset.quality.resolution).toBe("day");
    expect(res.dataset.quality.warning).toBeDefined();
    expect(res.dataset.quality.warning).toMatch(/Døgnværdier|dagsniveau/i);
  });

  it("decodes Windows-1252 / Latin-1 Danish characters (æøå) in parseConsumptionFile", async () => {
    // Encode "Fra_dato;Mængde;Måleenhed\n01-01-2025 00:00;1,5;kWh" in Windows-1252 bytes.
    const text = "Fra_dato;Mængde;Måleenhed\n01-01-2025 00:00;1,5;kWh\n01-01-2025 01:00;2,0;kWh";
    const latin1Bytes = new Uint8Array(
      Array.from(text).map((ch) => {
        const code = ch.charCodeAt(0);
        return code <= 255 ? code : 63;
      }),
    );
    const file = new File([latin1Bytes], "latin1_eloverblik.csv", { type: "text/csv" });

    const res = await parseConsumptionFile(file, "DK1");
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.dataset.points.length).toBe(2);
    expect(res.dataset.points.map((p) => p.kwh)).toEqual([1.5, 2]);
  });

  it("parses JSON consumption arrays including Home Assistant style state records", async () => {
    const json = JSON.stringify([
      {
        entity_id: "sensor.el_forbrug",
        state: "0.85",
        last_changed: "2025-06-01T00:00:00Z",
        attributes: { unit_of_measurement: "kWh" },
      },
      {
        entity_id: "sensor.el_forbrug",
        state: "1200",
        last_changed: "2025-06-01T01:00:00Z",
        attributes: { unit_of_measurement: "Wh" },
      },
      {
        entity_id: "sensor.el_forbrug",
        state: "unavailable",
        last_changed: "2025-06-01T02:00:00Z",
      },
    ]);
    const file = new File([json], "ha_export.json", { type: "application/json" });

    const res = await parseConsumptionFile(file, "DK2");
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.dataset.points.length).toBe(2);
    expect(res.dataset.points.map((p) => p.kwh)).toEqual([0.85, 1.2]);
  });

  it("parses xlsx with separate date and fractional-day time columns in Danish local time", async () => {
    const file = buildXlsxFile({
      filename: "split_date_time.xlsx",
      sheets: [
        {
          name: "Forbrug",
          rows: [
            [{ value: "Dato" }, { value: "Tid" }, { value: "Forbrug (kWh)" }],
            [{ value: 45658 }, { value: 0 }, { value: 0.4 }],
            [{ value: 45658 }, { value: 1 / 24 }, { value: 0.6 }],
            [{ value: 45839 }, { value: 2 / 24 }, { value: 0.8 }], // 2025-07-01 02:00 CEST = 00:00Z
          ],
        },
      ],
    });
    const res = await parseConsumptionFile(file, "DK1");
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.dataset.points.map((p) => p.utcMs)).toEqual([
      Date.UTC(2024, 11, 31, 23, 0, 0),
      Date.UTC(2025, 0, 1, 0, 0, 0),
      Date.UTC(2025, 6, 1, 0, 0, 0),
    ]);
  });

  it("preserves 100 quarters on fall-back day and drops nonexistent 02:xx on 92-quarter spring-forward day", () => {
    // Fall-back: 2025-10-26 has 25 hours = 100 quarters (02:00-02:45 occurs twice).
    const fallLines = ["Fra_dato;Mængde;Måleenhed"];
    for (let h = 0; h < 24; h++) {
      const repeats = h === 2 ? 2 : 1;
      for (let r = 0; r < repeats; r++) {
        for (const m of [0, 15, 30, 45]) {
          const hh = String(h).padStart(2, "0");
          const mm = String(m).padStart(2, "0");
          fallLines.push(`26-10-2025 ${hh}:${mm}:00;0,25;kWh`);
        }
      }
    }
    const fallRes = parseConsumptionText(fallLines.join("\n"), "fall15.csv", "DK1");
    expect(fallRes.ok).toBe(true);
    if (!fallRes.ok) return;
    expect(fallRes.dataset.points).toHaveLength(100);
    expect(fallRes.dataset.resolution).toBe("quarter");

    // Spring-forward: 2025-03-30 skips 02:00-02:45 (92 valid quarters); a bogus 02:xx row must not overwrite 03:00.
    const springLines = ["Fra_dato;Mængde;Måleenhed"];
    for (let h = 0; h < 24; h++) {
      for (const m of [0, 15, 30, 45]) {
        const hh = String(h).padStart(2, "0");
        const mm = String(m).padStart(2, "0");
        const val = h === 2 ? "9,99" : "0,50";
        springLines.push(`30-03-2025 ${hh}:${mm}:00;${val};kWh`);
      }
    }
    const springRes = parseConsumptionText(springLines.join("\n"), "spring15.csv", "DK1");
    expect(springRes.ok).toBe(true);
    if (!springRes.ok) return;
    expect(springRes.dataset.points).toHaveLength(92);
    const threeAm = springRes.dataset.points.find(
      (p) => p.utcMs === Date.UTC(2025, 2, 30, 1, 0, 0),
    );
    expect(threeAm?.kwh).toBe(0.5);
  });

  it("shifts end-time-only 'Til dato' rows back one interval", () => {
    const csv = [
      "Til dato;Forbrug (kWh)",
      "01-01-2025 01:00;1,0",
      "01-01-2025 02:00;2,0",
      "01-01-2025 03:00;3,0",
    ].join("\n");
    const res = parseConsumptionText(csv, "end_only.csv", "DK1");
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.dataset.points[0].utcMs).toBe(Date.UTC(2024, 11, 31, 23, 0, 0));
    expect(res.dataset.points[1].utcMs).toBe(Date.UTC(2025, 0, 1, 0, 0, 0));
    expect(res.dataset.points[2].utcMs).toBe(Date.UTC(2025, 0, 1, 1, 0, 0));
  });

  it("differences Home Assistant cumulative meter readings including resets", () => {
    // 14 readings (>= 90% monotonic with 1 meter reset, median/diff >> 10) matching real HA state exports.
    const rows = [
      "entity_id,state,last_changed",
      "sensor.el_total,100.0,2025-01-01T00:00:00Z",
      "sensor.el_total,101.5,2025-01-01T01:00:00Z",
      "sensor.el_total,103.0,2025-01-01T02:00:00Z",
      "sensor.el_total,104.0,2025-01-01T03:00:00Z",
      "sensor.el_total,105.5,2025-01-01T04:00:00Z",
      "sensor.el_total,107.0,2025-01-01T05:00:00Z",
      "sensor.el_total,108.5,2025-01-01T06:00:00Z",
      "sensor.el_total,110.0,2025-01-01T07:00:00Z",
      "sensor.el_total,111.0,2025-01-01T08:00:00Z",
      "sensor.el_total,112.5,2025-01-01T09:00:00Z",
      "sensor.el_total,114.0,2025-01-01T10:00:00Z",
      "sensor.el_total,0.8,2025-01-01T11:00:00Z",
      "sensor.el_total,2.0,2025-01-01T12:00:00Z",
      "sensor.el_total,3.0,2025-01-01T13:00:00Z",
    ];
    const res = parseConsumptionText(rows.join("\n"), "ha_meter.csv", "DK1");
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.dataset.points.map((p) => p.kwh)).toEqual([
      1.5, 1.5, 1.0, 1.5, 1.5, 1.5, 1.5, 1.0, 1.5, 1.5, 0, 1.2, 1.0,
    ]);
    expect((res.dataset.quality.notices ?? []).length).toBeGreaterThan(0);
  });

  it("sums multiple metering points and reports them in quality metadata", () => {
    const csv = [
      "MålepunktsID;Fra_dato;Mængde;Måleenhed",
      "571313100000000001;01-01-2025 00:00;1,0;kWh",
      "571313100000000002;01-01-2025 00:00;0,5;kWh",
      "571313100000000001;01-01-2025 01:00;2,0;kWh",
      "571313100000000002;01-01-2025 01:00;1,0;kWh",
    ].join("\n");
    const res = parseConsumptionText(csv, "multi_mp.csv", "DK1");
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.dataset.points.map((p) => p.kwh)).toEqual([1.5, 3.0]);
    expect(res.dataset.quality.meteringPointIds).toEqual([
      "571313100000000001",
      "571313100000000002",
    ]);
    expect((res.dataset.quality.notices ?? []).length).toBeGreaterThan(0);
  });

  it("keeps production/export exclusion through manual column mapping", () => {
    const csv = [
      "Tidspunkt;Aktivitet;Mængde;Enhed",
      "01-01-2025 00:00;Forbrug;1,5;kWh",
      "01-01-2025 00:00;Produktion;4,0;kWh",
      "01-01-2025 01:00;Forbrug;2,0;kWh",
    ].join("\n");
    const res = applyColumnMapping({
      text: csv,
      filename: "manual.csv",
      delimiter: ";",
      priceArea: "DK1",
      mapping: {
        dateCol: 0,
        valueCol: 2,
        typeCol: 1,
        unitCol: 3,
        unit: "kwh",
        timezone: "dk",
      },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.dataset.points.map((p) => p.kwh)).toEqual([1.5, 2.0]);
    expect(res.dataset.quality.productionKwhExcluded).toBeCloseTo(4.0, 6);
  });

  it("detects Danish thousands separators per column without breaking decimal kWh columns", () => {
    const whCsv = [
      "Fra_dato;Mængde;Måleenhed",
      "01-01-2025 00:00;1.234;Wh",
      "01-01-2025 01:00;850;Wh",
    ].join("\n");
    const whRes = parseConsumptionText(whCsv, "wh_thousands.csv", "DK1");
    expect(whRes.ok).toBe(true);
    if (!whRes.ok) return;
    expect(whRes.dataset.points.map((p) => p.kwh)).toEqual([1.234, 0.85]);

    const kwhDecCsv = [
      "Timestamp,kWh",
      "2025-01-01T00:00:00Z,1.234",
      "2025-01-01T01:00:00Z,0.456",
    ].join("\n");
    const kwhRes = parseConsumptionText(kwhDecCsv, "kwh_decimal.csv", "DK1");
    expect(kwhRes.ok).toBe(true);
    if (!kwhRes.ok) return;
    expect(kwhRes.dataset.points.map((p) => p.kwh)).toEqual([1.234, 0.456]);
  });
});
