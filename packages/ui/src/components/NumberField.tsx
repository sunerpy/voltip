import { type KeyboardEvent, useEffect, useState } from "react";
import { cx } from "../cx";
import { IconButton } from "./IconButton";

export interface NumberFieldProps {
  /** The field's name (its row's label): the text field is a spin button of that name. */
  label: string;
  /** The number the field shows, in its unit. */
  value: number;
  min: number;
  max: number;
  /** What − and + change, and the grid a typed number is rounded to. */
  step: number;
  /** Shown after the field (「秒」). */
  unit?: string;
  /** The − and + buttons' names, also their tooltips (「减少 0.1 秒」). */
  decreaseLabel: string;
  increaseLabel: string;
  /** A new number, inside `[min, max]` on the grid of `step`: from − / +, the arrow keys, or a typed
   *  number on Enter or when the field loses focus. Not called for the number already shown. */
  onCommit: (value: number) => void;
  disabled?: boolean;
  className?: string;
  /** On the text field. */
  "data-testid"?: string;
}

/** How long a committed number shows when `value` does not follow it (the core refused it, or
 *  never answered): then the field shows what is set again, not what was asked for. */
const PENDING_MS = 1500;

/** − at the bottom of the range and + at the top: dimmed and inert, but still in the tab order
 *  (`aria-disabled`, not `disabled`), as Pagination's ends, so a keyboard that stepped to an end
 *  keeps its place instead of dropping the focus to the page. */
const INERT =
  "aria-disabled:opacity-40 aria-disabled:hover:bg-transparent aria-disabled:hover:text-fg-muted";

function decimalsOf(step: number): number {
  const text = String(step);
  const dot = text.indexOf(".");
  return dot < 0 ? 0 : text.length - dot - 1;
}

/** `text` as a number: digits with one decimal point or comma (some keyboards type a comma);
 *  anything else, an empty field included, is not one. */
function parse(text: string): number | undefined {
  const clean = text.trim().replace(",", ".");
  if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(clean)) return undefined;
  return Number(clean);
}

/** A number on a step grid with − and + beside a text field (WAI-ARIA spin button): the field takes
 *  a typed number on Enter or when it loses focus, rounds it to the step and holds it to the range;
 *  ↑ / ↓ step it; Esc puts a half-typed number back. A committed number shows until `value` follows
 *  it, so quick clicks build on each other while the core answers. */
export function NumberField({
  label,
  value,
  min,
  max,
  step,
  unit,
  decreaseLabel,
  increaseLabel,
  onCommit,
  disabled = false,
  className,
  "data-testid": testId,
}: NumberFieldProps) {
  const [draft, setDraft] = useState<string | undefined>(undefined);
  const [pending, setPending] = useState<number | undefined>(undefined);
  // The value caught up with the number committed last: show the value again.
  if (pending !== undefined && value === pending) setPending(undefined);
  useEffect(() => {
    if (pending === undefined) return undefined;
    const timer = setTimeout(() => {
      setPending(undefined);
    }, PENDING_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [pending]);

  const decimals = decimalsOf(step);
  // Floating point: 2.5 + 0.1 is 2.6000000000000001; the grid and the text go through toFixed.
  const tidy = (n: number) => Number(n.toFixed(Math.max(decimals, 3)));
  const snap = (n: number) => {
    const steps = Math.round(Number((n / step).toFixed(6)));
    return Math.min(max, Math.max(min, Number((steps * step).toFixed(decimals))));
  };
  const shown = pending ?? value;
  const text = String(tidy(shown));
  const atMin = shown <= min;
  const atMax = shown >= max;

  const commit = (next: number) => {
    setDraft(undefined);
    if (next === shown) return;
    setPending(next);
    onCommit(next);
  };
  const commitDraft = () => {
    if (draft === undefined) return;
    const typed = parse(draft);
    if (typed === undefined) setDraft(undefined);
    else commit(snap(typed));
  };
  const stepBy = (direction: 1 | -1) => {
    const base = (draft === undefined ? undefined : parse(draft)) ?? shown;
    commit(snap(base + direction * step));
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      commitDraft();
    } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      stepBy(e.key === "ArrowUp" ? 1 : -1);
    } else if (e.key === "Escape" && draft !== undefined) {
      // The half-typed number goes; the dialog around the field stays open.
      e.preventDefault();
      setDraft(undefined);
    }
  };

  return (
    <div className={cx("inline-flex items-center gap-2", className)}>
      <div
        className={cx(
          "inline-flex h-control-sm items-center rounded-control border border-field-edge bg-field px-0.5 transition-colors",
          "focus-within:border-accent-text focus-within:shadow-[0_0_0_3px_var(--accent-soft)]",
          disabled && "opacity-50",
        )}>
        <IconButton
          icon="minus"
          label={decreaseLabel}
          disabled={disabled}
          aria-disabled={atMin || undefined}
          className={INERT}
          onClick={() => {
            if (!atMin) stepBy(-1);
          }}
        />
        <input
          type="text"
          role="spinbutton"
          inputMode="decimal"
          autoComplete="off"
          aria-label={label}
          aria-valuenow={shown}
          aria-valuemin={min}
          aria-valuemax={max}
          aria-valuetext={unit === undefined ? undefined : `${text} ${unit}`}
          data-testid={testId}
          disabled={disabled}
          value={draft ?? text}
          onChange={(e) => {
            setDraft(e.target.value);
          }}
          onBlur={commitDraft}
          onKeyDown={onKeyDown}
          className="tabular-nums h-full w-12 bg-transparent text-center text-aux text-fg outline-none disabled:cursor-not-allowed"
        />
        <IconButton
          icon="plus"
          label={increaseLabel}
          disabled={disabled}
          aria-disabled={atMax || undefined}
          className={INERT}
          onClick={() => {
            if (!atMax) stepBy(1);
          }}
        />
      </div>
      {unit !== undefined && <span className="text-aux text-fg-muted">{unit}</span>}
    </div>
  );
}
