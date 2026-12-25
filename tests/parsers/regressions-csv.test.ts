import { strToU8 } from "fflate";
import { describe, expect, it } from "vitest";
import {
  applyColumnMapping,
  parseConsumptionBytes,
  parseConsumptionText,
} from "../../src/lib/parsers/csv-xlsx";
import { decodeTextBytes } from "../../src/lib/parsers/text-decode";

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
