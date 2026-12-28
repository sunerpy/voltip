import type { ButtonHTMLAttributes, CSSProperties } from "react";
import { cx } from "../cx";
import { useMotion } from "../hooks/useReducedMotion";
import { useT } from "../i18n/I18nProvider";
import type { WaveMode } from "../wave/palette";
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
  /** What the take is for: the ball, its rings and its arc take that colour. */
  mode?: WaveMode;
  /** The home page's soft breathing light at rest, two fine ripples over a wash while recording. */
  pulse?: "classic" | "soft";
  /** How loud the microphone is, 0 to 1; read while recording. */
  level?: number;
  /** The ball's diameter in px. What is around it reaches up to a fifth of that further on each
   *  side (`RINGS`), which the caller leaves room for. */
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

const MODE_HUE: Readonly<Record<WaveMode, string>> = {
  talk: "mic-talk",
  translate: "mic-translate",
  ask: "mic-ask",
};

/** The colour each state is drawn in: the take's own, that of the polish while a dictation is
 *  polished, and that of how it ended. */
function hue(state: MicButtonState, mode: WaveMode): string {
  if (state === "done") return "mic-ok";
  if (state === "error") return "mic-warn";
  return state === "polishing" && mode === "talk" ? "mic-polish" : MODE_HUE[mode];
}

/** How much wider than the ball the three rings of a recording one are at full loudness, and how
 *  strongly each is drawn. */
const RINGS = [
  { reach: 0.14, opacity: 0.46, shape: "mic-ring", duration: "duration-100" },
  { reach: 0.27, opacity: 0.28, shape: "mic-ring", duration: "duration-100" },
  { reach: 0.4, opacity: 0.16, shape: "mic-ring", duration: "duration-100" },
] as const;

/** An inner wash and two outlines. The same live level drives all three, with the outer
 *  outline following the inner one a little more slowly. */
const WAVES = [
  { reach: 0.12, opacity: 0.09, shape: "mic-wash", duration: "duration-100" },
  { reach: 0.25, opacity: 0.54, shape: "mic-wave", duration: "duration-150" },
  { reach: 0.4, opacity: 0.32, shape: "mic-wave", duration: "duration-200" },
] as const;

/** When each ring of the resting ball sets out, in ms: a negative delay, so that the page opens with
 *  both on their way. */
const RIPPLES = [0, -1700] as const;

/** The resting ball's rings where nothing may move: how far out each stays, how strongly it lights
 *  up, and when, from the ball outwards. */
const GLOWS = [
  { reach: 0.12, glow: 1, delay: -1600 },
  { reach: 0.25, glow: 0.72, delay: -1150 },
  { reach: 0.38, glow: 0.46, delay: -700 },
] as const;

/** The rings' size for a level: they never close on the ball, so recording shows in a pause too. */
function spread(level: number): number {
  return 0.5 + 0.5 * clamp01(level);
}

/** The microphone: the app's main button. A glass ball that turns solid while recording, with rings
 *  that follow how loud it is; an arc runs around it while the text is recognised, and a band of
 *  colour while it is polished. At rest it breathes: faint rings leave it one after the other. With
 *  reduced motion the rings keep one size and nothing turns; at rest it breathes by light alone, or
 *  not at all when 减少动效 is on in the app. */
export function MicButton({
  state,
  mode = "talk",
  pulse = "classic",
  level = 0,
  size = 120,
  label,
  className,
  style,
  type = "button",
  disabled,
  ...rest
}: MicButtonProps) {
  const t = useT();
  const motion = useMotion();
  const still = motion !== "full";
  const busy = state === "transcribing" || state === "polishing";
  const breath = state === "idle" && disabled !== true ? motion : "none";
  const layer = "pointer-events-none absolute";
  const soft = pulse === "soft";
  const resting = soft && state === "idle";
  return (
    <button
      type={type}
      disabled={disabled}
      aria-label={label ?? t(`ui.mic.${state}`)}
      aria-busy={busy || undefined}
      data-state={state}
      className={cx(
        "relative inline-flex shrink-0 items-center justify-center rounded-full select-none",
        // The app's focus outline, clear of the halo.
        "focus-visible:outline-offset-[calc(var(--mic)*0.13)]",
        "transition-transform enabled:active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-60",
        hue(state, mode),
        className,
      )}
      style={{ ...style, width: size, height: size, "--mic": `${size}px` } as CSSProperties}
      {...rest}>
      {state === "recording" ? (
        (soft ? WAVES : RINGS).map(({ reach, opacity, shape, duration }) => (
          <span
            key={reach}
            aria-hidden
            data-ring
            className={cx(
              layer,
              shape,
              "inset-0",
              !still && "transition-transform",
              !still && duration,
            )}
            style={{ opacity, transform: `scale(${1 + reach * spread(still ? 0.5 : level)})` }}
          />
        ))
      ) : resting ? (
        <span
          aria-hidden
          data-fades={breath === "fades" ? "" : undefined}
          className={cx(
            layer,
            "mic-breath",
            breath === "full" && "[animation:vt-breathe_3.8s_ease-in-out_infinite]",
            breath === "fades" && "[animation:vt-dim_3.8s_ease-in-out_infinite]",
          )}
        />
      ) : (
        <span
          aria-hidden
          data-fades={breath === "fades" ? "" : undefined}
          className={cx(
            layer,
            "mic-halo",
            breath === "full" && "[animation:vt-halo_3.4s_ease-in-out_infinite]",
            breath === "fades" && "[animation:vt-dim_3.4s_ease-in-out_infinite]",
          )}
        />
      )}
      {!soft &&
        breath === "full" &&
        RIPPLES.map((delay) => (
          <span
            key={delay}
            aria-hidden
            className={cx(
              layer,
              "mic-ripple inset-0 [animation:vt-ripple_3.4s_cubic-bezier(0.2,0.6,0.35,1)_infinite]",
            )}
            style={{ animationDelay: `${delay}ms` }}
          />
        ))}
      {!soft &&
        breath === "fades" &&
        GLOWS.map(({ reach, glow, delay }) => (
          <span
            key={reach}
            aria-hidden
            data-fades=""
            className={cx(
              layer,
              "mic-ripple inset-0 [animation:vt-glow_3.4s_ease-in-out_infinite]",
            )}
            style={
              {
                transform: `scale(${1 + reach})`,
                animationDelay: `${delay}ms`,
                "--glow": glow,
              } as CSSProperties
            }
          />
        ))}
      {state === "transcribing" && (
        <svg
          aria-hidden
          viewBox="0 0 142 142"
          fill="none"
          className={cx(
            layer,
            "mic-orbit mic-arc",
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
        className={cx(
          layer,
          "inset-0",
          state === "recording" ? "mic-ball-live" : resting ? "mic-soft-ball" : "mic-ball",
        )}
      />
      <Icon
        name={GLYPH[state]}
        size={Math.round(size * (soft ? 0.386 : 0.368))}
        strokeWidth={state === "done" ? 2.4 : 1.9}
        className={cx(
          "relative",
          state === "recording" ? "mic-glyph-live" : resting ? "mic-soft-glyph" : "mic-glyph",
        )}
      />
    </button>
  );
}
