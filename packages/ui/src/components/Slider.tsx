import type { CSSProperties } from "react";
import { cx } from "../cx";

export interface SliderProps {
  /** Its accessible name. */
  label: string;
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  /** What the value reads as, when the number alone does not say it. */
  valueText?: string;
  /** The value in words or figures after the track (「60%」), which it then reads as too. */
  readout?: string;
  /** What the two ends mean, in words beside the track. */
  low?: string;
  high?: string;
  disabled?: boolean;
  className?: string;
  "data-testid"?: string;
}

/** A value on a scale: a native range input, so the arrow keys, Page Up / Down, Home and End work,
 *  drawn with the accent up to a white thumb (`@utility slider`, tokens.css). */
export function Slider({
  label,
  value,
  onChange,
  min = 0,
  max = 100,
  step = 1,
  readout,
  valueText = readout,
  low,
  high,
  disabled = false,
  className,
  ...rest
}: SliderProps) {
  const filled = max > min ? ((value - min) / (max - min)) * 100 : 0;
  const track: CSSProperties & Record<"--filled", string> = { "--filled": `${filled}%` };
  const end = "shrink-0 text-aux text-fg-muted";
  return (
    <span
      className={cx(
        "inline-flex min-w-0 items-center gap-2.5",
        disabled && "opacity-50",
        className,
      )}>
      {low !== undefined && (
        <span aria-hidden className={end}>
          {low}
        </span>
      )}
      <input
        type="range"
        aria-label={label}
        aria-valuetext={valueText}
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(event) => {
          onChange(event.currentTarget.valueAsNumber);
        }}
        className="slider w-40 min-w-0"
        style={track}
        data-testid={rest["data-testid"]}
      />
      {high !== undefined && (
        <span aria-hidden className={end}>
          {high}
        </span>
      )}
      {readout !== undefined && (
        <span aria-hidden className="tabular-nums w-10 shrink-0 text-right text-aux text-fg">
          {readout}
        </span>
      )}
    </span>
  );
}
