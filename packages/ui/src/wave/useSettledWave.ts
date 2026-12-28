import type { ThemeId } from "@voltip/shared";
import { type RefObject, useLayoutEffect } from "react";
import { useReducedMotion } from "../hooks/useReducedMotion";
import {
  type WaveColor,
  type WaveMode,
  doneMark,
  polishTint,
  waveColorIn,
  waveTheme,
} from "./palette";
import type { WaveBar } from "./row";
import { SETTLE, settleWave } from "./settle";
import { sampleWave } from "./styles";
import { boxOf, drawBars, snapped } from "./surface";

/** What became of the voice once the recording is over: it is being worked on, the text is there, or
 *  the take came to nothing. */
export type SettledPhase = "working" | "done" | "gone";

/** What goes on from one surface's waveform to the next: what `LevelWave` drew last, then the motion
 *  that began from it. It is kept outside the state: a frame changes it without rendering anything. */
export interface WaveTrail {
  /** The bars, and where they begin: from the middle of the surface, as in the motion. */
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
  /** When the clean-up began. */
  tint?: number;
}

export interface SettledWaveInput {
  /** The canvas of the surface, which `LevelWave` drew on before. */
  surfaceRef: RefObject<HTMLCanvasElement | null>;
  trailRef: RefObject<WaveTrail>;
  /** Without one there is nothing after a recording to show: none ran, or it still does. */
  phase: SettledPhase | undefined;
  /** The place kept free for the line, then for the check mark. */
  slotRef: RefObject<HTMLElement | null>;
  wave: string;
  mode: WaveMode;
  color: WaveColor;
  /** The theme it is drawn in. */
  theme: ThemeId;
  /** What the check mark says: that a text went in, or that this is an answer, in its own colour. */
  check?: "ok" | "ask";
  /** The text is being polished: the line has the clean-up's colour. */
  polishing?: boolean;
  /** The waveform it comes from, in px; without a width it is as wide as its place. */
  width?: number;
  height: number;
}

const shift = (bars: readonly WaveBar[], by: number): WaveBar[] =>
  bars.map((bar) => ({ ...bar, x: bar.x + by }));

/** Draws the waveform after the recording, on the canvas it was on: it settles into a line, the line
 *  carries a light while the speech is recognised, and it ends as a check mark or fades. The steps
 *  follow what the take does and take no time of their own from it. It belongs to the component that
 *  holds the surface, whose effects come after those of everything that stands on it. */
export function useSettledWave({
  surfaceRef,
  trailRef,
  phase,
  slotRef,
  wave,
  mode,
  color,
  theme,
  check = "ok",
  polishing = false,
  width,
  height,
}: SettledWaveInput): void {
  const still = useReducedMotion();

  // On every render: what is written beside it moves its place.
  useLayoutEffect(() => {
    if (phase === undefined) {
      if (trailRef.current.run !== undefined) trailRef.current = {};
      return undefined;
    }
    const surface = surfaceRef.current;
    if (surface === null) return undefined;
    const ground = waveTheme(theme);
    const bounds = boxOf(surface);
    const middle = bounds.left + bounds.width / 2;
    const place = slotRef.current?.getBoundingClientRect();
    const at = place === undefined ? 0 : place.left + place.width / 2 - middle;
    const wide = width ?? place?.width ?? bounds.width;

    const begin = (): SettledRun => {
      const { drawn } = trailRef.current;
      const now = performance.now();
      if (drawn !== undefined) {
        return { bars: shift(drawn.bars, drawn.left), started: now, centre: at, tick: at };
      }
      // Nothing was drawn before it, as when the window comes up now: the line is there already.
      const rest = sampleWave(wave, {
        mode,
        color: waveColorIn(theme, color, mode),
        theme: ground,
        width: wide,
        height,
      });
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
        ? { centre: at, tick: at, tint: polishing ? (from.tint ?? since()) : undefined }
        : phase === "done"
          ? { done: from.done ?? since(), tick: at }
          : { cancel: from.cancel ?? since() }),
    };
    trailRef.current = { run };

    const area = {
      width: bounds.width,
      height: bounds.height,
      x: bounds.width / 2,
      y: snapped((bounds.height - height) / 2),
    };
    /** Draws this moment; whether there is another one to draw. */
    const paint = (): boolean => {
      const t = since();
      drawBars(
        surface,
        area,
        settleWave(run.bars, t, {
          done: run.done,
          cancel: run.cancel,
          theme: ground,
          still,
          width: wide,
          height,
          centre: run.centre,
          tick: run.tick,
          tint: run.tint === undefined ? undefined : { color: polishTint(theme), at: run.tint },
          check: doneMark(theme, check),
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
      // What comes next draws at once, or there is nothing.
      drawBars(surface, area, []);
    };
  });
}
