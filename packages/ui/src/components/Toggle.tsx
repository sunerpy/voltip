import type { ReactNode } from "react";
import { cx } from "../cx";
import { usePresentation } from "../presentation/PresentationProvider";
import { TOUCH_CONTROL, TOUCH_TARGET } from "../presentation/touch";

export interface ToggleProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  label?: ReactNode;
  /** Mono readout after the label (e.g. `PORT 8756`). */
  readout?: ReactNode;
  disabled?: boolean;
  id?: string;
  className?: string;
  /** Accessible name when there is no visible label (table cells). */
  ariaLabel?: string;
}

/** 40 × 23 switch: the accent when on, a quiet track when off, and a white knob, a dark one on the
 *  accents too pale for white. */
export function Toggle({
  checked,
  onChange,
  label,
  readout,
  disabled = false,
  id,
  className,
  ariaLabel,
}: ToggleProps) {
  const touch = usePresentation() === "touch";
  return (
    <label
      className={cx(
        "inline-flex items-center gap-2 text-body",
        disabled && "opacity-50",
        // The phone: a tap on the label flips the switch too, without a flash or a selection.
        touch && cx(TOUCH_CONTROL, "select-none"),
        className,
      )}>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={ariaLabel}
        disabled={disabled}
        onClick={() => {
          onChange(!checked);
        }}
        className={cx(
          "relative inline-flex shrink-0 items-center rounded-pill transition-colors",
          checked ? "bg-accent-fill" : "bg-switch-off",
          disabled ? "cursor-not-allowed" : "cursor-pointer hover:opacity-90",
          // The phone: a 44 px target around the switch, and a pressed state.
          touch && TOUCH_TARGET,
          touch && !disabled && "active:opacity-80",
        )}
        style={{ width: 40, height: 23 }}>
        <span
          className={cx(
            "absolute top-[2.5px] left-0 size-[18px] rounded-full shadow-thumb transition-transform",
            checked ? "translate-x-[19.5px] bg-thumb-on" : "translate-x-[2.5px] bg-thumb",
          )}
        />
      </button>
      {label !== undefined && <span>{label}</span>}
      {readout !== undefined && (
        <span className="tabular-nums text-caption text-fg-muted">{readout}</span>
      )}
    </label>
  );
}
