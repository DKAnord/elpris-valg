import { memo, useCallback, useMemo, useState } from "react";
import type { ForecastMonthlyBand, VatMode } from "../../types/domain";
import { dkkExMomsToDisplayDkk, formatKwh, formatMonthKeyDa } from "../uiHelpers";
import {
  CHART_FONT_PX,
  NBSP,
  decimalsForStep,
  formatDa,
  nbsp,
  niceScale,
  pickLabelIndices,
} from "./chartUtils";
import { ChartTooltip, InteractiveChart } from "./InteractiveChart";
import { COLOR_FIX, COLOR_VAR } from "./MonthlyChart";

export const COLOR_STRESS = "#B91C1C"; // red-700
export const DASH_FIXED = "10 3 2 3";
export const DASH_STRESS = "6 4";

interface FanChartProps {
  bands: ForecastMonthlyBand[];
  vatMode: VatMode;
}

const kr = (v: number) => `${formatDa(v, 0)}${NBSP}kr.`;

/** Small inline SVG swatch matching how each series is drawn. */
export function FanLegendSwatch({ kind }: { kind: "band" | "p50" | "fixed" | "stress" }) {
  return (
    <svg width="22" height="10" aria-hidden="true" className="inline-block align-middle">
      {kind === "band" ? (
        <rect x="1" y="1" width="20" height="8" fill={COLOR_VAR} opacity="0.22" />
      ) : (
        <line
          x1="1"
          x2="21"
          y1="5"
          y2="5"
          stroke={kind === "p50" ? COLOR_VAR : kind === "fixed" ? COLOR_FIX : COLOR_STRESS}
          strokeWidth="2.4"
          strokeDasharray={kind === "fixed" ? DASH_FIXED : kind === "stress" ? DASH_STRESS : undefined}
        />
      )}
    </svg>
  );
}

/** Forecast fan chart: P10–P90 band, P50, fixed and 2022 stress per month. */
export const FanChart = memo(function FanChart({ bands, vatMode }: FanChartProps) {
  const [active, setActive] = useState<number | null>(null);
  const n = bands.length;

  const disp = useMemo(
    () =>
      bands.map((b) => ({
        p10: dkkExMomsToDisplayDkk(b.p10VarExMoms, vatMode),
        p50: dkkExMomsToDisplayDkk(b.p50VarExMoms, vatMode),
        p90: dkkExMomsToDisplayDkk(b.p90VarExMoms, vatMode),
        stress: dkkExMomsToDisplayDkk(b.stress2022VarExMoms, vatMode),
        fixed: dkkExMomsToDisplayDkk(b.fixedExMoms, vatMode),
      })),
    [bands, vatMode],
  );

  const scale = useMemo(() => {
    const all = disp.flatMap((d) => [d.p10, d.p50, d.p90, d.stress, d.fixed]);
    return niceScale(0, Math.max(100, ...all), 4);
  }, [disp]);
  const dec = decimalsForStep(scale.step);
  const tickLabel = (v: number) => `${formatDa(v, dec)}${NBSP}kr.`;
  const leftChars = Math.max(...scale.ticks.map((t) => tickLabel(t).length));

  const geometry = useCallback(
    (width: number) => {
      const narrow = width < 480;
      const h = narrow ? 240 : 290;
      const pad = { top: 16, right: 12, bottom: 30, left: Math.round(leftChars * 6.8 + 10) };
      const plotW = Math.max(40, width - pad.left - pad.right);
      const plotH = h - pad.top - pad.bottom;
      return { h, pad, plotW, plotH, xStep: plotW / Math.max(1, n), narrow };
    },
    [leftChars, n],
  );

  const indexFromX = useCallback(
    (x: number, width: number) => {
      if (n === 0) return null;
      const g = geometry(width);
      return Math.max(0, Math.min(n - 1, Math.floor((x - g.pad.left) / g.xStep)));
    },
    [geometry, n],
  );

  const describe = useCallback(
    (i: number) => {
      const d = disp[i];
      return `${formatMonthKeyDa(bands[i].monthKey)}: variabel normalår (P50) ${kr(d.p50)}, interval ${kr(d.p10)} til ${kr(d.p90)}, fastpris ${kr(d.fixed)}, 2022-stresstest ${kr(d.stress)}.`;
    },
    [bands, disp],
  );

  const vatLabel = vatMode === "incl" ? "inkl. moms" : "ekskl. moms";

  const table = useMemo(
    () => ({
      caption: `Prognose pr. måned (ren energipris, ${vatLabel}): variabel (P10, P50, P90, 2022-stress) og fastpris`,
      columns: ["Måned", "P10 billigt år", "P50 normalår", "P90 dyrt år", "2022-stress", "Fastpris"],
      rows: bands.map((b, i) => ({
        key: b.monthKey,
        cells: [
          formatMonthKeyDa(b.monthKey),
          kr(disp[i].p10),
          kr(disp[i].p50),
          kr(disp[i].p90),
          kr(disp[i].stress),
          kr(disp[i].fixed),
        ],
      })),
    }),
    [bands, disp, vatLabel],
  );

  const activeBand = active !== null ? bands[active] : null;

  return (
    <InteractiveChart
      label={`Viftediagram: forventede månedlige energiomkostninger (${vatLabel}) for variabel (P10–P90, P50 og 2022-stresstest) sammenlignet med fastpris`}
      count={n}
      activeIndex={active}
      onActiveChange={setActive}
      indexFromX={indexFromX}
      describe={describe}
      table={table}
      overlay={
        activeBand && active !== null ? (
          <ChartTooltip activeIndex={active} count={n}>
            <p className="font-bold text-slate-900">
              {formatMonthKeyDa(activeBand.monthKey)} · {nbsp(formatKwh(activeBand.kwh, 0))}
            </p>
            <div className="mt-1 space-y-0.5 text-xs">
              <Row label="2022-stress" swatch="stress" value={kr(disp[active].stress)} />
              <Row label="P90 dyrt år" value={kr(disp[active].p90)} />
              <Row label="Fastpris" swatch="fixed" value={kr(disp[active].fixed)} />
              <Row label="P50 normalår" swatch="p50" value={kr(disp[active].p50)} />
              <Row label="P10 billigt år" value={kr(disp[active].p10)} />
            </div>
          </ChartTooltip>
        ) : null
      }
    >
      {(width) => {
        const { h, pad, plotW, plotH, xStep, narrow } = geometry(width);
        const span = Math.max(1e-9, scale.max - scale.min);
        const y = (v: number) => pad.top + plotH - ((v - scale.min) / span) * plotH;
        const x = (i: number) => pad.left + (i + 0.5) * xStep;
        const line = (key: "p50" | "fixed" | "stress") =>
          disp.map((d, i) => `${x(i)},${y(d[key])}`).join(" ");
        const band =
          n >= 2
            ? `${disp.map((d, i) => `${x(i)},${y(d.p90)}`).join(" ")} ${[...disp]
                .map((d, i) => ({ d, i }))
                .reverse()
                .map(({ d, i }) => `${x(i)},${y(d.p10)}`)
                .join(" ")}`
            : "";
        const labelIdx = pickLabelIndices(n, plotW, narrow ? 58 : 64);
        return (
          <svg
            width={width}
            height={h}
            viewBox={`0 0 ${width} ${h}`}
            className="block"
            aria-hidden="true"
            fontSize={CHART_FONT_PX}
          >
            {scale.ticks.map((t) => (
              <g key={t}>
                <line
                  x1={pad.left}
                  x2={pad.left + plotW}
                  y1={y(t)}
                  y2={y(t)}
                  stroke="#E2E8F0"
                  strokeDasharray={t === 0 ? undefined : "3 3"}
                />
                <text x={pad.left - 6} y={y(t) + 4} textAnchor="end" fill="#475569">
                  {tickLabel(t)}
                </text>
              </g>
            ))}
            {band && <polygon points={band} fill={COLOR_VAR} opacity="0.16" />}
            {n > 0 && (
              <>
                <polyline fill="none" stroke={COLOR_STRESS} strokeWidth="2" strokeDasharray={DASH_STRESS} points={line("stress")} />
                <polyline fill="none" stroke={COLOR_FIX} strokeWidth="2.4" strokeDasharray={DASH_FIXED} points={line("fixed")} />
                <polyline fill="none" stroke={COLOR_VAR} strokeWidth="2.6" points={line("p50")} />
              </>
            )}
            {active !== null && disp[active] && (
              <g>
                <line x1={x(active)} x2={x(active)} y1={pad.top} y2={pad.top + plotH} stroke="#64748B" strokeDasharray="3 3" />
                <circle cx={x(active)} cy={y(disp[active].p50)} r="4" fill={COLOR_VAR} stroke="#fff" strokeWidth="1.8" />
                <rect x={x(active) - 4} y={y(disp[active].fixed) - 4} width="8" height="8" fill={COLOR_FIX} stroke="#fff" strokeWidth="1.5" />
                <path
                  d={`M ${x(active)} ${y(disp[active].stress) - 5} l 5 9 l -10 0 z`}
                  fill={COLOR_STRESS}
                  stroke="#fff"
                  strokeWidth="1.2"
                />
              </g>
            )}
            {labelIdx.map((i) => {
              const rawX = x(i);
              const isNearRight = rawX + 26 > width;
              const isNearLeft = rawX - 26 < 0;
              const anchor = isNearRight ? "end" : isNearLeft ? "start" : "middle";
              const xPos = isNearRight
                ? Math.min(width - 2, pad.left + plotW)
                : isNearLeft
                  ? Math.max(2, pad.left)
                  : rawX;
              return (
                <text
                  key={`fl-${bands[i].monthKey}`}
                  x={xPos}
                  y={h - 10}
                  textAnchor={anchor}
                  fill="#475569"
                >
                  {formatMonthKeyDa(bands[i].monthKey).replace(" ", NBSP)}
                </text>
              );
            })}
          </svg>
        );
      }}
    </InteractiveChart>
  );
});

function Row({
  label,
  value,
  swatch,
}: {
  label: string;
  value: string;
  swatch?: "p50" | "fixed" | "stress";
}) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-slate-700">
        {swatch ? <FanLegendSwatch kind={swatch} /> : <span className="inline-block w-[22px]" />} {label}:
      </span>
      <span className="font-semibold text-slate-900">{value}</span>
    </div>
  );
}
