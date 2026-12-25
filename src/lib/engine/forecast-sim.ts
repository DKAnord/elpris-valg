import type {
  ForecastMonthlyBand,
  ForecastScenario,
  PriceArea,
} from "../../types/domain.ts";
import { TIE_THRESHOLD_DKK_EX_MOMS } from "./dk-rates.ts";
import {
  boxMuller,
  clamp,
  getStress2022Multiple,
  hashSeed,
  mulberry32,
  quantileSorted,
} from "./forecast-helpers.ts";
import type { EmpiricalForecastProfile } from "./forecast-profile.ts";

export const MONTE_CARLO_PATHS = 600;
const BLOCK_LENGTH_MONTHS = 3;
const LEVEL_SIGMA_INITIAL = 0.22;
const LEVEL_SIGMA_PER_SQRT_YEAR = 0.3;
const LEVEL_LOG_MIN = -1.4;
const LEVEL_LOG_MAX = 1.6;

export interface MonthPlan {
  monthIndex: number;
  monthKey: string;
  label: string;
  year: number;
  month: number;
  kwh: number;
  captureFactor: number;
  effectiveCaptureFactor: number;
  baseSpotFactor: number;
  gridAndTaxExMoms: number;
  fixedEnergyExMoms: number;
  varSubExMoms: number;
  surchargeExMoms: number;
  elafgiftExMoms: number;
}

export interface SimulationOutcome {
  scenarios: ForecastScenario[];
  monthlyBands: ForecastMonthlyBand[];
  meanPathVar: number;
  meanSimulatedSpotExMoms: number;
  probVariableWinsPct: number;
  p90VarTotal: number;
  stress2022VarTotal: number;
  totalFixedEnergy: number;
  totalGridAndTax: number;
  avgSpotQuantilesExMoms: { p10: number; p50: number; p90: number };
}

/**
 * Runs 600 deterministic block-bootstrap / AR(1) Monte Carlo paths + 2022 stress path
 * over the prepared monthly plans.
 */
export function simulateForecastPaths(params: {
  seedKey: string;
  horizonMonths: 12 | 24;
  anchor: number;
  area: PriceArea;
  monthPlans: MonthPlan[];
  profile: EmpiricalForecastProfile;
}): SimulationOutcome {
  const { seedKey, horizonMonths, anchor, area, monthPlans, profile } = params;
  const {
    histLogResiduals,
    useEmpiricalBootstrap,
    stationarySigma,
    arPhi,
    arInnovStd,
  } = profile;

  const rand = mulberry32(hashSeed(seedKey));
  const rawMultipliers = Array.from(
    { length: horizonMonths },
    () => new Float64Array(MONTE_CARLO_PATHS),
  );
  const monthRawMean = new Float64Array(horizonMonths);
  const levelMonthlyStep = LEVEL_SIGMA_PER_SQRT_YEAR / Math.sqrt(12);

  for (let p = 0; p < MONTE_CARLO_PATHS; p++) {
    let arState = boxMuller(rand) * stationarySigma;
    let blockRemaining = 0;
    let blockIdx = 0;
    let levelLog = boxMuller(rand) * LEVEL_SIGMA_INITIAL;

    for (let m = 0; m < horizonMonths; m++) {
      levelLog += boxMuller(rand) * levelMonthlyStep;
      let logShock: number;
      if (useEmpiricalBootstrap) {
        if (blockRemaining <= 0) {
          blockIdx = Math.floor(rand() * histLogResiduals.length);
          blockRemaining = BLOCK_LENGTH_MONTHS;
        }
        const empShock = histLogResiduals[blockIdx % histLogResiduals.length];
        blockIdx += 1;
        blockRemaining -= 1;
        logShock = clamp(empShock + boxMuller(rand) * 0.14, -0.85, 1.15);
      } else {
        arState = arPhi * arState + arInnovStd * boxMuller(rand);
        logShock = clamp(arState, -0.85, 1.15);
      }

      const rawMult = Math.exp(logShock + clamp(levelLog, LEVEL_LOG_MIN, LEVEL_LOG_MAX));
      rawMultipliers[m][p] = rawMult;
      monthRawMean[m] += rawMult;
    }
  }

  for (let m = 0; m < horizonMonths; m++) {
    monthRawMean[m] = monthRawMean[m] > 0 ? monthRawMean[m] / MONTE_CARLO_PATHS : 1;
  }

  const pathVarTotals = new Float64Array(MONTE_CARLO_PATHS);
  const pathAvgSpots = new Float64Array(MONTE_CARLO_PATHS);
  const monthPathVar = Array.from(
    { length: horizonMonths },
    () => new Float64Array(MONTE_CARLO_PATHS),
  );

  let totalFixedEnergy = 0;
  let totalGridAndTax = 0;
  for (const plan of monthPlans) {
    totalFixedEnergy += plan.fixedEnergyExMoms;
    totalGridAndTax += plan.gridAndTaxExMoms;
  }

  let variableWinsCount = 0;
  let pathVarSum = 0;
  let allSpotSum = 0;

  for (let p = 0; p < MONTE_CARLO_PATHS; p++) {
    let totalVar = 0;
    let spotSum = 0;

    for (let m = 0; m < horizonMonths; m++) {
      const plan = monthPlans[m];
      const normMult = rawMultipliers[m][p] / monthRawMean[m];
      const monthlySpot = Math.max(0.02, anchor * plan.baseSpotFactor * normMult);
      const varMonthCost =
        plan.kwh * (monthlySpot * plan.effectiveCaptureFactor + plan.surchargeExMoms) +
        plan.varSubExMoms;

      monthPathVar[m][p] = varMonthCost;
      totalVar += varMonthCost;
      spotSum += monthlySpot;
    }

    pathVarTotals[p] = totalVar;
    pathAvgSpots[p] = spotSum / horizonMonths;
    pathVarSum += totalVar;
    allSpotSum += spotSum;
    const pathDiff = totalFixedEnergy - totalVar;
    if (Math.abs(pathDiff) < TIE_THRESHOLD_DKK_EX_MOMS) {
      variableWinsCount += 0.5;
    } else if (pathDiff > 0) {
      variableWinsCount += 1;
    }
  }

  const meanSimulatedSpotExMoms = allSpotSum / (MONTE_CARLO_PATHS * horizonMonths);
  const pathOrder = Array.from({ length: MONTE_CARLO_PATHS }, (_, i) => i).sort(
    (a, b) => pathVarTotals[a] - pathVarTotals[b],
  );
  const sortedVarTotals = pathOrder.map((idx) => pathVarTotals[idx]);
  const sortedAvgSpots = pathOrder.map((idx) => pathAvgSpots[idx]);

  const p10VarTotal = quantileSorted(sortedVarTotals, 0.1);
  const p50VarTotal = quantileSorted(sortedVarTotals, 0.5);
  const p90VarTotal = quantileSorted(sortedVarTotals, 0.9);
  const p10AvgSpot = quantileSorted(sortedAvgSpots, 0.1);
  const p50AvgSpot = quantileSorted(sortedAvgSpots, 0.5);
  const p90AvgSpot = quantileSorted(sortedAvgSpots, 0.9);
  const independentAvgSpots = Float64Array.from(pathAvgSpots).sort();
  const avgSpotQuantilesExMoms = {
    p10: quantileSorted(independentAvgSpots, 0.1),
    p50: quantileSorted(independentAvgSpots, 0.5),
    p90: quantileSorted(independentAvgSpots, 0.9),
  };

  const monthlyBands: ForecastMonthlyBand[] = [];
  let stress2022VarTotal = 0;
  let stress2022SpotSum = 0;

  for (let m = 0; m < horizonMonths; m++) {
    const plan = monthPlans[m];
    const sortedMonth = Array.from(monthPathVar[m]).sort((a, b) => a - b);
    const p10Month = quantileSorted(sortedMonth, 0.1);
    const p50Month = quantileSorted(sortedMonth, 0.5);
    const p90Month = quantileSorted(sortedMonth, 0.9);

    const stressSpot = anchor * getStress2022Multiple(plan.month, area);
    const stressMonthVar =
      plan.kwh * (stressSpot * plan.effectiveCaptureFactor + plan.surchargeExMoms) +
      plan.varSubExMoms;

    stress2022VarTotal += stressMonthVar;
    stress2022SpotSum += stressSpot;

    monthlyBands.push({
      monthIndex: m,
      monthKey: plan.monthKey,
      label: plan.label,
      kwh: plan.kwh,
      p10VarExMoms: p10Month,
      p50VarExMoms: p50Month,
      p90VarExMoms: p90Month,
      stress2022VarExMoms: stressMonthVar,
      fixedExMoms: plan.fixedEnergyExMoms,
    });
  }

  const scenarios: ForecastScenario[] = [
    {
      id: "p10",
      label: "Lavt scenarie (P10)",
      subtitle: "Milde vintre, meget vind og billige spotpriser",
      variableEnergyExMoms: p10VarTotal,
      fixedEnergyExMoms: totalFixedEnergy,
      gridAndTaxExMoms: totalGridAndTax,
      variableFullExMoms: p10VarTotal + totalGridAndTax,
      fixedFullExMoms: totalFixedEnergy + totalGridAndTax,
      diffExMoms: totalFixedEnergy - p10VarTotal,
      avgSpotExMoms: p10AvgSpot,
    },
    {
      id: "p50",
      label: "Midterscenarie (P50)",
      subtitle: "Mest sandsynlige forløb omkring dit spot-anker",
      variableEnergyExMoms: p50VarTotal,
      fixedEnergyExMoms: totalFixedEnergy,
      gridAndTaxExMoms: totalGridAndTax,
      variableFullExMoms: p50VarTotal + totalGridAndTax,
      fixedFullExMoms: totalFixedEnergy + totalGridAndTax,
      diffExMoms: totalFixedEnergy - p50VarTotal,
      avgSpotExMoms: p50AvgSpot,
    },
    {
      id: "p90",
      label: "Højt scenarie (P90)",
      subtitle: "Kold vinter og dyr gas/vindstille perioder",
      variableEnergyExMoms: p90VarTotal,
      fixedEnergyExMoms: totalFixedEnergy,
      gridAndTaxExMoms: totalGridAndTax,
      variableFullExMoms: p90VarTotal + totalGridAndTax,
      fixedFullExMoms: totalFixedEnergy + totalGridAndTax,
      diffExMoms: totalFixedEnergy - p90VarTotal,
      avgSpotExMoms: p90AvgSpot,
    },
    {
      id: "stress2022",
      label: "2022-stresstest",
      subtitle:
        "Faktiske 2022-månedspriser som multiplum af 2021-snittet (≈2,5×), skaleret til dit spot-anker",
      variableEnergyExMoms: stress2022VarTotal,
      fixedEnergyExMoms: totalFixedEnergy,
      gridAndTaxExMoms: totalGridAndTax,
      variableFullExMoms: stress2022VarTotal + totalGridAndTax,
      fixedFullExMoms: totalFixedEnergy + totalGridAndTax,
      diffExMoms: totalFixedEnergy - stress2022VarTotal,
      avgSpotExMoms: stress2022SpotSum / horizonMonths,
    },
  ];

  return {
    scenarios,
    monthlyBands,
    meanPathVar: pathVarSum / MONTE_CARLO_PATHS,
    meanSimulatedSpotExMoms,
    probVariableWinsPct: (variableWinsCount / MONTE_CARLO_PATHS) * 100,
    p90VarTotal,
    stress2022VarTotal,
    totalFixedEnergy,
    totalGridAndTax,
    avgSpotQuantilesExMoms,
  };
}
