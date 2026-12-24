import { useEffect, useId, useLayoutEffect, useRef, useState, type FocusEvent, type ReactNode } from "react";
import { Info, X } from "lucide-react";

/**
 * Small accessible "toggletip": a button that reveals a short explanation.
 * Works with tap (mobile bottom sheet), click, and keyboard; Escape, blur, or outside tap closes.
 */
export function InfoTip({
  label,
  children,
  align = "left",
}: {
  /** Term being explained, used in the button's accessible name. */
  label: string;
  children: ReactNode;
  align?: "left" | "right";
}) {
  const [open, setOpen] = useState(false);
  const [shiftX, setShiftX] = useState(0);
  const id = useId();
  const wrapRef = useRef<HTMLSpanElement | null>(null);
  const panelRef = useRef<HTMLSpanElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  // Clamp horizontal position on tablet/desktop viewports (>= 640px) so tooltips never clip off-screen.
  useLayoutEffect(() => {
    if (!open) {
      setShiftX(0);
      return;
    }
    const el = panelRef.current;
    if (!el || window.innerWidth < 640) {
      setShiftX(0);
      return;
    }
    el.style.transform = "";
    const rect = el.getBoundingClientRect();
    const margin = 12;
    let delta = 0;
    if (rect.left < margin) {
      delta = margin - rect.left;
    } else if (rect.right > window.innerWidth - margin) {
      delta = window.innerWidth - margin - rect.right;
    }
    setShiftX(Math.round(delta));
  }, [open]);

  const handleBlur = (e: FocusEvent<HTMLSpanElement>) => {
    const next = e.relatedTarget as Node | null;
    if (!next || !wrapRef.current?.contains(next)) {
      setOpen(false);
    }
  };

  return (
    <span
      ref={wrapRef}
      onBlur={handleBlur}
      className="relative inline-flex align-middle"
    >
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={open}
        aria-controls={id}
        aria-label={`Forklaring: ${label}`}
        onClick={() => setOpen((v) => !v)}
        className="ev-infotip-btn -m-2.5 inline-flex h-11 w-11 items-center justify-center rounded-full text-slate-600 hover:text-slate-900 cursor-pointer"
      >
        <span className="ev-infotip-dot inline-flex h-6 w-6 items-center justify-center rounded-full">
          <Info className="h-3.5 w-3.5" aria-hidden="true" />
        </span>
      </button>
      {open && (
        <span
          ref={panelRef}
          id={id}
          role="region"
          aria-label={`Forklaring: ${label}`}
          style={shiftX !== 0 ? { transform: `translateX(${shiftX}px)` } : undefined}
          className={`fixed inset-x-4 bottom-4 top-auto z-50 whitespace-normal break-words rounded-xl border border-slate-300 bg-white p-3.5 text-left text-xs font-normal leading-relaxed text-slate-800 shadow-2xl sm:absolute sm:inset-x-auto sm:bottom-auto sm:top-full sm:z-30 sm:mt-2 sm:w-64 sm:max-w-[calc(100vw-2rem)] sm:rounded-lg sm:border-slate-200 sm:p-2.5 sm:text-slate-700 sm:shadow-lg ${
            align === "right" ? "sm:right-0" : "sm:left-0"
          }`}
        >
          <span className="flex items-start justify-between gap-2 sm:block">
            <span className="block min-w-0 flex-1 whitespace-normal break-words">{children}</span>
            <button
              type="button"
              aria-label="Luk forklaring"
              onClick={() => {
                setOpen(false);
                triggerRef.current?.focus();
              }}
              className="-mr-1.5 -mt-1.5 inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 hover:text-slate-900 sm:hidden cursor-pointer"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </span>
        </span>
      )}
    </span>
  );
}
