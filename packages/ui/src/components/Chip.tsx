import type { ReactNode } from "react";
import { cx } from "../cx";
import { Lamp, type LampTone } from "./Lamp";

export interface ChipProps {
  children: ReactNode;
  lamp?: LampTone;
  /** Mono count shown after the label, e.g. `×14`. */
  count?: string;
  active?: boolean;
  disabled?: boolean;
  onClick?: () => void;
  title?: string;
  className?: string;
  round?: boolean;
}

/** A small tag to press or to read: the accent's soft fill while it is on. Renders a button when
 *  clickable, a span otherwise. */
export function Chip({
  children,
  lamp,
  count,
  active = false,
  disabled = false,
  onClick,
  title,
  className,
  round = false,
}: ChipProps) {
  const classes = cx(
    "inline-flex h-control-sm items-center gap-1.5 border px-2.5 text-aux whitespace-nowrap",
    round ? "rounded-pill" : "rounded-control",
    active ? "border-accent/25 bg-accent-soft text-accent-text" : "border-line bg-float",
    onClick && !disabled && "cursor-pointer hover:border-fg-subtle",
    disabled && "opacity-50",
    className,
  );
  const body = (
    <>
      {lamp && <Lamp tone={lamp} size={6} />}
      <span>{children}</span>
      {count !== undefined && (
        <span
          className={cx(
            "tabular-nums text-caption",
            active ? "text-accent-text" : "text-fg-muted",
          )}>
          {count}
        </span>
      )}
    </>
  );
  if (onClick) {
    return (
      <button
        type="button"
        className={classes}
        onClick={onClick}
        disabled={disabled}
        title={title}
        aria-pressed={active}>
        {body}
      </button>
    );
  }
  return (
    <span className={classes} title={title}>
      {body}
    </span>
  );
}
