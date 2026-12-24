import { normalizeArray } from "./forecast-helpers";

/** Average = 1.000 Danish household electricity seasonality across months 1..12. */
export const DK_CONSUMPTION_SEASON_WEIGHTS = [
  1.22, 1.15, 1.07, 0.94, 0.86, 0.81, 0.78, 0.83, 0.91, 1.02, 1.14, 1.27,
] as const;

/** Monthly heating share for an air-to-water heat pump (sums to 1.00; Oct–Mar = 86%). */
export const HEAT_PUMP_MONTH_SHARES = [
  0.16, 0.14, 0.11, 0.06, 0.02, 0.01, 0.01, 0.01, 0.03, 0.09, 0.16, 0.2,
] as const;

/** Monthly solar generation share in Denmark (sums to 1.00). */
export const SOLAR_MONTH_SHARES = [
  0.02, 0.04, 0.08, 0.12, 0.15, 0.16, 0.15, 0.12, 0.08, 0.05, 0.02, 0.01,
] as const;

/** Uncontrolled evening EV charging weights (17–21 DK hours, sums to 1.00). */
export const EV_EVENING_HOUR_WEIGHTS: Record<number, number> = {
  17: 0.25,
  18: 0.3,
  19: 0.23,
  20: 0.14,
  21: 0.08,
};

/** Solar + battery shaving weights across midday (09–16) and evening peak (17–20), sums to 1.00. */
export const SOLAR_BATTERY_HOUR_WEIGHTS: Record<number, number> = {
  9: 0.06,
  10: 0.08,
  11: 0.1,
  12: 0.11,
  13: 0.11,
  14: 0.09,
  15: 0.06,
  16: 0.04,
  17: 0.1,
  18: 0.1,
  19: 0.09,
  20: 0.06,
};

/** Typical Danish hourly spot factor fallback (mean = 1.00) when short history is supplied. */
export const DEFAULT_WINTER_SPOT_SHAPE = [
  0.72, 0.68, 0.66, 0.67, 0.72, 0.85, 1.06, 1.22, 1.2, 1.1, 1.03, 0.98, 0.95,
  0.94, 0.97, 1.08, 1.28, 1.45, 1.39, 1.22, 1.06, 0.95, 0.84, 0.78,
] as const;

export const DEFAULT_SUMMER_SPOT_SHAPE = [
  0.84, 0.79, 0.77, 0.77, 0.82, 0.93, 1.08, 1.1, 0.98, 0.84, 0.73, 0.66, 0.61,
  0.62, 0.69, 0.84, 1.08, 1.32, 1.44, 1.41, 1.27, 1.14, 1.0, 0.9,
] as const;

export const HEAT_PUMP_HOUR_WEIGHTS = normalizeArray([
  0.88, 0.86, 0.86, 0.86, 0.9, 1.02, 1.12, 1.15, 1.1, 0.98, 0.94, 0.94, 0.94,
  0.95, 0.97, 1.04, 1.12, 1.16, 1.14, 1.08, 1.01, 0.96, 0.93, 0.9,
]);
