import type {
  GridOperatorId,
  GridTariffPreset,
  TariffScheduleYear,
} from "../../types/domain.ts";

/**
 * Danish grid operator C-tarif 3.0 presets for 2026 (DKK/kWh ekskl. moms).
 * Source: Energi Data Service `DatahubPricelist` (ChargeType D03 + D01 per GLN), verified 2026-12.
 * Winter: Oct–Mar, summer: Apr–Sep. Default low-load: 00–05, high: 06–16 & 21–23, peak: 17–20.
 */
export const GRID_TARIFF_PRESETS: GridTariffPreset[] = [
  {
    id: "avg_dk1",
    name: "Gennemsnit DK1 (Jylland/Fyn)",
    area: "DK1",
    scheduleYear: 2026,
    winter: { low: 0.0637, high: 0.1912, peak: 0.5737 },
    summer: { low: 0.0611, high: 0.0917, peak: 0.2383 },
    monthlySubscriptionDkkExMoms: 38.9,
    approximate: true,
    sourceNote: "Uvægtet gennemsnit af N1, Konstant, TREFOR, Vores Elnet og Dinel (2026)",
  },
  {
    id: "avg_dk2",
    name: "Gennemsnit DK2 (Sjælland/Øer)",
    area: "DK2",
    scheduleYear: 2026,
    winter: { low: 0.1108, high: 0.3323, peak: 0.9968 },
    summer: { low: 0.1108, high: 0.1661, peak: 0.432 },
    monthlySubscriptionDkkExMoms: 44.5,
    approximate: true,
    sourceNote: "Uvægtet gennemsnit af Radius og Cerius (2026)",
  },
  {
    id: "radius",
    name: "Radius Elnet",
    area: "DK2",
    gln: "5790000705689",
    scheduleYear: 2026,
    winter: { low: 0.1062, high: 0.3185, peak: 0.9556 },
    summer: { low: 0.1062, high: 0.1593, peak: 0.4141 },
    monthlySubscriptionDkkExMoms: 40.84,
    sourceNote: "DatahubPricelist DT_C_01 / DA_C_F_01, 2026",
  },
  {
    id: "n1",
    name: "N1",
    area: "DK1",
    gln: "5790001089030",
    scheduleYear: 2026,
    winter: { low: 0.0879, high: 0.2636, peak: 0.7907 },
    summer: { low: 0.0879, high: 0.1318, peak: 0.3426 },
    monthlySubscriptionDkkExMoms: 28.12,
    sourceNote: "DatahubPricelist CD (Nettarif C / Net abo C forbrug), 2026",
  },
  {
    id: "konstant",
    name: "Konstant Net",
    area: "DK1",
    gln: "5790000704842",
    scheduleYear: 2026,
    winter: { low: 0.0494, high: 0.1484, peak: 0.4453 },
    summer: { low: 0.0494, high: 0.0742, peak: 0.1929 },
    monthlySubscriptionDkkExMoms: 30.17,
    sourceNote: "DatahubPricelist C_FBTNTR_B minus rabat C_FBTNTR_R, 2026",
  },
  {
    id: "cerius",
    name: "Cerius",
    area: "DK2",
    gln: "5790000705184",
    scheduleYear: 2026,
    winter: { low: 0.1153, high: 0.346, peak: 1.038 },
    summer: { low: 0.1153, high: 0.173, peak: 0.4498 },
    monthlySubscriptionDkkExMoms: 48.25,
    sourceNote: "DatahubPricelist 30TR_C_ET / 30AB_CT, 2026",
  },
  {
    id: "trefor",
    name: "TREFOR El-net",
    area: "DK1",
    gln: "5790000392261",
    scheduleYear: 2026,
    winter: { low: 0.0429, high: 0.1288, peak: 0.3863 },
    summer: { low: 0.0429, high: 0.0644, peak: 0.1674 },
    monthlySubscriptionDkkExMoms: 44,
    sourceNote: "DatahubPricelist C / E-51, 2026",
  },
  {
    id: "vores_elnet",
    name: "Vores Elnet",
    area: "DK1",
    gln: "5790000610976",
    scheduleYear: 2026,
    winter: { low: 0.0769, high: 0.2307, peak: 0.6922 },
    summer: { low: 0.0638, high: 0.0957, peak: 0.2487 },
    monthlySubscriptionDkkExMoms: 48,
    sourceNote: "DatahubPricelist TNT1009 / AB1013, 2026",
  },
  {
    id: "dinel",
    name: "Dinel",
    area: "DK1",
    gln: "5790000610099",
    scheduleYear: 2026,
    winter: { low: 0.0615, high: 0.1846, peak: 0.5539 },
    summer: { low: 0.0615, high: 0.0923, peak: 0.24 },
    monthlySubscriptionDkkExMoms: 44.17,
    sourceNote: "DatahubPricelist TCL<100_02 / ACL<100_01, 2026",
  },
];

/**
 * Verified 2027-01-01 / 2027-04-01 Danish C-tarif 3.0 schedules from `DatahubPricelist`
 * (DKK/kWh ekskl. moms), including TREFOR's +55.2% winter hike and 03:00–06:00 winter low-load shift.
 */
export const GRID_TARIFF_PRESETS_2027: GridTariffPreset[] = [
  {
    id: "avg_dk1",
    name: "Gennemsnit DK1 (Jylland/Fyn)",
    area: "DK1",
    scheduleYear: 2027,
    winter: { low: 0.0729, high: 0.2186, peak: 0.6559 },
    summer: { low: 0.0729, high: 0.1093, peak: 0.2842 },
    monthlySubscriptionDkkExMoms: 40.93,
    approximate: true,
    sourceNote: "Uvægtet gennemsnit af N1, Konstant, TREFOR, Vores Elnet og Dinel (2027)",
  },
  {
    id: "avg_dk2",
    name: "Gennemsnit DK2 (Sjælland/Øer)",
    area: "DK2",
    scheduleYear: 2027,
    winter: { low: 0.1196, high: 0.3589, peak: 1.0767 },
    summer: { low: 0.1196, high: 0.1795, peak: 0.4665 },
    monthlySubscriptionDkkExMoms: 45.75,
    approximate: true,
    sourceNote: "Uvægtet gennemsnit af Radius og Cerius (2027)",
  },
  {
    id: "radius",
    name: "Radius Elnet",
    area: "DK2",
    gln: "5790000705689",
    scheduleYear: 2027,
    winter: { low: 0.1159, high: 0.3478, peak: 1.0434 },
    summer: { low: 0.1159, high: 0.1739, peak: 0.4521 },
    monthlySubscriptionDkkExMoms: 42.63,
    sourceNote: "DatahubPricelist DT_C_01 / DA_C_F_01, fra 2027-01-01",
  },
  {
    id: "n1",
    name: "N1",
    area: "DK1",
    gln: "5790001089030",
    scheduleYear: 2027,
    winter: { low: 0.0983, high: 0.295, peak: 0.8849 },
    summer: { low: 0.0983, high: 0.1475, peak: 0.3835 },
    monthlySubscriptionDkkExMoms: 27.74,
    sourceNote: "DatahubPricelist CD (Nettarif C / Net abo C forbrug), fra 2027-01-01",
  },
  {
    id: "konstant",
    name: "Konstant Net",
    area: "DK1",
    gln: "5790000704842",
    scheduleYear: 2027,
    winter: { low: 0.0506, high: 0.1519, peak: 0.4559 },
    summer: { low: 0.0506, high: 0.0759, peak: 0.1975 },
    monthlySubscriptionDkkExMoms: 30.89,
    sourceNote: "DatahubPricelist C_FBTNTR_B minus rabat C_FBTNTR_R, fra 2027-01-01",
  },
  {
    id: "cerius",
    name: "Cerius",
    area: "DK2",
    gln: "5790000705184",
    scheduleYear: 2027,
    winter: { low: 0.1233, high: 0.37, peak: 1.1099 },
    summer: { low: 0.1233, high: 0.185, peak: 0.4809 },
    monthlySubscriptionDkkExMoms: 48.87,
    sourceNote: "DatahubPricelist 30TR_C_ET / 30AB_CT, fra 2027-01-01",
  },
  {
    id: "trefor",
    name: "TREFOR El-net",
    area: "DK1",
    gln: "5790000392261",
    scheduleYear: 2027,
    winter: { low: 0.0666, high: 0.1998, peak: 0.5994 },
    summer: { low: 0.0666, high: 0.0999, peak: 0.2597 },
    winterLowHours: { start: 3, end: 5 },
    summerLowHours: { start: 0, end: 5 },
    monthlySubscriptionDkkExMoms: 45,
    sourceNote: "DatahubPricelist C / E-51, fra 2027-01-01 (vinter lavlast kl. 03–06)",
  },
  {
    id: "vores_elnet",
    name: "Vores Elnet",
    area: "DK1",
    gln: "5790000610976",
    scheduleYear: 2027,
    winter: { low: 0.08, high: 0.2401, peak: 0.7203 },
    summer: { low: 0.08, high: 0.1201, peak: 0.3122 },
    monthlySubscriptionDkkExMoms: 51,
    sourceNote: "DatahubPricelist TNT1009 / AB1013, fra 2027-01-01",
  },
  {
    id: "dinel",
    name: "Dinel",
    area: "DK1",
    gln: "5790000610099",
    scheduleYear: 2027,
    winter: { low: 0.0688, high: 0.2063, peak: 0.6188 },
    summer: { low: 0.0688, high: 0.1032, peak: 0.2683 },
    monthlySubscriptionDkkExMoms: 50,
    sourceNote: "DatahubPricelist TCL<100_02 / ACL<100_01, fra 2027-01-01",
  },
];

const PRESET_MAP_2026 = new Map<GridOperatorId, GridTariffPreset>(
  GRID_TARIFF_PRESETS.map((preset) => [preset.id, preset]),
);
const PRESET_MAP_2027 = new Map<GridOperatorId, GridTariffPreset>(
  GRID_TARIFF_PRESETS_2027.map((preset) => [preset.id, preset]),
);
const GLN_TO_OPERATOR_ID = new Map<string, GridOperatorId>(
  GRID_TARIFF_PRESETS.filter((p) => p.gln).map((p) => [p.gln!, p.id]),
);

const OPERATOR_NAME_PATTERNS: ReadonlyArray<{ id: GridOperatorId; re: RegExp }> = [
  { id: "radius", re: /\bradius\b/i },
  { id: "cerius", re: /\bcerius\b/i },
  { id: "konstant", re: /\bkonstant\b/i },
  { id: "trefor", re: /\btrefor\b/i },
  { id: "vores_elnet", re: /\bvores\s*elnet\b/i },
  { id: "dinel", re: /\bdinel\b/i },
  { id: "n1", re: /(?:^|[^a-z0-9])n1(?:[^a-z0-9]|$)/i },
];

/** Normalizes any calendar year to the applicable built-in DSO schedule (`2026` vs `2027`). */
export function resolveTariffScheduleYear(year?: number): TariffScheduleYear {
  return year !== undefined && year >= 2027 ? 2027 : 2026;
}

/** Returns the full 9-operator preset catalog for a schedule year (`<= 2026` vs `>= 2027`). */
export function getGridTariffPresetsForYear(year?: number): GridTariffPreset[] {
  return resolveTariffScheduleYear(year) === 2027 ? GRID_TARIFF_PRESETS_2027 : GRID_TARIFF_PRESETS;
}

/**
 * Returns the preset grid tariff schedule for an operator ID (defaults to 2026 when `year` is
 * omitted so historical 2024–2026 backtests remain untouched; switches to 2027 for `year >= 2027`).
 */
export function getGridTariffPreset(id: GridOperatorId, year?: number): GridTariffPreset {
  const scheduleYear = resolveTariffScheduleYear(year);
  if (scheduleYear === 2027) {
    return PRESET_MAP_2027.get(id) ?? GRID_TARIFF_PRESETS_2027[0];
  }
  return PRESET_MAP_2026.get(id) ?? GRID_TARIFF_PRESETS[0];
}

/** Resolves a preset to the effective year schedule unless it is a live Eloverblik custom schedule. */
export function resolveGridPresetForYear(
  preset: GridTariffPreset,
  year?: number,
): GridTariffPreset {
  if (preset.isCustomCharges || year === undefined) {
    return preset;
  }
  return getGridTariffPreset(preset.id, year);
}

/** Matches a DataHub GLN or free-text `gridOperatorName` to a built-in `GridOperatorId`. */
export function matchGridOperatorPresetId(params: {
  ownerGlns?: Iterable<string>;
  gridOperatorName?: string;
}): GridOperatorId | null {
  if (params.ownerGlns) {
    for (const rawGln of params.ownerGlns) {
      const cleaned = rawGln.trim();
      const matched = GLN_TO_OPERATOR_ID.get(cleaned);
      if (matched) return matched;
    }
  }
  const name = params.gridOperatorName?.trim();
  if (name) {
    for (const entry of OPERATOR_NAME_PATTERNS) {
      if (entry.re.test(name)) return entry.id;
    }
  }
  return null;
}

/** Returns true for Danish C-tarif 3.0 peak hours (17:00–20:59 local time). */
export function isPeakHour(hour: number): boolean {
  return hour >= 17 && hour <= 20;
}

/** Returns true for Danish winter tariff months (October–March). */
export function isWinterMonth(month: number): boolean {
  return month >= 10 || month <= 3;
}

/**
 * Returns the grid operator energy tariff (DKK/kWh ex. moms) for a DK month (1–12), hour (0–23),
 * and optional calendar `year` (enabling 2027+ schedule & low-load window shifts such as TREFOR 03–06).
 */
export function getGridTariffExMoms(
  preset: GridTariffPreset,
  month: number,
  hour: number,
  year?: number,
): number {
  const active = resolveGridPresetForYear(preset, year);
  const winter = isWinterMonth(month);
  const hourly = winter ? active.winterHourlyRates : active.summerHourlyRates;
  if (hourly && hour >= 0 && hour < hourly.length) {
    const exact = hourly[hour];
    if (typeof exact === "number" && Number.isFinite(exact)) {
      return exact;
    }
  }
  const season = winter ? active.winter : active.summer;
  const lowWindow = winter ? active.winterLowHours : active.summerLowHours;
  const lowStart = lowWindow?.start ?? 0;
  const lowEnd = lowWindow?.end ?? 5;
  if (hour >= lowStart && hour <= lowEnd) {
    return season.low;
  }
  if (isPeakHour(hour)) {
    return season.peak;
  }
  return season.high;
}

/** Returns the effective monthly DSO grid subscription (DKK/month ex. moms) for an optional `year`. */
export function getGridMonthlySubscriptionExMoms(
  preset: GridTariffPreset,
  year?: number,
): number {
  return resolveGridPresetForYear(preset, year).monthlySubscriptionDkkExMoms;
}
