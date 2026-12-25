import { cx } from "../cx";
import { usePresentation } from "../presentation/PresentationProvider";
import { TOUCH_CONTROL, TOUCH_TARGET_Y } from "../presentation/touch";
import { Icon, type IconName } from "./Icon";

/** The track and its segments, shared with `Tabs` (a switch between views drawn the same way). */
export const SEGMENT_TRACK =
  "inline-flex items-center rounded-control border border-line bg-segment p-[3px]";
export const SEGMENT_ITEM =
  "h-full rounded-segment px-3 font-medium whitespace-nowrap transition-colors";
/** The selected segment of the `soft` variant: raised out of the track. */
export const SEGMENT_SOFT_SELECTED = "bg-segment-active text-accent-text shadow-segment";

export interface SegmentedOption<V extends string> {
  value: V;
  label: string;
  /** Drawn before the label; two for a choice that is both of the others. */
  icon?: IconName | readonly IconName[];
  disabled?: boolean;
  /** Tooltip explaining why a segment is unavailable. */
  reason?: string;
}

export interface SegmentedProps<V extends string> {
  options: readonly SegmentedOption<V>[];
  value: V;
  onChange: (value: V) => void;
  /** `soft`: the selected segment is raised out of the track (本地 | 云端). `ink`: it takes the
   *  accent's soft fill, for a filter over a list (全部 · 已生效). */
  variant?: "soft" | "ink";
  size?: "sm" | "md";
  mono?: boolean;
  label?: string;
  className?: string;
}

function iconsOf(icon: IconName | readonly IconName[] | undefined): readonly IconName[] {
  if (icon === undefined) return [];
  return typeof icon === "string" ? [icon] : icon;
}

export function Segmented<V extends string>({
  options,
  value,
  onChange,
  variant = "soft",
  size = "md",
  mono = false,
  label,
  className,
}: SegmentedProps<V>) {
  const touch = usePresentation() === "touch";
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={cx(
        SEGMENT_TRACK,
        size === "sm" ? "h-control-sm" : "h-control",
        touch && cx(TOUCH_CONTROL, "select-none"),
        className,
      )}>
      {options.map((opt) => {
        const selected = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={selected}
            disabled={opt.disabled}
            title={opt.reason}
            onClick={() => {
              onChange(opt.value);
            }}
            className={cx(
              SEGMENT_ITEM,
              opt.icon !== undefined && "inline-flex items-center justify-center gap-1.5",
              size === "sm" ? "text-aux" : "text-control",
              mono && "mono",
              selected && variant === "soft" && SEGMENT_SOFT_SELECTED,
              selected && variant === "ink" && "bg-accent-soft text-accent-text",
              !selected && "text-fg-muted hover:text-fg",
              opt.disabled && "cursor-not-allowed opacity-40 hover:text-fg-muted",
              // The phone: segments 44 px tall to the finger (in height only, side by side) and at
              // least 44 px wide, and a pressed state on the ones that change the choice.
              touch && cx(TOUCH_TARGET_Y, "min-w-[44px]"),
              touch && !selected && opt.disabled !== true && "active:bg-inset2 active:text-fg",
            )}>
            {iconsOf(opt.icon).map((icon) => (
              <Icon key={icon} name={icon} size={size === "sm" ? 14 : 16} className="shrink-0" />
            ))}
            {opt.icon === undefined ? opt.label : <span className="truncate">{opt.label}</span>}
          </button>
        );
      })}
    </div>
  );
}
