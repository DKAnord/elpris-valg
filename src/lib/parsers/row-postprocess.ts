/**
 * Post-processing of raw parsed rows before normalization:
 * - column-level Danish thousands-separator detection
 * - cumulative meter readings (Home Assistant `state`/`sum`, "Målerstand") -> interval kWh
 * - end-of-interval timestamps ("Til dato") -> interval start
 * - several metering points / entities in one file -> per-interval sum (or one selected stream)
 */

import type { ConsumptionPoint } from "../../types/domain.ts";
import {
  detectStepMs,
  differenceCumulative,
  hasSuspiciousHighSpikes,
  looksCumulative,
  type CumulativeResult,
} from "./cumulative-readings.ts";
import { dkLocalToUtcMs, getDkParts } from "./numbers-dates.ts";
import { formatCountDa, type EnergyUnit } from "./parse-shared.ts";

export { detectStepMs, differenceCumulative, looksCumulative, type CumulativeResult };

const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 3_600_000;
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
  decideAll: (
    danishLocale: boolean,
    unitToFactorFn: (u: EnergyUnit) => number,
  ) => Record<EnergyUnit, boolean>;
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
/* End-of-interval timestamps                                                 */
/* -------------------------------------------------------------------------- */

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
