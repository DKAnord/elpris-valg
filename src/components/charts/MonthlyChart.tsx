import { memo, useCallback, useId, useMemo, useState } from "react";
import type {
  BillViewMode,
  MonthlyComparisonRow,
  VatMode,
} from "../../types/domain";
import { formatOre } from "../../lib/engine/dk-rates";
import {
  dkkExMomsToDisplayDkk,
  formatKwh,
  formatMonthKeyDa,
} from "../uiHelpers";
import {
  CHART_FONT_PX,
  NBSP,
  decimalsForStep,
  formatDa,
  formatSignedKr,
  nbsp,
  niceScale,
  pickLabelIndices,
} from "./chartUtils";
import { ChartTooltip, InteractiveChart } from "./InteractiveChart";

export type MonthlyMode = "monthly" | "cumulative";

export const COLOR_VAR = "#047857"; // emerald-700 (AA on white)
export const COLOR_FIX = "#1D4ED8"; // blue-700

interface MonthlyChartProps {
  rows: MonthlyComparisonRow[];
  billView: BillViewMode;
  vatMode: VatMode;
  mode: MonthlyMode;
}

function kr(v: number): string {
  return `${formatDa(v, 0)}${NBSP}kr.`;
}

/** Monthly variable vs fixed bars, or cumulative difference line. */
export const MonthlyChart = memo(function MonthlyChart({
  rows,
  billView,
  vatMode,
  mode,
}: MonthlyChartProps) {
  const [active, setActive] = useState<number | null>(null);
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");

  const stats = useMemo(() => {
    const varVals = rows.map((m) =>
      dkkExMomsToDisplayDkk(
        billView === "full" ? m.variableFullExMoms : m.variableEnergyExMoms,
        vatMode,
      ),
    );
    const fixVals = rows.map((m) =>
      dkkExMomsToDisplayDkk(
        billView === "full" ? m.fixedFullExMoms : m.fixedEnergyExMoms,
        vatMode,
      ),
    );
    const cumVals = rows.map((m) =>
      dkkExMomsToDisplayDkk(m.cumulativeDiffExMoms, vatMode),
    );
    const barScale = niceScale(0, Math.max(100, ...varVals, ...fixVals), 4);
    const cumScale = niceScale(
      Math.min(0, ...cumVals),
      Math.max(0, ...cumVals, 1),
      4,
    );
    return { varVals, fixVals, cumVals, barScale, cumScale };
  }, [rows, billView, vatMode]);

  const scale = mode === "monthly" ? stats.barScale : stats.cumScale;
  const tickDecimals = decimalsForStep(scale.step);
  const maxTickChars = Math.max(
    ...scale.ticks.map((t) => kr(t).length),
    4,
  );

  const n = rows.length;

  const geometry = useCallback(
    (width: number) => {
      const narrow = width < 480;
      const h = narrow ? 230 : 280;
      const pad = {
        top: 22,
        right: 10,
        bottom: 30,
        left: Math.round(maxTickChars * 6.8 + 10),
      };
      const plotW = Math.max(40, width - pad.left - pad.right);
      const plotH = h - pad.top - pad.bottom;
      const xStep = plotW / Math.max(1, n);
      return { h, pad, plotW, plotH, xStep, narrow };
    },
    [maxTickChars, n],
  );

  const describe = useCallback(
    (i: number) => {
      const r = rows[i];
      if (mode === "monthly") {
        return nbsp(
          `${formatMonthKeyDa(r.monthKey)}: variabel ${kr(stats.varVals[i])}, fastpris ${kr(stats.fixVals[i])}.`,
        );
      }
      const v = stats.cumVals[i];
      return `${formatMonthKeyDa(r.monthKey)}: samlet forskel ${formatSignedKr(v)} – ${
        v >= 0 ? "variabel billigst indtil nu" : "fastpris billigst indtil nu"
      }.`;
    },
    [rows, mode, stats],
  );

  const vatLabel = vatMode === "incl" ? "inkl. moms" : "ekskl. moms";
  const viewLabel = billView === "full" ? "fuld elregning" : "ren elpris";

  const table = useMemo(
    () => ({
      caption:
        mode === "monthly"
          ? `Månedlige omkostninger (${viewLabel}, ${vatLabel}), variabel og fastpris`
          : `Samlet forskel over tid (${vatLabel}; plus = variabel billigst)`,
      columns:
        mode === "monthly"
          ? ["Måned", "Variabel", "Fastpris"]
          : ["Måned", "Samlet forskel"],
      rows: rows.map((r, i) => ({
        key: r.monthKey,
        cells:
          mode === "monthly"
            ? [formatMonthKeyDa(r.monthKey), kr(stats.varVals[i]), kr(stats.fixVals[i])]
            : [formatMonthKeyDa(r.monthKey), formatSignedKr(stats.cumVals[i])],
      })),
    }),
    [rows, mode, stats, viewLabel, vatLabel],
  );

  const activeRow = active !== null ? rows[active] : null;
  const indexFromX = useCallback(
    (x: number, width: number) => {
      if (n === 0) return null;
      const g = geometry(width);
      const idx = Math.floor((x - g.pad.left) / g.xStep);
      return Math.max(0, Math.min(n - 1, idx));
    },
    [n, geometry],
  );

  return (
    <InteractiveChart
      label={
        mode === "monthly"
          ? `Søjlediagram: månedlige omkostninger (${viewLabel}, ${vatLabel}) for variabel og fastpris`
          : `Kurvediagram: samlet forskel over tid (${vatLabel}) mellem variabel og fastpris`
      }
      count={n}
      activeIndex={active}
      onActiveChange={setActive}
      indexFromX={indexFromX}
      describe={describe}
      table={table}
      overlay={
        activeRow && active !== null ? (
          <ChartTooltip activeIndex={active} count={n}>
            <p className="font-bold text-slate-900">
              {formatMonthKeyDa(activeRow.monthKey)} · {nbsp(formatKwh(activeRow.kwh, 0))}
            </p>
            <div className="mt-1 space-y-0.5 text-xs">
              <div className="flex justify-between gap-2">
                <span className="font-medium text-emerald-800">■ Variabel:</span>
                <span className="font-semibold text-slate-900">{kr(stats.varVals[active])}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="font-medium text-blue-800">▨ Fastpris:</span>
                <span className="font-semibold text-slate-900">{kr(stats.fixVals[active])}</span>
              </div>
              <div className="flex justify-between gap-2 border-t border-slate-100 pt-1">
                <span className="text-slate-600">Samlet forskel:</span>
                <span className="font-bold text-slate-900">
                  {formatSignedKr(stats.cumVals[active])}
                </span>
              </div>
              <p className="text-[11px] text-slate-600">
                {stats.cumVals[active] >= 0
                  ? "Variabel billigst indtil nu"
                  : "Fastpris billigst indtil nu"}
              </p>
              <div className="flex justify-between gap-2 text-slate-600">
                <span>Vægtet spot:</span>
                <span>{nbsp(formatOre(activeRow.weightedSpotExMoms, vatMode, 1))}</span>
              </div>
            </div>
          </ChartTooltip>
        ) : null
      }
    >
      {(width) => {
        const g = geometry(width);
        const { h, pad, plotW, plotH, xStep, narrow } = g;
        const span = Math.max(1e-9, scale.max - scale.min);
        const y = (v: number) => pad.top + plotH - ((v - scale.min) / span) * plotH;
        const y0 = y(0);
        const labelIdx = pickLabelIndices(n, plotW, narrow ? 58 : 64);
        const patternId = `fixhatch-${uid}`;
        const clipA = `cumA-${uid}`;
        const clipB = `cumB-${uid}`;

        const pts = stats.cumVals.map((v, i) => ({
          x: pad.left + (i + 0.5) * xStep,
          y: y(v),
        }));
        const poly = pts.map((p) => `${p.x},${p.y}`).join(" ");
        const area =
          pts.length > 1
            ? `M ${pts[0].x},${y0} ` +
              pts.map((p) => `L ${p.x},${p.y}`).join(" ") +
              ` L ${pts[pts.length - 1].x},${y0} Z`
            : "";

        return (
          <svg
            width={width}
            height={h}
            viewBox={`0 0 ${width} ${h}`}
            className="block"
            aria-hidden="true"
            fontSize={CHART_FONT_PX}
          >
            <defs>
              <pattern
                id={patternId}
                patternUnits="userSpaceOnUse"
                width="5"
                height="5"
                patternTransform="rotate(45)"
              >
                <rect width="5" height="5" fill={COLOR_FIX} opacity="0.55" />
                <line x1="0" y1="0" x2="0" y2="5" stroke={COLOR_FIX} strokeWidth="2.6" />
              </pattern>
              <clipPath id={clipA}>
                <rect x={pad.left} y={pad.top} width={plotW} height={Math.max(0, y0 - pad.top)} />
              </clipPath>
              <clipPath id={clipB}>
                <rect x={pad.left} y={y0} width={plotW} height={Math.max(0, pad.top + plotH - y0)} />
              </clipPath>
            </defs>

            {scale.ticks.map((t) => (
              <g key={t}>
                <line
                  x1={pad.left}
                  x2={pad.left + plotW}
                  y1={y(t)}
                  y2={y(t)}
                  stroke={t === 0 ? "#334155" : "#E2E8F0"}
                  strokeWidth={t === 0 ? 1.2 : 1}
                  strokeDasharray={t === 0 ? undefined : "3 3"}
                />
                <text x={pad.left - 6} y={y(t) + 4} textAnchor="end" fill="#475569">
                  {`${formatDa(t, tickDecimals)}${NBSP}kr.`}
                </text>
              </g>
            ))}

            {mode === "monthly" ? (
              rows.map((row, i) => {
                const gx = pad.left + i * xStep;
                const barW = Math.max(2, Math.min(18, xStep * 0.36));
                const gap = Math.min(3, xStep * 0.08);
                const lx = gx + (xStep - (barW * 2 + gap)) / 2;
                const rx = lx + barW + gap;
                const dim = active !== null && active !== i;
                const vv = stats.varVals[i];
                const fv = stats.fixVals[i];
                return (
                  <g key={row.monthKey} opacity={dim ? 0.45 : 1}>
                    {active === i && (
                      <rect x={gx} y={pad.top} width={xStep} height={plotH} fill="#F1F5F9" />
                    )}
                    <rect x={lx} y={y(vv)} width={barW} height={Math.max(0, y0 - y(vv))} rx={2} fill={COLOR_VAR} />
                    <rect
                      x={rx}
                      y={y(fv)}
                      width={barW}
                      height={Math.max(0, y0 - y(fv))}
                      rx={2}
                      fill={`url(#${patternId})`}
                      stroke={COLOR_FIX}
                      strokeWidth="1"
                    />
                  </g>
                );
              })
            ) : (
              <g>
                {area && (
                  <>
                    <path d={area} fill={COLOR_VAR} opacity="0.16" clipPath={`url(#${clipA})`} />
                    <path d={area} fill={COLOR_FIX} opacity="0.16" clipPath={`url(#${clipB})`} />
                  </>
                )}
                {poly && (
                  <>
                    <polyline fill="none" stroke={COLOR_VAR} strokeWidth="2.4" points={poly} clipPath={`url(#${clipA})`} />
                    <polyline
                      fill="none"
                      stroke={COLOR_FIX}
                      strokeWidth="2.4"
                      strokeDasharray="6 3"
                      points={poly}
                      clipPath={`url(#${clipB})`}
                    />
                  </>
                )}
                {scale.max > 0 && (
                  <text x={pad.left + 6} y={pad.top + 12} fill="#065F46" fontWeight={600}>
                    ↑ Variabel billigst
                  </text>
                )}
                {scale.min < 0 && (
                  <text x={pad.left + 6} y={pad.top + plotH - 6} fill="#1E3A8A" fontWeight={600}>
                    ↓ Fastpris billigst
                  </text>
                )}
                {active !== null && pts[active] && (
                  <>
                    <line
                      x1={pts[active].x}
                      x2={pts[active].x}
                      y1={pad.top}
                      y2={pad.top + plotH}
                      stroke="#64748B"
                      strokeDasharray="3 3"
                    />
                    <circle
                      cx={pts[active].x}
                      cy={pts[active].y}
                      r="4.5"
                      fill={stats.cumVals[active] >= 0 ? COLOR_VAR : COLOR_FIX}
                      stroke="#FFFFFF"
                      strokeWidth="2"
                    />
                  </>
                )}
              </g>
            )}

            {labelIdx.map((i) => {
              const rawX = pad.left + (i + 0.5) * xStep;
              const isNearRight = rawX + 26 > width;
              const isNearLeft = rawX - 26 < 0;
              const anchor = isNearRight ? "end" : isNearLeft ? "start" : "middle";
              const xPos = isNearRight ? Math.min(width - 2, pad.left + plotW) : isNearLeft ? Math.max(2, pad.left) : rawX;
              return (
                <text
                  key={`lbl-${rows[i].monthKey}`}
                  x={xPos}
                  y={h - 10}
                  textAnchor={anchor}
                  fill="#475569"
                >
                  {formatMonthKeyDa(rows[i].monthKey).replace(" ", NBSP)}
                </text>
              );
            })}
          </svg>
        );
      }}
    </InteractiveChart>
  );
});
