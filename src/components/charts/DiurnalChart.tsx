import { memo, useCallback, useMemo, useState } from "react";
import type { DiurnalHourRow, VatMode } from "../../types/domain";
import { formatOre } from "../../lib/engine/dk-rates";
import { dkkExMomsToDisplayOre } from "../uiHelpers";
import {
  CHART_FONT_PX,
  CHART_FONT_SMALL_PX,
  NBSP,
  decimalsForStep,
  formatDa,
  nbsp,
  niceScale,
} from "./chartUtils";
import { ChartTooltip, InteractiveChart } from "./InteractiveChart";
import { COLOR_VAR } from "./MonthlyChart";

const COLOR_PEAK = "#B45309"; // amber-700
const COLOR_SPOT = "#0F172A";

interface DiurnalChartProps {
  diurnal: DiurnalHourRow[];
  vatMode: VatMode;
}

const hh = (h: number) => String(h).padStart(2, "0");

/** Average consumption per hour (bars) + average spot price (line). */
export const DiurnalChart = memo(function DiurnalChart({
  diurnal,
  vatMode,
}: DiurnalChartProps) {
  const [active, setActive] = useState<number | null>(null);

  const rows = useMemo(
    () => [...diurnal].sort((a, b) => a.dkHour - b.dkHour),
    [diurnal],
  );

  const stats = useMemo(() => {
    const spots = rows.map((d) => dkkExMomsToDisplayOre(d.avgSpotExMoms, vatMode));
    const kwhScale = niceScale(0, Math.max(0.2, ...rows.map((d) => d.avgKwh)), 3);
    const spotScale = niceScale(Math.min(0, ...spots), Math.max(20, ...spots), 3);
    return { spots, kwhScale, spotScale };
  }, [rows, vatMode]);

  const kwhDec = decimalsForStep(stats.kwhScale.step);
  const spotDec = decimalsForStep(stats.spotScale.step);
  const leftLabel = (v: number) => `${formatDa(v, kwhDec)}${NBSP}kWh`;
  const rightLabel = (v: number) => `${formatDa(v, spotDec)}${NBSP}øre`;
  const leftChars = Math.max(...stats.kwhScale.ticks.map((t) => leftLabel(t).length));
  const rightChars = Math.max(...stats.spotScale.ticks.map((t) => rightLabel(t).length));

  const geometry = useCallback(
    (width: number) => {
      const narrow = width < 480;
      const h = narrow ? 230 : 260;
      const pad = {
        top: 26,
        right: Math.round(rightChars * 6.8 + 8),
        bottom: 30,
        left: Math.round(leftChars * 6.8 + 8),
      };
      const plotW = Math.max(48, width - pad.left - pad.right);
      const plotH = h - pad.top - pad.bottom;
      return { h, pad, plotW, plotH, xStep: plotW / 24, narrow };
    },
    [leftChars, rightChars],
  );

  const indexFromX = useCallback(
    (x: number, width: number) => {
      if (rows.length === 0) return null;
      const g = geometry(width);
      const idx = Math.floor((x - g.pad.left) / g.xStep);
      return Math.max(0, Math.min(rows.length - 1, idx));
    },
    [geometry, rows.length],
  );

  const describe = useCallback(
    (i: number) => {
      const d = rows[i];
      return nbsp(
        `Kl. ${hh(d.dkHour)}${d.isPeak ? " (kogespids)" : ""}: ${formatDa(d.avgKwh, 2)} kWh i gennemsnit, spotpris ${formatOre(d.avgSpotExMoms, vatMode, 1)}, nettarif ${formatOre(d.avgGridTariffExMoms, vatMode, 1)}.`,
      );
    },
    [rows, vatMode],
  );

  const vatLabel = vatMode === "incl" ? "inkl. moms" : "ekskl. moms";

  const table = useMemo(
    () => ({
      caption: `Døgnprofil: gennemsnitligt forbrug og spotpris pr. time (${vatLabel})`,
      columns: ["Time", "Gns. forbrug", "Spotpris", "Nettarif"],
      rows: rows.map((d) => ({
        key: String(d.dkHour),
        cells: [
          `Kl. ${hh(d.dkHour)}${d.isPeak ? " (kogespids)" : ""}`,
          nbsp(`${formatDa(d.avgKwh, 2)} kWh`),
          nbsp(formatOre(d.avgSpotExMoms, vatMode, 1)),
          nbsp(formatOre(d.avgGridTariffExMoms, vatMode, 1)),
        ],
      })),
    }),
    [rows, vatMode, vatLabel],
  );

  const activeRow = active !== null ? rows[active] : null;

  return (
    <InteractiveChart
      label={`Døgnprofil: forbrug i kWh og spotpris (${vatLabel}) pr. time fra kl. 00 til 24, kogespids kl. 17–21`}
      count={rows.length}
      activeIndex={active}
      onActiveChange={setActive}
      indexFromX={indexFromX}
      describe={describe}
      table={table}
      overlay={
        activeRow && active !== null ? (
          <ChartTooltip activeIndex={active} count={rows.length} widthClass="w-52">
            <p className="font-bold text-slate-900">
              Kl. {hh(activeRow.dkHour)}:00–{hh(activeRow.dkHour)}:59
              {activeRow.isPeak ? " (kogespids)" : ""}
            </p>
            <div className="mt-1 space-y-0.5 text-xs">
              <div className="flex justify-between gap-2">
                <span className="text-slate-600">Gns. forbrug:</span>
                <span className="font-semibold text-slate-900">
                  {nbsp(`${formatDa(activeRow.avgKwh, 2)} kWh`)}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-600">Spotpris:</span>
                <span className="font-semibold text-slate-900">
                  {nbsp(formatOre(activeRow.avgSpotExMoms, vatMode, 1))}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-600">Nettarif:</span>
                <span className="font-semibold text-amber-900">
                  {nbsp(formatOre(activeRow.avgGridTariffExMoms, vatMode, 1))}
                </span>
              </div>
            </div>
          </ChartTooltip>
        ) : null
      }
    >
      {(width) => {
        const { h, pad, plotW, plotH, xStep, narrow } = geometry(width);
        const ks = stats.kwhScale;
        const ss = stats.spotScale;
        const yK = (v: number) => pad.top + plotH - ((v - ks.min) / Math.max(1e-9, ks.max - ks.min)) * plotH;
        const yS = (v: number) => pad.top + plotH - ((v - ss.min) / Math.max(1e-9, ss.max - ss.min)) * plotH;
        const hourTicks = narrow ? [0, 6, 12, 17, 21, 24] : [0, 3, 6, 9, 12, 15, 17, 21, 24];
        const line = rows
          .map((d, i) => `${pad.left + (d.dkHour + 0.5) * xStep},${yS(stats.spots[i])}`)
          .join(" ");
        const bandX = pad.left + 17 * xStep;
        const bandW = 4 * xStep;
        return (
          <svg
            width={width}
            height={h}
            viewBox={`0 0 ${width} ${h}`}
            className="block"
            aria-hidden="true"
            fontSize={CHART_FONT_PX}
          >
            {/* Kogespids 17:00–20:59 (4 hour slots) */}
            <rect x={bandX} y={pad.top} width={bandW} height={plotH} fill="#FEF3C7" />
            <text
              x={bandX + bandW / 2}
              y={pad.top - 8}
              textAnchor="middle"
              fill="#92400E"
              fontWeight={600}
              fontSize={CHART_FONT_SMALL_PX}
            >
              {narrow ? "Kogespids" : "Kogespids 17–21"}
            </text>

            {ks.ticks.map((t) => (
              <g key={`k-${t}`}>
                <line
                  x1={pad.left}
                  x2={pad.left + plotW}
                  y1={yK(t)}
                  y2={yK(t)}
                  stroke="#E2E8F0"
                  strokeDasharray={t === 0 ? undefined : "3 3"}
                />
                <text x={pad.left - 6} y={yK(t) + 4} textAnchor="end" fill="#475569">
                  {leftLabel(t)}
                </text>
              </g>
            ))}
            {ss.ticks.map((t) => (
              <text
                key={`s-${t}`}
                x={pad.left + plotW + 6}
                y={yS(t) + 4}
                textAnchor="start"
                fill="#334155"
              >
                {rightLabel(t)}
              </text>
            ))}

            {rows.map((d, i) => {
              const barW = Math.max(3, xStep * 0.64);
              const x = pad.left + d.dkHour * xStep + (xStep - barW) / 2;
              const dim = active !== null && active !== i;
              return (
                <rect
                  key={d.dkHour}
                  x={x}
                  y={yK(d.avgKwh)}
                  width={barW}
                  height={Math.max(0, yK(0) - yK(d.avgKwh))}
                  rx={2}
                  fill={d.isPeak ? COLOR_PEAK : COLOR_VAR}
                  opacity={dim ? 0.35 : 0.9}
                />
              );
            })}

            {line && (
              <polyline fill="none" stroke={COLOR_SPOT} strokeWidth="2.2" points={line} />
            )}
            {activeRow && active !== null && (
              <circle
                cx={pad.left + (activeRow.dkHour + 0.5) * xStep}
                cy={yS(stats.spots[active])}
                r="4.5"
                fill={COLOR_SPOT}
                stroke="#FFFFFF"
                strokeWidth="2"
              />
            )}

            {hourTicks.map((hr) => (
              <text
                key={`hr-${hr}`}
                x={pad.left + hr * xStep}
                y={h - 10}
                textAnchor="middle"
                fill={hr === 17 || hr === 21 ? "#92400E" : "#475569"}
                fontWeight={hr === 17 || hr === 21 ? 700 : 400}
              >
                {hh(hr)}
              </text>
            ))}
          </svg>
        );
      }}
    </InteractiveChart>
  );
});
