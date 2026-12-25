/**
 * Post-processing of raw parsed rows before normalization:
 * - column-level Danish thousands-separator detection
 * - cumulative meter readings (Home Assistant `state`/`sum`, "Målerstand") -> interval kWh
 * - end-of-interval timestamps ("Til dato") -> interval start
 * - several metering points / entities in one file -> per-interval sum (or one selected stream)
 */

import type { ConsumptionPoint } from "../../types/domain";
import { dkLocalToUtcMs, getDkParts } from "./numbers-dates";
import { formatCountDa, type EnergyUnit } from "./parse-shared";

const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 3_600_000;
const MAX_SPREAD_SPAN_MS = 31 * 24 * MS_PER_HOUR;
const MAX_DOT_MEDIAN_SAMPLES = 20_000;
const SUBDAY_CADENCE_MS = new Set([1, 5, 10, 15, 30, 60].map((m) => m * MS_PER_MINUTE));

export interface RawRowPoint {
  streamKey: string;
  utcMs: number;
  kwh: number;
}

/* -------------------------------------------------------------------------- */
/* Thousands separator                                                        */
/* -------------------------------------------------------------------------- */

/**
 * Decides per value column whether a single `.` followed by exactly three digits
 * (`"1.234"`) is a Danish thousands separator.
 *
 * Reasoning (documented because it is a judgement call):
 * - Any dotted value with != 3 decimals (`"0.45"`, `"1.5"`) or a `0` integer part (`"0.452"`)
 *   proves the dot is a decimal point -> never thousands. Hourly kWh columns almost always
 *   contain values below 1 kWh, so legitimate `"1.234"` kWh values are protected by this.
 * - English grouping (`"1,234.5"`) -> dot is decimal.
 * - The same column using comma decimals (`"0,45"`, `"1.234,5"`) -> dots are grouping.
 * - Otherwise only in a Danish-locale file (`;` delimiter, DD-MM-YYYY dates or comma decimals
 *   elsewhere) AND when integers without a dot also occur (`"850"`, i.e. values < 1000 printed
 *   without grouping) or the unit is Wh, AND the thousands reading stays plausible
 *   (median <= 200 kWh per row). Ambiguous columns keep the old decimal interpretation.
 */
export interface DotThousandsTracker {
  push: (raw: string | undefined) => void;
  decide: (ctx: { danishLocale: boolean; unitFactor: number }) => boolean;
}

/**
 * Streaming accumulator for `detectDotThousandsColumn` so mixed-unit columns
 * (`Wh` + `kWh` + `MWh`) can be evaluated per effective unit across the entire dataset
 * with bounded memory.
 */
export function createDotThousandsTracker(): DotThousandsTracker {
  let groupedDot = 0;
  let plainNonZeroInt = 0;
  let dotDecimalEvidence = false;
  let commaDecimal = false;
  let englishGrouping = false;
  const groupedValues: number[] = [];

  return {
    push(raw: string | undefined) {
      const s = String(raw ?? "")
        .replace(/[\s\u00A0\u202F\u2009']/g, "")
        .replace(/[\u2212\u2013\u2014]/g, "-")
        .replace(/(?:k\s*w\s*h|m\s*w\s*h|w\s*h)$/i, "");
      if (!s) return;

      if (/^[+-]?\d{1,3}(?:\.\d{3})+,\d+$/.test(s) || /^[+-]?\d+,\d+$/.test(s)) {
        commaDecimal = true;
        return;
      }
      if (/^[+-]?\d{1,3}(?:,\d{3})+\.\d+$/.test(s)) {
        englishGrouping = true;
        return;
      }
      const dot = s.match(/^[+-]?(\d+)\.(\d+)$/);
      if (dot) {
        const intPart = dot[1];
        const frac = dot[2];
        if (frac.length !== 3 || intPart.length > 3 || intPart.startsWith("0")) {
          dotDecimalEvidence = true;
        } else {
          groupedDot += 1;
          if (groupedValues.length < MAX_DOT_MEDIAN_SAMPLES) {
            groupedValues.push(Number(intPart + frac));
          }
        }
        return;
      }
      if (/^[+-]?\d+$/.test(s) && Number(s) !== 0) {
        plainNonZeroInt += 1;
      }
    },
    decide(ctx: { danishLocale: boolean; unitFactor: number }): boolean {
      if (groupedDot === 0 || dotDecimalEvidence || englishGrouping) return false;
      if (commaDecimal) return true;
      if (!ctx.danishLocale) return false;

      groupedValues.sort((a, b) => a - b);
      const med = groupedValues[Math.floor(groupedValues.length / 2)] * ctx.unitFactor;
      if (med > 200) return false;

      return plainNonZeroInt > 0 || ctx.unitFactor < 1;
    },
  };
}

export function detectDotThousandsColumn(
  cells: string[],
  ctx: { danishLocale: boolean; unitFactor: number },
): boolean {
  const tracker = createDotThousandsTracker();
  for (const raw of cells) tracker.push(raw);
  return tracker.decide(ctx);
}

/** Tracks dot-thousands separately per effective energy unit (`wh` / `kwh` / `mwh`). */
export function createDotThousandsByUnit(): {
  push: (unit: EnergyUnit, raw: string | undefined) => void;
  decideAll: (danishLocale: boolean, unitToFactorFn: (u: EnergyUnit) => number) => Record<EnergyUnit, boolean>;
} {
  const trackers: Record<EnergyUnit, DotThousandsTracker> = {
    kwh: createDotThousandsTracker(),
    wh: createDotThousandsTracker(),
    mwh: createDotThousandsTracker(),
  };
  return {
    push(unit, raw) {
      trackers[unit].push(raw);
    },
    decideAll(danishLocale, unitToFactorFn) {
      return {
        kwh: trackers.kwh.decide({ danishLocale, unitFactor: unitToFactorFn("kwh") }),
        wh: trackers.wh.decide({ danishLocale, unitFactor: unitToFactorFn("wh") }),
        mwh: trackers.mwh.decide({ danishLocale, unitFactor: unitToFactorFn("mwh") }),
      };
    },
  };
}

/* -------------------------------------------------------------------------- */
/* Cumulative meter readings                                                  */
/* -------------------------------------------------------------------------- */

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Identifies isolated single-point high spikes (e.g. `14.0 -> 99999.0 -> 15.5`) so a single
 * sensor glitch does not break cumulative monotonicity detection or drop valid bridge diffs.
 */
function findIsolatedSpikeIndices(values: number[]): Set<number> {
  const spikes = new Set<number>();
  const n = values.length;
  if (n < 3) return spikes;

  for (let i = 1; i < n - 1; i++) {
    const prev = values[i - 1];
    const cur = values[i];
    const next = values[i + 1];
    const jumpUp = cur - prev;
    const jumpDown = cur - next;
    const bridge = Math.abs(next - prev);
    if (jumpUp > 0 && jumpDown > 0 && Math.min(jumpUp, jumpDown) > Math.max(5, bridge * 10)) {
      spikes.add(i);
    }
  }
  return spikes;
}

/**
 * Detects a monotonic cumulative meter series (total_increasing sensor, "Målerstand").
 * `headerHint` = column header is HA `state`/`sum` or a meter-reading header; without a
 * hint the detection is much stricter so normal interval data is never differenced.
 */
export function looksCumulative(sortedKwh: number[], headerHint: boolean): boolean {
  const nRaw = sortedKwh.length;
  if (nRaw < (headerHint ? 3 : 24)) return false;

  // Pre-filter isolated single-point spikes only when headerHint is present so genuine
  // EV/heat-pump interval spikes in untagged files are never misclassified as cumulative.
  let series = sortedKwh;
  if (headerHint && nRaw >= 4) {
    const spikes = findIsolatedSpikeIndices(sortedKwh);
    if (spikes.size > 0 && spikes.size <= Math.max(1, Math.floor(nRaw * 0.15))) {
      series = sortedKwh.filter((_v, i) => !spikes.has(i));
    }
  }

  const n = series.length;
  if (n < (headerHint ? 3 : 24)) return false;
  let nonDecreasing = 0;
  const positiveDiffs: number[] = [];
  for (let i = 1; i < n; i++) {
    const d = series[i] - series[i - 1];
    if (d >= 0) nonDecreasing += 1;
    if (d > 0) positiveDiffs.push(d);
  }
  const monotonicShare = nonDecreasing / (n - 1);
  if (monotonicShare < (headerHint ? 0.9 : 0.98)) return false;
  if (positiveDiffs.length === 0) return false;
  const medValue = median(series);
  const medDiff = median(positiveDiffs);
  if (medDiff <= 0) return false;
  return medValue / medDiff >= (headerHint ? 10 : 50);
}

function hasSuspiciousHighSpikes(values: number[]): boolean {
  if (values.length < 3) return false;
  const med = median(values);
  if (med < 10) return false;
  let maxVal = values[0];
  for (let i = 1; i < values.length; i++) {
    if (values[i] > maxVal) maxVal = values[i];
  }
  return maxVal > 1000 && maxVal > med * 20;
}

export interface CumulativeResult {
  points: ConsumptionPoint[];
  resets: number;
  glitches: number;
}

function addToBucket(buckets: Map<number, number>, hourStart: number, kwh: number): void {
  buckets.set(hourStart, (buckets.get(hourStart) ?? 0) + kwh);
}

/** Spreads `kwh` consumed between `t0` and `t1` over the UTC hour buckets it overlaps. */
function spreadOverHours(buckets: Map<number, number>, t0: number, t1: number, kwh: number): void {
  if (t1 <= t0) {
    addToBucket(buckets, Math.floor(t0 / MS_PER_HOUR) * MS_PER_HOUR, kwh);
    return;
  }
  const span = t1 - t0;
  let cursor = t0;
  while (cursor < t1) {
    const hourStart = Math.floor(cursor / MS_PER_HOUR) * MS_PER_HOUR;
    const segEnd = Math.min(t1, hourStart + MS_PER_HOUR);
    addToBucket(buckets, hourStart, (kwh * (segEnd - cursor)) / span);
    cursor = segEnd;
  }
}

/**
 * Converts sorted cumulative readings to interval consumption.
 *
 * - `bookAt: "current"` (HA long-term statistics: row `start` + `sum` = total at end of that
 *   period) books `sum[i] - sum[i-1]` on row i.
 * - `bookAt: "span"` (state history / meter readings at irregular instants) spreads the
 *   difference over the hours between the two readings and returns hourly buckets.
 * - Negative differences are treated as meter resets (contribute 0, counted);
 *   implausible jumps (> 50× median step and > 5 kWh, typically after a glitch) are dropped.
 */
export function differenceCumulative(
  sorted: ConsumptionPoint[],
  bookAt: "current" | "span",
): CumulativeResult {
  const spikeIndices = findIsolatedSpikeIndices(sorted.map((p) => p.kwh));
  const cleanSorted =
    spikeIndices.size > 0 && spikeIndices.size <= Math.max(1, Math.floor(sorted.length * 0.15))
      ? sorted.filter((_p, i) => !spikeIndices.has(i))
      : sorted;
  let glitches = sorted.length - cleanSorted.length;

  const diffs: number[] = [];
  for (let i = 1; i < cleanSorted.length; i++) {
    const d = cleanSorted[i].kwh - cleanSorted[i - 1].kwh;
    if (d > 0) diffs.push(d);
  }
  const medDiff = median(diffs);
  const baseJumpLimit = Math.max(5, medDiff * 50);
  const medianStepMs = Math.max(
    MS_PER_MINUTE,
    detectStepMs(cleanSorted.map((p) => p.utcMs)) ?? MS_PER_HOUR,
  );

  let resets = 0;
  const out: ConsumptionPoint[] = [];
  const buckets = new Map<number, number>();

  for (let i = 1; i < cleanSorted.length; i++) {
    const prev = cleanSorted[i - 1];
    const cur = cleanSorted[i];
    const elapsedMs = cur.utcMs - prev.utcMs;
    const elapsedRatio = bookAt === "span" ? Math.max(1, elapsedMs / medianStepMs) : 1;
    const jumpLimit = baseJumpLimit * elapsedRatio;
    let d = cur.kwh - prev.kwh;
    if (d < 0) {
      resets += 1;
      d = 0;
    } else if (d > jumpLimit) {
      glitches += 1;
      continue;
    }
    if (bookAt === "current") {
      out.push({ utcMs: cur.utcMs, kwh: d });
    } else {
      if (elapsedMs > MAX_SPREAD_SPAN_MS) {
        glitches += 1;
        continue;
      }
      spreadOverHours(buckets, prev.utcMs, cur.utcMs, d);
    }
  }

  if (bookAt === "span") {
    for (const [utcMs, kwh] of buckets) out.push({ utcMs, kwh: Math.round(kwh * 1e6) / 1e6 });
    out.sort((a, b) => a.utcMs - b.utcMs);
  }
  return { points: out, resets, glitches };
}

/* -------------------------------------------------------------------------- */
/* End-of-interval timestamps                                                 */
/* -------------------------------------------------------------------------- */

/** Most common positive step (ms) between consecutive sorted timestamps. */
export function detectStepMs(sortedUtc: number[]): number | null {
  const counts = new Map<number, number>();
  for (let i = 1; i < sortedUtc.length; i++) {
    const d = sortedUtc[i] - sortedUtc[i - 1];
    if (d > 0) counts.set(d, (counts.get(d) ?? 0) + 1);
  }
  let best: number | null = null;
  let bestCount = 0;
  for (const [d, c] of counts) {
    if (c > bestCount) {
      best = d;
      bestCount = c;
    }
  }
  return best;
}

/**
 * Shifts end-of-interval timestamps back one local detected step so each value is booked at its
 * interval start (handles mixed hourly + 15-min files without shifting 15-min rows by 1 hour).
 * Day-level data is shifted one Danish calendar day (DST safe).
 */
export function shiftEndToStart(sorted: ConsumptionPoint[]): ConsumptionPoint[] {
  const step = detectStepMs(sorted.map((p) => p.utcMs)) ?? MS_PER_HOUR;
  if (step >= 20 * MS_PER_HOUR) {
    return sorted.map((p) => {
      const l = getDkParts(p.utcMs);
      return { utcMs: dkLocalToUtcMs(l.year, l.month, l.day - 1, l.hour, l.minute), kwh: p.kwh };
    });
  }

  const fallbackStep =
    step > 0 && step <= MS_PER_HOUR ? Math.max(MS_PER_MINUTE, step) : MS_PER_HOUR;
  const isCadence = (d: number): boolean => SUBDAY_CADENCE_MS.has(d) || d === fallbackStep;

  return sorted.map((p, i) => {
    const prevDelta = i > 0 ? p.utcMs - sorted[i - 1].utcMs : -1;
    const prevPrevDelta = i > 1 ? sorted[i - 1].utcMs - sorted[i - 2].utcMs : -1;
    const nextDelta = i < sorted.length - 1 ? sorted[i + 1].utcMs - p.utcMs : -1;
    const nextNextDelta = i < sorted.length - 2 ? sorted[i + 2].utcMs - sorted[i + 1].utcMs : -1;

    const prevOk = isCadence(prevDelta);
    const nextOk = isCadence(nextDelta);

    // Missing-interval gaps only enlarge adjacent deltas, never shrink them.
    // Accept `prevDelta` only when confirmed as an active cadence rather than a gap in a finer series.
    let localStep: number;
    if (
      prevOk &&
      (prevDelta <= fallbackStep ||
        prevDelta === prevPrevDelta ||
        (nextOk && prevDelta <= nextDelta))
    ) {
      localStep = prevDelta;
    } else if (
      nextOk &&
      (nextDelta <= fallbackStep ||
        nextDelta === nextNextDelta ||
        (prevOk && nextDelta < prevDelta))
    ) {
      localStep = nextDelta;
    } else if (isCadence(prevPrevDelta) && prevPrevDelta <= fallbackStep) {
      localStep = prevPrevDelta;
    } else {
      localStep = fallbackStep;
    }

    return { utcMs: p.utcMs - localStep, kwh: p.kwh };
  });
}

/* -------------------------------------------------------------------------- */
/* Streams (metering points / HA entities)                                    */
/* -------------------------------------------------------------------------- */

export interface StreamOptions {
  cumulative: "auto-hint" | "auto" | "off";
  cumulativeBookAt: "current" | "span";
  isEndInterval: boolean;
  /** Keep only this stream (metering point id / entity id). */
  selectedStream?: string;
}

export interface StreamResult {
  points: ConsumptionPoint[];
  streamKeys: string[];
  notices: string[];
  /** Selected stream was not present in the file. */
  selectionMissing: boolean;
}

function formatKwhDa(kwh: number): string {
  return `${Math.round(kwh).toLocaleString("da-DK")}\u00a0kWh`;
}

/**
 * Groups raw rows per stream, applies cumulative differencing + end-interval shifting per
 * stream, then either keeps the selected stream or sums consumption per interval.
 */
export function processStreams(rows: RawRowPoint[], options: StreamOptions): StreamResult {
  const byStream = new Map<string, Map<number, number>>();
  for (const row of rows) {
    let m = byStream.get(row.streamKey);
    if (!m) {
      m = new Map();
      byStream.set(row.streamKey, m);
    }
    // Duplicate timestamps within one stream (overlapping exports) keep the last value.
    m.set(row.utcMs, row.kwh);
  }

  const streamKeys = Array.from(byStream.keys()).filter((k) => k !== "");
  const notices: string[] = [];
  let selectionMissing = false;

  let keys = Array.from(byStream.keys());
  if (options.selectedStream) {
    if (byStream.has(options.selectedStream)) {
      keys = [options.selectedStream];
    } else {
      selectionMissing = true;
    }
  }

  const perStream: Array<{ key: string; points: ConsumptionPoint[] }> = [];
  let cumulativeStreams = 0;
  let resets = 0;
  let glitches = 0;
  let suspiciousNonCumulative = false;

  for (const key of keys) {
    const map = byStream.get(key);
    if (!map) continue;
    let points = Array.from(map.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([utcMs, kwh]) => ({ utcMs, kwh }));

    if (options.cumulative !== "off") {
      const kwhValues = points.map((p) => p.kwh);
      const isCum = looksCumulative(kwhValues, options.cumulative === "auto-hint");
      if (isCum) {
        const res = differenceCumulative(points, options.cumulativeBookAt);
        points = res.points;
        resets += res.resets;
        glitches += res.glitches;
        cumulativeStreams += 1;
      } else if (options.cumulative === "auto-hint" && hasSuspiciousHighSpikes(kwhValues)) {
        suspiciousNonCumulative = true;
      }
    }

    if (options.isEndInterval && points.length > 0) {
      points = shiftEndToStart(points);
    }
    perStream.push({ key, points });
  }

  if (cumulativeStreams > 0) {
    let msg =
      "Værdierne ligner en tæller/målerstand (stigende totaler), så forbruget er beregnet som forskellen mellem aflæsningerne.";
    if (resets > 0) {
      msg += ` ${formatCountDa(resets, "nulstilling", "nulstillinger")} af måleren er sprunget over.`;
    }
    if (glitches > 0) {
      msg += ` ${formatCountDa(glitches, "usandsynligt spring", "usandsynlige spring")} er ignoreret.`;
    }
    notices.push(msg);
  } else if (suspiciousNonCumulative) {
    notices.push(
      "Værdierne indeholder meget høje spidsværdier i en måler-/state-kolonne – kontrollér om filen er en kumulativ målerstand med målefejl.",
    );
  }

  if (perStream.length <= 1) {
    if (options.selectedStream && !selectionMissing && streamKeys.length > 1) {
      notices.push(`Kun målepunkt ${options.selectedStream} er medtaget.`);
    }
    return { points: perStream[0]?.points ?? [], streamKeys, notices, selectionMissing };
  }

  const summed = new Map<number, number>();
  const totals: string[] = [];
  for (const s of perStream) {
    let total = 0;
    for (const p of s.points) {
      summed.set(p.utcMs, (summed.get(p.utcMs) ?? 0) + p.kwh);
      total += p.kwh;
    }
    totals.push(`${s.key || "(uden id)"}: ${formatKwhDa(total)}`);
  }
  notices.push(
    `Filen indeholder ${perStream.length} målepunkter (${totals.join(", ")}). Forbruget er lagt sammen pr. tidsinterval. Er et af dem en bimåler, der allerede indgår i hovedmåleren, så vælg ét målepunkt.`,
  );

  const points = Array.from(summed.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([utcMs, kwh]) => ({ utcMs, kwh: Math.round(kwh * 1e6) / 1e6 }));
  return { points, streamKeys, notices, selectionMissing };
}
