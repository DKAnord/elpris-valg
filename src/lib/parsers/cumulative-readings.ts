/**
 * Cumulative meter-reading detection & interval differencing (Home Assistant `state`/`sum`,
 * "Målerstand"), plus step-cadence detection shared with end-interval shifting.
 */

import type { ConsumptionPoint } from "../../types/domain.ts";

const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 3_600_000;
const MAX_SPREAD_SPAN_MS = 31 * 24 * MS_PER_HOUR;

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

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

export function hasSuspiciousHighSpikes(values: number[]): boolean {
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
