import { memo, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { LockInWindow, VatMode } from "../../types/domain";
import { dkkExMomsToDisplayDkk, formatKwh, formatMonthKeyDa } from "../uiHelpers";
import { NBSP, formatDa, nbsp } from "./chartUtils";

interface LockInGridProps {
  windows: LockInWindow[];
  vatMode: VatMode;
  durationMonths: 6 | 12;
}

function cellText(w: LockInWindow, vatMode: VatMode): { short: string; long: string } {
  const amt = `${formatDa(Math.abs(dkkExMomsToDisplayDkk(w.diffExMoms, vatMode)), 0)}${NBSP}kr.`;
  if (w.winner === "variable") {
    return { short: `Var. ${amt}`, long: `Variabel billigst med ${amt}` };
  }
  if (w.winner === "fixed") {
    return { short: `Fast ${amt}`, long: `Fastpris billigst med ${amt}` };
  }
  return { short: "Uafgjort", long: `Uafgjort (forskel ${amt})` };
}

/** "What if you had locked in at month X?" heat grid with roving focus. */
export const LockInGrid = memo(function LockInGrid({
  windows,
  vatMode,
  durationMonths,
}: LockInGridProps) {
  const [activeIdx, setActiveIdx] = useState<number | null>(null);
  const [focusIdx, setFocusIdx] = useState(0);
  const btnRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const maxAbs = useMemo(
    () => Math.max(100, ...windows.map((w) => Math.abs(w.diffExMoms))),
    [windows],
  );

  function style(w: LockInWindow) {
    const ratio = Math.min(1, Math.abs(w.diffExMoms) / maxAbs);
    if (w.winner === "tie") {
      return { bg: "#F1F5F9", text: "#334155", border: "#64748B", dashed: true };
    }
    // Discrete WCAG 2.1 AA buckets (all >= 6.4:1 contrast).
    if (w.winner === "variable") {
      if (ratio < 0.25) return { bg: "#ECFDF5", text: "#064E3B", border: "#6EE7B7", dashed: false };
      if (ratio < 0.55) return { bg: "#D1FAE5", text: "#064E3B", border: "#34D399", dashed: false };
      if (ratio < 0.8) return { bg: "#A7F3D0", text: "#064E3B", border: "#10B981", dashed: false };
      return { bg: "#065F46", text: "#FFFFFF", border: "#064E3B", dashed: false };
    }
    if (ratio < 0.25) return { bg: "#EFF6FF", text: "#1E3A8A", border: "#93C5FD", dashed: false };
    if (ratio < 0.55) return { bg: "#DBEAFE", text: "#1E3A8A", border: "#60A5FA", dashed: false };
    if (ratio < 0.8) return { bg: "#BFDBFE", text: "#1E3A8A", border: "#3B82F6", dashed: false };
    return { bg: "#1E40AF", text: "#FFFFFF", border: "#1E3A8A", dashed: false };
  }

  function move(next: number) {
    const n = windows.length;
    if (n === 0) return;
    const idx = Math.max(0, Math.min(n - 1, next));
    setFocusIdx(idx);
    setActiveIdx(idx);
    btnRefs.current[idx]?.focus();
  }

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const cur = focusIdx;
    switch (e.key) {
      case "ArrowRight":
      case "ArrowDown":
        move(cur + 1);
        break;
      case "ArrowLeft":
      case "ArrowUp":
        move(cur - 1);
        break;
      case "Home":
        move(0);
        break;
      case "End":
        move(windows.length - 1);
        break;
      default:
        return;
    }
    e.preventDefault();
  }

  const active = activeIdx !== null ? windows[activeIdx] : null;
  const safeFocus = Math.min(focusIdx, Math.max(0, windows.length - 1));

  return (
    <div className="space-y-3">
      <div
        role="group"
        aria-label={`Bindingsperioder på ${durationMonths}\u00a0mdr. efter startmåned`}
        onKeyDown={onKeyDown}
        className="grid grid-cols-2 gap-1.5 min-[400px]:grid-cols-3 sm:grid-cols-4 md:grid-cols-5"
      >
        {windows.map((w, i) => {
          const s = style(w);
          const t = cellText(w, vatMode);
          const isActive = activeIdx === i;
          return (
            <button
              key={`${w.startMonth}-${w.durationMonths}`}
              ref={(el) => {
                btnRefs.current[i] = el;
              }}
              type="button"
              tabIndex={i === safeFocus ? 0 : -1}
              aria-pressed={isActive}
              aria-label={`Bundet ${formatMonthKeyDa(w.startMonth)} til ${formatMonthKeyDa(w.endMonth)}: ${t.long}`}
              onMouseEnter={() => setActiveIdx(i)}
              onFocus={() => {
                setFocusIdx(i);
                setActiveIdx(i);
              }}
              onClick={() => setActiveIdx(i)}
              style={{
                backgroundColor: s.bg,
                color: s.text,
                borderColor: isActive ? "#0F172A" : s.border,
                borderStyle: s.dashed && !isActive ? "dashed" : "solid",
              }}
              className={`min-h-11 rounded-lg border px-1.5 py-1.5 text-center transition-transform focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-1 cursor-pointer ${
                isActive ? "scale-[1.03] shadow-xs" : ""
              }`}
            >
              <span className="block text-[11px] font-medium leading-tight">
                {formatMonthKeyDa(w.startMonth)}
              </span>
              <span className="mt-0.5 block whitespace-nowrap text-xs font-bold leading-tight tabular-nums">
                {t.short}
              </span>
            </button>
          );
        })}
      </div>

      <p className="text-[11px] leading-snug text-slate-600">
        <strong className="text-slate-700">Var.</strong> = variabel var billigst med
        beløbet · <strong className="text-slate-700">Fast</strong> = fastpris var
        billigst · <strong className="text-slate-700">Uafgjort</strong> (stiplet
        kant) = næsten ingen forskel. Mørkere farve = større forskel.
      </p>

      <div
        aria-live="polite"
        className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700 min-h-[48px] flex flex-wrap items-center justify-between gap-2 tabular-nums"
      >
        {active ? (
          <>
            <span className="min-w-0">
              <span className="font-semibold text-slate-900">
                {formatMonthKeyDa(active.startMonth)} – {formatMonthKeyDa(active.endMonth)}
              </span>{" "}
              ({nbsp(formatKwh(active.kwh, 0))})
            </span>
            <span className="font-bold shrink-0 text-slate-900">
              {cellText(active, vatMode).long}
            </span>
          </>
        ) : (
          <span className="text-slate-600">
            Hold musen over, tryk eller brug piletasterne for at se den præcise{" "}
            {durationMonths}-måneders binding.
          </span>
        )}
      </div>
    </div>
  );
});
