import { useId, useState } from "react";
import { AlertTriangle } from "lucide-react";
import type { ElectricityProduct, PriceArea, VatMode } from "../types/domain";
import { formatDkk } from "../lib/engine/dk-rates";
import {
  effectiveProductSubscriptionExMoms,
  isIntroProduct,
} from "../hooks/elprisDataHelpers";
import { formatInputDecimal, parseLooseNumber } from "./uiHelpers";

/** Result of validating a free-text numeric input. */
export type NumberValidation =
  | { ok: true; value: number }
  | { ok: false; message: string };

export interface NumberRule {
  min: number;
  max: number;
  /** Unit shown in messages, e.g. "øre" or "kr./md.". */
  unit: string;
  /** Custom message when value < min (e.g. negative subscription). */
  belowMinMessage?: string;
}

const MINUS = "\u2212";

function fmtBound(n: number): string {
  const s = formatInputDecimal(n, Number.isInteger(n) ? 0 : 1);
  return n < 0 ? `${MINUS}${s.slice(1)}` : s;
}

function fmtWithMinus(n: number, decimals: 0 | 1): string {
  const s = formatInputDecimal(n, decimals);
  return n < 0 ? `${MINUS}${s.slice(1)}` : s;
}

function unitWithPeriod(unit: string): string {
  return unit.endsWith(".") ? unit : `${unit}.`;
}

/** Validate Danish/dot decimal input against a range with visible, specific Danish messages. */
export function validateNumberInput(raw: string, rule: NumberRule): NumberValidation {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, message: "Angiv et tal." };
  }
  const num = parseLooseNumber(trimmed);
  if (num === null) {
    return {
      ok: false,
      message: `»${trimmed}« er ikke et tal. Brug fx 12,5.`,
    };
  }
  const unitEnd = unitWithPeriod(rule.unit);
  if (num < rule.min) {
    return {
      ok: false,
      message:
        rule.belowMinMessage ??
        `Min. ${fmtBound(rule.min)}\u00a0${unitEnd} Angiv et tal mellem ${fmtBound(rule.min)} og ${fmtBound(rule.max)}.`,
    };
  }
  if (num > rule.max) {
    return {
      ok: false,
      message: `Maks. ${fmtBound(rule.max)}\u00a0${unitEnd} Angiv et tal mellem ${fmtBound(rule.min)} og ${fmtBound(rule.max)}.`,
    };
  }
  return { ok: true, value: num };
}

interface NumberFieldProps {
  /** Stable DOM id/name base (also fixes the "form field without id/name" console warning). */
  name: string;
  label: string;
  /** Current committed value in display units. */
  displayValue: number;
  decimals: 0 | 1;
  rule: NumberRule;
  onCommit: (value: number) => void;
  accent: "emerald" | "blue";
  hint?: string;
}

/**
 * Text input for Danish decimal numbers. Keeps the user's draft while typing, commits only valid
 * values, and shows a visible inline error (never silently ignores or clamps the input).
 */
export function NumberField({
  name,
  label,
  displayValue,
  decimals,
  rule,
  onCommit,
  accent,
  hint,
}: NumberFieldProps) {
  const reactId = useId();
  const id = `${name}-${reactId.replace(/:/g, "")}`;
  const errorId = `${id}-error`;
  const hintId = `${id}-hint`;
  const [draft, setDraft] = useState<string | null>(null);
  const [focused, setFocused] = useState<boolean>(false);
  const [prevDisplay, setPrevDisplay] = useState<number>(displayValue);
  const [lastCommitted, setLastCommitted] = useState<number | null>(null);

  // Clear stale invalid drafts when the value changes externally (e.g. chip/product/VAT toggle).
  if (displayValue !== prevDisplay) {
    setPrevDisplay(displayValue);
    if (lastCommitted === null || Math.abs(displayValue - lastCommitted) > 1e-6) {
      setDraft(null);
      setLastCommitted(null);
    }
  }

  const isPartialNegative =
    focused && draft !== null && /^[-\u2212][,.]?$/.test(draft.trim());
  const validation =
    draft === null || isPartialNegative ? null : validateNumberInput(draft, rule);
  const error = validation && !validation.ok ? validation.message : null;
  const describedBy = [error ? errorId : null, hint ? hintId : null]
    .filter(Boolean)
    .join(" ");
  const focusRing =
    accent === "emerald"
      ? "focus:border-emerald-700 focus:ring-emerald-700"
      : "focus:border-blue-700 focus:ring-blue-700";

  return (
    <div className="block text-xs">
      <label htmlFor={id} className="font-medium text-slate-700">
        {label}
      </label>
      <input
        id={id}
        name={name}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy || undefined}
        value={draft ?? formatInputDecimal(displayValue, decimals)}
        onFocus={(e) => {
          setFocused(true);
          setDraft(e.target.value);
        }}
        onBlur={() => {
          setFocused(false);
          // Keep an invalid draft visible (with its error) instead of silently reverting.
          if (draft === null) return;
          const v = validateNumberInput(draft, rule);
          if (v.ok || draft.trim() === "") {
            setDraft(null);
            setLastCommitted(null);
          }
        }}
        onChange={(e) => {
          const raw = e.target.value;
          setDraft(raw);
          const v = validateNumberInput(raw, rule);
          if (v.ok) {
            setLastCommitted(v.value);
            onCommit(v.value);
          }
        }}
        className={`mt-1 min-h-11 w-full rounded-lg border bg-white px-3 py-2 text-sm font-semibold text-slate-900 tabular-nums focus:outline-none focus:ring-2 ${focusRing} ${
          error ? "border-red-600 bg-red-50/40" : "border-slate-500"
        }`}
      />
      {error && (
        <p id={errorId} role="alert" className="mt-1 text-xs font-medium text-red-700">
          {error} Beregningen bruger fortsat{" "}
          {fmtWithMinus(displayValue, decimals)}
          {"\u00a0"}
          {unitWithPeriod(rule.unit)}
        </p>
      )}
      {hint && !error && (
        <p id={hintId} className="mt-1 text-xs text-slate-600">
          {hint}
        </p>
      )}
    </div>
  );
}

export function countPeriodsForArea(product: ElectricityProduct, area: PriceArea): number {
  const matched = product.fixedPricePeriods.filter(
    (p) => !p.region || p.region === area,
  );
  return matched.length > 0 ? matched.length : product.fixedPricePeriods.length;
}

/** Binding label consistent with the 6-month max for private consumers (forbrugeraftaleloven). */
export function formatBindingLabel(product: ElectricityProduct): string {
  const months = product.bindingMonths;
  if (months === null || months === 0) return "Ingen binding";
  if (product.bindingExceedsConsumerLimit || months > 6) {
    return `${months}\u00a0mdr. binding (private kan højst bindes 6\u00a0mdr.)`;
  }
  return `${months}\u00a0mdr. binding`;
}

/** Price-lock description: how long the price is fixed (distinct from binding). */
export function formatPriceLockLabel(product: ElectricityProduct): string | null {
  if (product.rateLockType === "quarterly") return "pris skifter hvert kvartal";
  if (product.rateLockType === "monthly") return "pris skifter hver måned";
  const term = product.fixedTermMonths;
  if (typeof term === "number" && term > 0) return `prislås ${term}\u00a0mdr.`;
  return null;
}

const kwhMetaFmt = new Intl.NumberFormat("da-DK", { maximumFractionDigits: 0 });

export function formatProductMetaLine(product: ElectricityProduct, vatMode: VatMode): string {
  const parts: string[] = [];
  const lock = product.productType === "fixed" ? formatPriceLockLabel(product) : null;
  if (lock) parts.push(lock);
  parts.push(formatBindingLabel(product));
  const minKwh = product.minConsumptionKwh;
  const maxKwh = product.maxConsumptionKwh;
  if (typeof minKwh === "number" && typeof maxKwh === "number") {
    parts.push(`${kwhMetaFmt.format(minKwh)}–${kwhMetaFmt.format(maxKwh)}\u00a0kWh/år`);
  } else if (typeof minKwh === "number") {
    parts.push(`min. ${kwhMetaFmt.format(minKwh)}\u00a0kWh/år`);
  } else if (typeof maxKwh === "number") {
    parts.push(`maks. ${kwhMetaFmt.format(maxKwh)}\u00a0kWh/år`);
  }
  if (typeof product.exitFeeDkk === "number" && product.exitFeeDkk > 0) {
    parts.push(`frikøb ${formatDkk(product.exitFeeDkk, vatMode, 0)}`);
  }
  if (product.paymentConditions) {
    parts.push(product.paymentConditions);
  }
  if (
    product.paymentFeeMonthlyDkkExMoms !== undefined &&
    product.paymentFeeMonthlyDkkExMoms > 0
  ) {
    parts.push(
      `min. gebyr ${formatDkk(product.paymentFeeMonthlyDkkExMoms, vatMode, 2)}/md.`,
    );
  }
  if (product.unverified) {
    parts.push("uverificeret i katalog");
  }
  return parts.join(" · ");
}

/** Short term label for the "cheapest fixed" quick chip, based on the product's actual terms. */
export function formatCheapestChipTerm(product: ElectricityProduct): string {
  const term = product.fixedTermMonths;
  if (typeof term === "number" && term > 0) return `${term}\u00a0mdr. prislås`;
  const months = product.bindingMonths;
  if (months === null || months === 0) return "ingen binding";
  return `${months}\u00a0mdr. binding`;
}

export const SURCHARGE_RULE: NumberRule = { min: -20, max: 200, unit: "øre" };
export const FIXED_RATE_RULE: NumberRule = { min: 10, max: 500, unit: "øre" };
export const SUBSCRIPTION_RULE: NumberRule = {
  min: 0,
  max: 500,
  unit: "kr./md.",
  belowMinMessage: "Abonnement kan ikke være negativt.",
};

export function IntroNote({
  product,
  vatMode,
}: {
  product: ElectricityProduct;
  vatMode: VatMode;
}) {
  if (!isIntroProduct(product)) return null;
  const months = product.introMonths;
  return (
    <p className="flex items-start gap-1.5 border-t border-amber-200/80 pt-2 text-xs text-amber-900">
      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700" aria-hidden="true" />
      <span>
        Introtilbud{months ? ` (${months}\u00a0mdr.)` : ""}: Introrabat ignoreres i
        sammenligningen. Der regnes med normalt abonnement på{" "}
        {formatDkk(effectiveProductSubscriptionExMoms(product), vatMode, 0)}/md.
      </span>
    </p>
  );
}
