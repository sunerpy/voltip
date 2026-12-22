import { type RefObject, useLayoutEffect, useRef } from "react";
import { useReducedMotion } from "../hooks/useReducedMotion";
import type { WaveColor, WaveMode } from "./palette";
import type { WaveBar } from "./row";
import { SETTLE, settleWave } from "./settle";
import { sampleWave } from "./styles";
import { BLED, drawBars } from "./surface";

/** What became of the voice once the recording is over: it is being worked on, the text is there, or
 *  the take came to nothing. */
export type SettledPhase = "working" | "done" | "gone";

/** What goes on from one surface's waveform to the next: what `LevelWave` drew last, then the motion
 *  that began from it. It is kept outside the state: a frame changes it without rendering anything. */
export interface WaveTrail {
  /** The bars and their box's left edge in the window. */
  drawn?: { bars: readonly WaveBar[]; left: number };
  run?: SettledRun;
}

/** Everything across is in px from the middle of the surface, which stays where it is when the
 *  surface gets wider. Times are in ms after `started`. */
interface SettledRun {
  bars: readonly WaveBar[];
  started: number;
  centre: number;
  tick: number;
  done?: number;
  cancel?: number;
}

export interface SettledWaveProps {
  trailRef: RefObject<WaveTrail>;
  phase: SettledPhase;
  /** The place kept free for the line, then for the check mark. */
  slotRef: RefObject<HTMLElement | null>;
  wave: string;
  mode: WaveMode;
  color: WaveColor;
  dark: boolean;
  /** The waveform it comes from, in px; without a width it is as wide as its place. */
  width?: number;
  height: number;
}

const shift = (bars: readonly WaveBar[], by: number): WaveBar[] =>
  bars.map((bar) => ({ ...bar, x: bar.x + by }));

/** The waveform after the recording, behind what stands on the same surface: it settles into a line,
 *  the line carries a light while the speech is recognised, and it ends as a check mark or fades.
 *  The steps follow what the take does and take no time of their own from it. */
export function SettledWave({
  trailRef,
  phase,
  slotRef,
  wave,
  mode,
  color,
  dark,
  width,
  height,
}: SettledWaveProps) {
  const still = useReducedMotion();
  const box = useRef<HTMLSpanElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);

  // On every render: what is written beside it moves its place.
  useLayoutEffect(() => {
    const host = box.current;
    const surface = canvas.current;
    if (host === null || surface === null) return undefined;
    const theme = dark ? "dark" : "light";
    const bounds = host.getBoundingClientRect();
    const middle = bounds.left + bounds.width / 2;
    const place = slotRef.current?.getBoundingClientRect();
    const at = place === undefined ? 0 : place.left + place.width / 2 - middle;
    const wide = width ?? place?.width ?? bounds.width;

    const begin = (): SettledRun => {
      const { drawn } = trailRef.current;
      const now = performance.now();
      if (drawn !== undefined) {
        return { bars: shift(drawn.bars, drawn.left - middle), started: now, centre: at, tick: at };
      }
      // Nothing was drawn before it, as when the window comes up now: the line is there already.
      const rest = sampleWave(wave, { mode, color, theme, width: wide, height });
      return { bars: shift(rest, at - wide / 2), started: now - SETTLE.fall, centre: at, tick: at };
    };
    const kept = trailRef.current.run;
    if (phase === "gone" && kept === undefined && trailRef.current.drawn === undefined)
      return undefined;
    // A take that is worked on again, or another one that went well, starts anew.
    const over = kept?.cancel !== undefined || (phase === "working" && kept?.done !== undefined);
    const from = kept === undefined || (over && phase !== "gone") ? begin() : kept;
    const since = (): number => performance.now() - from.started;
    const run: SettledRun = {
      ...from,
      ...(phase === "working"
        ? { centre: at, tick: at }
        : phase === "done"
          ? { done: from.done ?? since(), tick: at }
          : { cancel: from.cancel ?? since() }),
    };
    trailRef.current = { run };

    /** Draws this moment; whether there is another one to draw. */
    const paint = (): boolean => {
      const t = since();
      drawBars(
        surface,
        {
          width: bounds.width,
          height: bounds.height,
          x: bounds.width / 2,
          y: (bounds.height - height) / 2,
        },
        settleWave(run.bars, t, {
          done: run.done,
          cancel: run.cancel,
          theme,
          still,
          width: wide,
          height,
          centre: run.centre,
          tick: run.tick,
        }),
      );
      if (still) return false;
      if (run.cancel !== undefined) return t < run.cancel + SETTLE.fade;
      return run.done === undefined || t < Math.max(run.done, SETTLE.fall) + SETTLE.check;
    };
    let frame: number | undefined;
    const step = (): void => {
      frame = undefined;
      if (document.visibilityState !== "hidden" && paint()) frame = requestAnimationFrame(step);
    };
    const wake = (): void => {
      frame ??= requestAnimationFrame(step);
    };
    if (paint()) wake();
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("resize", wake);
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("resize", wake);
    };
  });

  return (
    <span
      ref={box}
      aria-hidden
      data-testid="settled-wave"
      data-wave={wave}
      data-phase={phase}
      className="pointer-events-none absolute inset-0 -z-10">
      <canvas ref={canvas} className="absolute max-w-none" style={BLED} />
    </span>
  );
}
