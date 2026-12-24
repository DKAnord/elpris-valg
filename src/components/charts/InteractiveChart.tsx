import {
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { clampIndex } from "./chartUtils";

/** Measure an element's content width (CSS px) with ResizeObserver. */
export function useElementWidth<T extends HTMLElement>(fallback = 640) {
  const ref = useRef<T | null>(null);
  const [width, setWidth] = useState(fallback);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const w = Math.round(el.getBoundingClientRect().width);
      if (w > 0) setWidth((prev) => (Math.abs(prev - w) >= 1 ? w : prev));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return { ref, width };
}

export interface DataTableSpec {
  caption: string;
  columns: string[];
  rows: Array<{ key: string; cells: string[] }>;
}

interface InteractiveChartProps {
  /** Accessible name of the chart. */
  label: string;
  /** Number of data points (categories). */
  count: number;
  activeIndex: number | null;
  onActiveChange: (idx: number | null) => void;
  /** Maps a pointer x (CSS px within the chart box of `width`) to a data index. */
  indexFromX: (x: number, width: number) => number | null;
  /** Screen-reader readout for the active point. */
  describe: (idx: number) => string;
  table: DataTableSpec;
  /** Render prop receives the measured width. */
  children: (width: number) => ReactNode;
  /** Optional tooltip overlay. */
  overlay?: ReactNode;
}

/**
 * One focusable chart: arrow keys move between data points, the readout is
 * announced via aria-live, pointer hover/tap shows the visual tooltip, and a
 * visually hidden table carries the full data for screen readers.
 */
export function InteractiveChart({
  label,
  count,
  activeIndex,
  onActiveChange,
  indexFromX,
  describe,
  table,
  children,
  overlay,
}: InteractiveChartProps) {
  const { ref, width } = useElementWidth<HTMLDivElement>();
  const hintId = useId();
  const tableId = useId();

  const handleKey = useCallback(
    (e: KeyboardEvent<HTMLDivElement>) => {
      if (count <= 0) return;
      let next: number | null = activeIndex;
      switch (e.key) {
        case "ArrowRight":
        case "ArrowUp":
          next = clampIndex((activeIndex ?? -1) + 1, count);
          break;
        case "ArrowLeft":
        case "ArrowDown":
          next = clampIndex((activeIndex ?? count) - 1, count);
          break;
        case "Home":
          next = 0;
          break;
        case "End":
          next = count - 1;
          break;
        case "PageUp":
          next = clampIndex((activeIndex ?? 0) + 6, count);
          break;
        case "PageDown":
          next = clampIndex((activeIndex ?? 0) - 6, count);
          break;
        case "Escape":
          next = null;
          break;
        default:
          return;
      }
      e.preventDefault();
      onActiveChange(next);
    },
    [activeIndex, count, onActiveChange],
  );

  const handlePointer = useCallback(
    (e: PointerEvent<HTMLDivElement>) => {
      const rect = e.currentTarget.getBoundingClientRect();
      onActiveChange(indexFromX(e.clientX - rect.left, rect.width));
    },
    [indexFromX, onActiveChange],
  );

  return (
    <div className="relative w-full">
      <div
        ref={ref}
        tabIndex={0}
        role="group"
        aria-roledescription="diagram"
        aria-label={label}
        aria-describedby={hintId}
        onKeyDown={handleKey}
        onPointerMove={handlePointer}
        onPointerDown={handlePointer}
        onPointerLeave={(e) => {
          if (e.pointerType === "mouse") onActiveChange(null);
        }}
        onBlur={() => onActiveChange(null)}
        className="relative w-full touch-pan-y select-none rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2"
      >
        {children(width)}
        {overlay}
      </div>
      <p id={hintId} className="sr-only">
        Brug piletasterne til at gå mellem punkterne. Alle tal findes også i
        tabellen herunder.
      </p>
      <div aria-live="polite" aria-atomic="true" className="sr-only">
        {activeIndex !== null && activeIndex < count ? describe(activeIndex) : ""}
      </div>
      <table id={tableId} className="sr-only">
        <caption>{table.caption}</caption>
        <thead>
          <tr>
            {table.columns.map((c) => (
              <th key={c} scope="col">
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((r) => (
            <tr key={r.key}>
              {r.cells.map((c, i) =>
                i === 0 ? (
                  <th key={i} scope="row">
                    {c}
                  </th>
                ) : (
                  <td key={i}>{c}</td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Tooltip box positioned left/right of the active point. */
export function ChartTooltip({
  activeIndex,
  count,
  children,
  widthClass = "w-56",
}: {
  activeIndex: number;
  count: number;
  children: ReactNode;
  widthClass?: string;
}) {
  const onRight = activeIndex <= count * 0.55;
  return (
    <div
      aria-hidden="true"
      className={`pointer-events-none absolute top-1 z-10 ${widthClass} max-w-[85%] rounded-xl border border-slate-200 bg-white/95 p-2.5 text-xs shadow-md tabular-nums`}
      style={{ left: onRight ? undefined : "0.25rem", right: onRight ? "0.25rem" : undefined }}
    >
      {children}
    </div>
  );
}
