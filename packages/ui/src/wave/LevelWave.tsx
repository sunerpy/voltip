import type { ThemeId } from "@voltip/shared";
import { type RefObject, useLayoutEffect, useRef } from "react";
import { cx } from "../cx";
import { useReducedMotion } from "../hooks/useReducedMotion";
import { useT } from "../i18n/I18nProvider";
import type { LevelHistory } from "./history";
import { type WaveColor, type WaveMode, waveColorIn, waveTheme } from "./palette";
import { DEFAULT_WAVE, WAVE_HEIGHT, type WaveBar, sampleWave } from "./styles";
import { type Area, BLED, boxOf, drawBars, snapped } from "./surface";
import type { WaveTrail } from "./useSettledWave";

/** With reduced motion the bars take the current loudness this often. */
const STILL_EVERY_MS = 250;

export interface LevelWaveProps {
  history: LevelHistory;
  /** A style's id; one this build does not know is drawn as the default. */
  wave?: string;
  mode?: WaveMode;
  color?: WaveColor;
  /** The theme it stands in: its ground, and the colours of what a take is for. */
  theme?: ThemeId;
  /** Recording: otherwise the bars rest, and nothing runs. */
  active?: boolean;
  /** Draws `history` as it stood at this time, and nothing runs: a picture of the style. */
  moment?: number;
  /** The box in px; without a width it fills its parent. */
  width?: number;
  height?: number;
  /** The canvas of the surface it stands on, to draw there instead of on one of its own: what comes
   *  after it goes on in the same picture (`useSettledWave`). */
  surfaceRef?: RefObject<HTMLCanvasElement | null>;
  /** Takes down what is drawn, for the line it settles into afterwards. */
  trailRef?: RefObject<WaveTrail>;
  /** Its accessible name; `null` for one that only repeats what is said beside it. */
  label?: string | null;
  className?: string;
}

/** Whether two values draw the same: numbers to a hundredth, everything else exactly. */
function same(a: unknown, b: unknown): boolean {
  if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) < 0.01;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return a === b;
  const one = Object.entries(a);
  const other = new Map(Object.entries(b));
  return one.length === other.size && one.every(([key, value]) => same(value, other.get(key)));
}

/** The voice as bars that follow how loud it is. It draws on a canvas from `history` and renders
 *  nothing while it runs. The drawing stops when there is nothing to move: outside a recording,
 *  in a hidden window, scrolled out of sight, or once the bars came to rest. */
export function LevelWave({
  history,
  wave = DEFAULT_WAVE,
  mode = "talk",
  color = "mode",
  theme = "light",
  active = true,
  moment,
  width,
  height = WAVE_HEIGHT,
  surfaceRef,
  trailRef,
  label,
  className,
}: LevelWaveProps) {
  const t = useT();
  const still = useReducedMotion();
  const box = useRef<HTMLSpanElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const follow = useRef<() => void>(undefined);

  // Before the next frame, and its end too: on a surface it shares, a late frame would lie over what
  // comes after it.
  useLayoutEffect(() => {
    const host = box.current;
    const surface = (surfaceRef ?? canvas).current;
    if (host === null || surface === null) return undefined;
    let frame: number | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let inView = true;
    let drawn: { bars: readonly WaveBar[]; area: Area } | undefined;

    const areaOf = (wide: number): Area => {
      if (surfaceRef === undefined) return { width: wide, height, x: 0, y: 0 };
      const whole = boxOf(surface);
      const own = host.getBoundingClientRect();
      const [x, y] = [snapped(own.left - whole.left), snapped(own.top - whole.top)];
      return { width: whole.width, height: whole.height, x, y };
    };

    /** Draws the current moment; whether it differs from what is on screen. */
    const paint = (): boolean => {
      const wide = width ?? host.clientWidth;
      if (wide <= 0) return false;
      const bars = sampleWave(wave, {
        history: active ? history.points : [],
        now: moment ?? performance.now(),
        mode,
        color: waveColorIn(theme, color, mode),
        theme: waveTheme(theme),
        width: wide,
        height,
        still,
      });
      const next = { bars, area: areaOf(wide) };
      if (drawn !== undefined && same(drawn, next)) return false;
      drawn = next;
      const { x, width: whole } = next.area;
      if (trailRef !== undefined) trailRef.current = { drawn: { bars, left: x - whole / 2 } };
      drawBars(surface, next.area, bars);
      return true;
    };
    const watched = (): boolean =>
      active && moment === undefined && inView && document.visibilityState !== "hidden";
    const run = (): void => {
      frame = undefined;
      if (watched() && paint()) frame = requestAnimationFrame(run);
    };
    /** Something may have changed: draw until it comes to rest again. */
    const wake = (): void => {
      if (!watched()) return;
      if (!still) {
        frame ??= requestAnimationFrame(run);
        return;
      }
      timer ??= setTimeout(() => {
        timer = undefined;
        if (watched()) paint();
      }, STILL_EVERY_MS);
    };
    const repaint = (): void => {
      drawn = undefined;
      paint();
      wake();
    };
    // A fixed tile owns its canvas and its pixel dimensions only depend on screen density.
    // A flexible wave can change width and a shared surface can move relative to the bars.
    let density = window.devicePixelRatio;
    const resized = (): void => {
      if (width !== undefined && surfaceRef === undefined && density === window.devicePixelRatio)
        return;
      density = window.devicePixelRatio;
      repaint();
    };

    repaint();
    follow.current = surfaceRef === undefined ? undefined : paint;
    const unsubscribe = history.subscribe(wake);
    document.addEventListener("visibilitychange", wake);
    // A window moved to a screen of another density is resized too.
    window.addEventListener("resize", resized);
    const sized =
      width === undefined && typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(repaint)
        : undefined;
    sized?.observe(host);
    const seen =
      typeof IntersectionObserver === "undefined"
        ? undefined
        : new IntersectionObserver((entries) => {
            inView = entries.at(-1)?.isIntersecting ?? true;
            wake();
          });
    seen?.observe(host);
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      clearTimeout(timer);
      unsubscribe();
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("resize", resized);
      sized?.disconnect();
      seen?.disconnect();
      follow.current = undefined;
      if (surfaceRef !== undefined && drawn !== undefined) drawBars(surface, drawn.area, []);
    };
  }, [
    history,
    wave,
    mode,
    color,
    theme,
    active,
    moment,
    width,
    height,
    still,
    surfaceRef,
    trailRef,
  ]);

  // A canvas of its own moves with it; on a shared one it goes where what stands beside it leaves it.
  useLayoutEffect(() => {
    follow.current?.();
  });

  return (
    <span
      ref={box}
      {...(label === null
        ? { "aria-hidden": true }
        : { role: "img", "aria-label": label ?? t("ui.a11y.waveform") })}
      data-testid="level-wave"
      data-wave={wave}
      data-mode={mode}
      data-color={color}
      data-active={active ? "" : undefined}
      className={cx("relative block shrink-0", width === undefined && "w-full min-w-0", className)}
      style={{ width, height }}>
      {surfaceRef === undefined && (
        <canvas
          ref={canvas}
          aria-hidden
          className="pointer-events-none absolute max-w-none"
          style={BLED}
        />
      )}
    </span>
  );
}
