import type { ReactNode } from "react";
import { cx } from "../cx";

export interface ReadoutProps {
  label: ReactNode;
  value: ReactNode;
  unit?: ReactNode;
  size?: "sm" | "md" | "lg";
  align?: "left" | "right";
  /** The value is an identifier (a model, an id): in the code face, broken where it must. */
  mono?: boolean;
  /** Muted value (e.g. `—` when history is off). */
  muted?: boolean;
  className?: string;
}

const VALUE_CLASS = { sm: "text-aux", md: "text-body", lg: "text-section" } as const;

/** Label-over-value readout used in dashboard panels and detail sheets. */
export function Readout({
  label,
  value,
  unit,
  size = "md",
  align = "left",
  mono = false,
  muted = false,
  className,
}: ReadoutProps) {
  return (
    <div
      className={cx(
        "flex flex-col gap-0.5",
        align === "right" && "items-end text-right",
        className,
      )}>
      <span className="text-caption text-fg-subtle">{label}</span>
      <span
        className={cx(
          "leading-tight",
          mono ? "mono break-all" : "tabular-nums",
          VALUE_CLASS[size],
          muted ? "text-fg-subtle" : "text-fg",
        )}>
        {value}
        {unit !== undefined && <span className="ml-1 text-caption text-fg-muted">{unit}</span>}
      </span>
    </div>
  );
}
