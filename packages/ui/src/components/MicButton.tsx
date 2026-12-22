import type { ButtonHTMLAttributes, CSSProperties } from "react";
import { cx } from "../cx";
import { useReducedMotion } from "../hooks/useReducedMotion";
import { useT } from "../i18n/I18nProvider";
import { Icon, type IconName } from "./Icon";
import { clamp01 } from "./LedMeter";

export type MicButtonState = "idle" | "recording" | "transcribing" | "polishing" | "done" | "error";

export const MIC_BUTTON_STATES: readonly MicButtonState[] = [
  "idle",
  "recording",
  "transcribing",
  "polishing",
  "done",
  "error",
];

export interface MicButtonProps extends Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "children" | "aria-label"
> {
  state: MicButtonState;
  /** How loud the microphone is, 0 to 1; read while recording. */
  level?: number;
  /** The ball's diameter in px. Its ring and halo reach about a third further on each side (the
   *  recording rings up to two thirds), which the caller leaves room for. */
  size?: number;
  /** Its accessible name, when the state's own does not fit. */
  label?: string;
}

const GLYPH: Readonly<Record<MicButtonState, IconName>> = {
  idle: "mic",
  recording: "mic",
  transcribing: "mic",
  polishing: "sparkles",
  done: "check",
  error: "alert",
};

/** The colour each state is drawn in. */
const HUE: Readonly<Record<MicButtonState, string>> = {
  idle: "mic-talk",
  recording: "mic-talk",
  transcribing: "mic-talk",
  polishing: "mic-polish",
  done: "mic-ok",
  error: "mic-warn",
};

/** How far the three rings around a recording ball reach, and how strongly each is drawn. */
const RINGS = [
  { reach: 0.32, opacity: 0.46 },
  { reach: 0.63, opacity: 0.28 },
  { reach: 0.93, opacity: 0.16 },
] as const;

/** The rings' size for a level: they never close on the ball, so recording shows in a pause too. */
function spread(level: number): number {
  return 0.35 + 0.65 * clamp01(level);
}

/** The microphone: the app's main button. A glass ball that turns solid while recording, with rings
 *  that follow how loud it is; an arc runs around it while the text is recognised, and a band of
 *  colour while it is polished. With reduced motion the rings keep one size and nothing turns. */
export function MicButton({
  state,
  level = 0,
  size = 120,
  label,
  className,
  style,
  type = "button",
  ...rest
}: MicButtonProps) {
  const t = useT();
  const still = useReducedMotion();
  const busy = state === "transcribing" || state === "polishing";
  const layer = "pointer-events-none absolute";
  return (
    <button
      type={type}
      aria-label={label ?? t(`ui.mic.${state}`)}
      aria-busy={busy || undefined}
      data-state={state}
      className={cx(
        "relative inline-flex shrink-0 items-center justify-center rounded-full select-none",
        // The app's focus outline, clear of the halo.
        "focus-visible:outline-offset-[calc(var(--mic)*0.13)]",
        "transition-transform enabled:active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-60",
        HUE[state],
        className,
      )}
      style={{ ...style, width: size, height: size, "--mic": `${size}px` } as CSSProperties}
      {...rest}>
      {state === "recording" ? (
        RINGS.map(({ reach, opacity }) => (
          <span
            key={reach}
            aria-hidden
            data-ring
            className={cx(layer, "mic-ring inset-0", !still && "transition-transform duration-100")}
            style={{ opacity, transform: `scale(${1 + reach * spread(still ? 0.5 : level)})` }}
          />
        ))
      ) : (
        <span aria-hidden className={cx(layer, "mic-halo")} />
      )}
      {state === "transcribing" && (
        <svg
          aria-hidden
          viewBox="0 0 142 142"
          fill="none"
          className={cx(
            layer,
            "mic-orbit text-fn-talk",
            !still && "[animation:vt-spin_1.4s_linear_infinite]",
          )}>
          <circle
            cx="71"
            cy="71"
            r="68.5"
            stroke="currentColor"
            strokeWidth="5"
            strokeLinecap="round"
            pathLength="100"
            strokeDasharray="34 66"
          />
        </svg>
      )}
      {state === "polishing" && (
        <span
          aria-hidden
          className={cx(
            layer,
            "mic-orbit mic-flow",
            !still && "[animation:vt-spin_2.4s_linear_infinite]",
          )}
        />
      )}
      <span
        aria-hidden
        className={cx(layer, "inset-0", state === "recording" ? "mic-ball-live" : "mic-ball")}
      />
      <Icon
        name={GLYPH[state]}
        size={Math.round(size * 0.38)}
        strokeWidth={state === "done" ? 2.4 : 1.9}
        className={cx("relative", state === "recording" ? "mic-glyph-live" : "mic-glyph")}
      />
    </button>
  );
}
