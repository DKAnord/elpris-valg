#!/usr/bin/env node
/**
 * Refreshes `worker/data/spot-snapshot.ts` with immutable hourly DK1/DK2 spot prices
 * (DKK/kWh ex. moms, scaled by 10_000 to integers for 0.01 øre precision).
 *
 * Uses at most 2 requests (1x Elspotprices, 1x DayAheadPrices) with polite Retry-After handling.
 * Usage: node scripts/refresh-spot-snapshot.mjs [endDateDk=current DK date]
 */

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = resolve(__dirname, "../worker/data/spot-snapshot.ts");

const EDS_BASE_URL = "https://api.energidataservice.dk/dataset";
const START_DK_DATE = "2023-10-01";
const CUTOVER_DK_DATE = "2025-10-01";
const SCALE = 10_000;
const HOUR_MS = 3_600_000;

const DK_FORMATTER = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Copenhagen",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

function getCurrentDkDate() {
  const parts = DK_FORMATTER.formatToParts(new Date());
  let y = 1970, m = 1, d = 1;
  for (const p of parts) {
    if (p.type === "year") y = Number.parseInt(p.value, 10);
    if (p.type === "month") m = Number.parseInt(p.value, 10);
    if (p.type === "day") d = Number.parseInt(p.value, 10);
  }
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

const END_DK_DATE = process.argv[2] ?? getCurrentDkDate();
if (!/^\d{4}-\d{2}-\d{2}$/.test(END_DK_DATE)) {
  throw new Error(`Invalid endDateDk argument: ${END_DK_DATE} (expected YYYY-MM-DD)`);
}

function parseUtcIso(raw) {
  const trimmed = String(raw).trim();
  const hasZone = trimmed.endsWith("Z") || /[+-]\d{2}:\d{2}$/.test(trimmed);
  return Date.parse(hasZone ? trimmed : `${trimmed}Z`);
}

function getDkWallAsUtcMs(utcMs) {
  const parts = DK_FORMATTER.formatToParts(new Date(utcMs));
  let y = 0, m = 1, d = 1, h = 0, min = 0, s = 0;
  for (const p of parts) {
    if (p.type === "year") y = Number.parseInt(p.value, 10);
    if (p.type === "month") m = Number.parseInt(p.value, 10);
    if (p.type === "day") d = Number.parseInt(p.value, 10);
    if (p.type === "hour") {
      h = Number.parseInt(p.value, 10);
      if (h === 24) h = 0;
    }
    if (p.type === "minute") min = Number.parseInt(p.value, 10);
    if (p.type === "second") s = Number.parseInt(p.value, 10);
  }
  return Date.UTC(y, m - 1, d, h, min, s);
}

function parseDkDateStartUtcMs(dateStr) {
  const [y, m, d] = dateStr.split("-").map((v) => Number.parseInt(v, 10));
  const wallUtcMs = Date.UTC(y, m - 1, d, 0, 0, 0);
  const off1 = getDkWallAsUtcMs(wallUtcMs) - wallUtcMs;
  const refined = wallUtcMs - off1;
  const off2 = getDkWallAsUtcMs(refined) - refined;
  return wallUtcMs - off2;
}

function addDays(dateStr, days) {
  const [y, m, d] = dateStr.split("-").map((v) => Number.parseInt(v, 10));
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return `${String(dt.getUTCFullYear()).padStart(4, "0")}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function fetchDataset(dataset, startDk, endDkExclusive, timeCol, priceCol) {
  const params = new URLSearchParams({
    start: `${startDk}T00:00`,
    end: `${endDkExclusive}T00:00`,
    filter: JSON.stringify({ PriceArea: ["DK1", "DK2"] }),
    columns: `${timeCol},PriceArea,${priceCol}`,
    sort: `${timeCol} asc`,
    limit: "0",
  });
  const url = `${EDS_BASE_URL}/${dataset}?${params.toString()}`;

  for (let attempt = 0; attempt < 4; attempt += 1) {
    console.log(`Fetching ${dataset} [${startDk}, ${endDkExclusive}) (attempt ${attempt + 1})...`);
    const res = await fetch(url, { headers: { Accept: "application/json" } });
    if (res.ok) {
      const json = await res.json();
      const records = Array.isArray(json.records) ? json.records : [];
      console.log(`  -> ${records.length} records`);
      return records;
    }
    if (res.status === 429) {
      const retryAfter = Number.parseFloat(res.headers.get("retry-after") ?? "60");
      const waitMs = Math.ceil((Number.isFinite(retryAfter) ? retryAfter : 60) + 2) * 1000;
      console.log(`  -> HTTP 429; waiting ${waitMs / 1000}s...`);
      await sleep(waitMs);
      continue;
    }
    throw new Error(`${dataset} returned HTTP ${res.status}`);
  }
  throw new Error(`${dataset} failed after retries`);
}

function formatNumberArray(values, perLine = 32) {
  const lines = [];
  for (let i = 0; i < values.length; i += perLine) {
    lines.push("    " + values.slice(i, i + perLine).map((v) => (v === null ? "null" : String(v))).join(",") + ",");
  }
  return lines.join("\n");
}

function median(sorted) {
  if (sorted.length === 0) return 0;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

async function main() {
  const startUtcMs = parseDkDateStartUtcMs(START_DK_DATE);
  const cutoverUtcMs = parseDkDateStartUtcMs(CUTOVER_DK_DATE);
  const endDkExclusive = addDays(END_DK_DATE, 1);
  const endUtcMs = parseDkDateStartUtcMs(endDkExclusive);

  const elspotRecords = await fetchDataset(
    "Elspotprices",
    START_DK_DATE,
    CUTOVER_DK_DATE,
    "HourUTC",
    "SpotPriceDKK",
  );
  const dayAheadRecords = await fetchDataset(
    "DayAheadPrices",
    CUTOVER_DK_DATE,
    endDkExclusive,
    "TimeUTC",
    "DayAheadPriceDKK",
  );

  const totalHours = Math.round((endUtcMs - startUtcMs) / HOUR_MS);
  const dk1 = new Array(totalHours).fill(null);
  const dk2 = new Array(totalHours).fill(null);

  for (const row of elspotRecords) {
    if (typeof row.HourUTC !== "string" || typeof row.SpotPriceDKK !== "number" || !Number.isFinite(row.SpotPriceDKK)) {
      continue;
    }
    const ts = parseUtcIso(row.HourUTC);
    if (!Number.isFinite(ts) || ts < startUtcMs || ts >= cutoverUtcMs) continue;
    const idx = Math.round((ts - startUtcMs) / HOUR_MS);
    const scaled = Math.round((row.SpotPriceDKK / 1000) * SCALE);
    if (row.PriceArea === "DK1") dk1[idx] = scaled;
    if (row.PriceArea === "DK2") dk2[idx] = scaled;
  }

  const daBuckets = { DK1: new Map(), DK2: new Map() };
  for (const row of dayAheadRecords) {
    if (typeof row.TimeUTC !== "string" || typeof row.DayAheadPriceDKK !== "number" || !Number.isFinite(row.DayAheadPriceDKK)) {
      continue;
    }
    const ts = parseUtcIso(row.TimeUTC);
    if (!Number.isFinite(ts) || ts < cutoverUtcMs || ts >= endUtcMs) continue;
    const area = row.PriceArea;
    if (area !== "DK1" && area !== "DK2") continue;
    const hourTs = Math.floor(ts / HOUR_MS) * HOUR_MS;
    const priceKwh = row.DayAheadPriceDKK / 1000;
    const cur = daBuckets[area].get(hourTs);
    if (cur) {
      cur.sum += priceKwh;
      cur.count += 1;
    } else {
      daBuckets[area].set(hourTs, { sum: priceKwh, count: 1 });
    }
  }

  for (const [hourTs, bucket] of daBuckets.DK1.entries()) {
    const idx = Math.round((hourTs - startUtcMs) / HOUR_MS);
    if (idx >= 0 && idx < totalHours) {
      dk1[idx] = Math.round((bucket.sum / bucket.count) * SCALE);
    }
  }
  for (const [hourTs, bucket] of daBuckets.DK2.entries()) {
    const idx = Math.round((hourTs - startUtcMs) / HOUR_MS);
    if (idx >= 0 && idx < totalHours) {
      dk2[idx] = Math.round((bucket.sum / bucket.count) * SCALE);
    }
  }

  const checkStartIdx = Math.round((parseDkDateStartUtcMs("2024-01-01") - startUtcMs) / HOUR_MS);
  const dk1Nulls = dk1.slice(checkStartIdx).filter((v) => v === null).length;
  const dk2Nulls = dk2.slice(checkStartIdx).filter((v) => v === null).length;
  const dk1Vals = dk1.slice(checkStartIdx).filter((v) => v !== null).map((v) => v / SCALE).sort((a, b) => a - b);
  const dk2Vals = dk2.slice(checkStartIdx).filter((v) => v !== null).map((v) => v / SCALE).sort((a, b) => a - b);

  console.log({
    totalHours,
    startIso: new Date(startUtcMs).toISOString(),
    endIsoExclusive: new Date(endUtcMs).toISOString(),
    cutoverIso: new Date(cutoverUtcMs).toISOString(),
    lastDateDk: END_DK_DATE,
    dk12024PlusCount: dk1Vals.length,
    dk12024PlusNulls: dk1Nulls,
    dk22024PlusNulls: dk2Nulls,
    dk1Median: Number(median(dk1Vals).toFixed(4)),
    dk2Median: Number(median(dk2Vals).toFixed(4)),
  });

  if (dk1Nulls > 0 || dk2Nulls > 0) {
    throw new Error(`Unexpected null gaps since 2024-01-01: dk1=${dk1Nulls}, dk2=${dk2Nulls}`);
  }

  const source = `/**
 * Immutable hourly Danish day-ahead spot price snapshot (DKK/kWh ex. moms * ${SCALE}).
 * Source: Energinet (www.energidataservice.dk), licensed under CC BY 4.0
 * (https://creativecommons.org/licenses/by/4.0/).
 * Modifications: 15-minute \`DayAheadPrices\` are averaged to hourly buckets and all prices
 * are scaled by ${SCALE} to integers for compact bundling. Energinet does not endorse this project.
 * Generated by \`scripts/refresh-spot-snapshot.mjs\`:
 * - Elspotprices: ${START_DK_DATE}..2025-09-30 (DK local time)
 * - DayAheadPrices (hourly average of 15m MTU): ${CUTOVER_DK_DATE}..${END_DK_DATE} (DK local time)
 */

export interface SpotSnapshot {
  readonly startUtcMs: number;
  readonly endUtcMs: number;
  readonly stepMs: number;
  readonly scale: number;
  readonly cutoverUtcMs: number;
  readonly lastDateDk: string;
  readonly dk1: readonly (number | null)[];
  readonly dk2: readonly (number | null)[];
}

export const SPOT_SNAPSHOT: SpotSnapshot = {
  startUtcMs: ${startUtcMs},
  endUtcMs: ${endUtcMs},
  stepMs: ${HOUR_MS},
  scale: ${SCALE},
  cutoverUtcMs: ${cutoverUtcMs},
  lastDateDk: "${END_DK_DATE}",
  dk1: [
${formatNumberArray(dk1)}
  ],
  dk2: [
${formatNumberArray(dk2)}
  ],
};
`;

  await mkdir(dirname(OUT_PATH), { recursive: true });
  await writeFile(OUT_PATH, source, "utf8");
  console.log(`Wrote ${OUT_PATH} (${(Buffer.byteLength(source, "utf8") / 1024).toFixed(1)} KiB)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
