import type { LevelPoint } from "./loudness";
import { clamp01, lerp } from "./loudness";
import type { Palette, WaveTheme } from "./palette";

// What the waveform styles are built from: a bar, the moment it is drawn for, and a row of bars.

/** Where along the gradient, the colour, and how opaque it is (1 when absent). */
export type ColourStop = readonly [number, string, number?];

/** A highlight, a rim or a flake inside a bar, in px from the bar's top left corner. */
export interface WaveSpark {
  y: number;
  h: number;
  color: string;
  alpha: number;
  /** As wide as the bar unless given. */
  x?: number;
  w?: number;
  /** Corner radius. */
  r?: number;
  /** Its own gradient, top to bottom, in place of `color`. */
  fill?: readonly ColourStop[];
  /** The corners of a polygon drawn in place of the rectangle; `y` and `h` then only say where
   *  `fill` runs. */
  pts?: readonly (readonly [number, number])[];
}

/** One bar in px from the waveform's top left corner. `color` is always its main colour. */
export interface WaveBar {
  x: number;
  y: number;
  w: number;
  h: number;
  r: number;
  color: string;
  alpha: number;
  /** `back` is drawn first and reads as a shadow. */
  layer: "back" | "front";
  glow?: { color: string; radius: number; alpha: number };
  /** A gradient from top to bottom in place of `color`. */
  fill?: readonly ColourStop[];
  /** A second gradient from left to right over it, which makes the bar look round. */
  across?: readonly ColourStop[];
  spark?: readonly WaveSpark[];
  /** The colour of its stretch of the line the bars settle into (`settleWave`); `color` when
   *  absent. */
  line?: string;
  /** Drawn in place of the bar: a line with round ends through these points, `[x0, y0, x1, y1, …]`,
   *  `h` thick, in `across` from its left end to its right one. */
  path?: readonly number[];
}

/** What a style draws one moment from. */
export interface WaveFrame {
  /** How many bars there are, how wide each is and how far apart, and where the first begins. */
  count: number;
  bar: number;
  gap: number;
  x0: number;
  width: number;
  height: number;
  /** Px on a waveform 30 px high → px on this one. */
  px: (reference: number) => number;
  history: readonly LevelPoint[];
  /** The voice's strength at a time. */
  env: (time: number) => number;
  /** The time the bar `k` steps from where the voice arrives shows, `ms` per step and `far` steps
   *  to the last one. */
  heard: (k: number, ms: number, far: number) => number;
  /** A slow swing of ±6 %, so that a long sound does not stand still either. */
  sway: (k: number) => number;
  now: number;
  /** Where a light that moves on its own has got to: `now`, or one fixed moment with less motion. */
  flow: number;
  still: boolean;
  theme: WaveTheme;
  palette: Palette;
}

/** How long the bars are next to each other, by their distance from the middle: the outline looks
 *  like a voice, not like a lens. */
const GRAIN = [
  1, 0.7, 0.92, 0.58, 0.86, 0.66, 0.96, 0.54, 0.8, 0.62, 0.9, 0.56, 0.84, 0.64, 0.92, 0.58, 0.8,
  0.6,
];
export const cycle = (values: readonly number[], i: number): number =>
  values[Math.round(i) % values.length] ?? 1;
export const grain = (d: number, amount = 1): number => 1 - (1 - cycle(GRAIN, d)) * amount;
/** High in the middle, low at the ends; `edge` is the ends' share. */
export const dome = (u: number, edge: number, pow = 1): number =>
  edge + (1 - edge) * Math.cos((u * Math.PI) / 2) ** pow;

/** One bar of the row: its number, its distance from the middle, that distance from 0 to 1, how far
 *  along the row it is from 0 to 1, and its left edge. */
export interface Slot {
  i: number;
  d: number;
  u: number;
  p: number;
  x: number;
}

export function row(f: WaveFrame, each: (slot: Slot) => WaveBar | readonly WaveBar[]): WaveBar[] {
  const c = (f.count - 1) / 2;
  const slots = Array.from({ length: f.count }, (_, i): Slot => {
    const d = Math.abs(i - c);
    return { i, d, u: d / c, p: i / (f.count - 1), x: f.x0 + i * (f.bar + f.gap) };
  });
  return slots.flatMap(each);
}

export function centred(
  f: WaveFrame,
  x: number,
  w: number,
  h: number,
  color: string,
  more: Partial<WaveBar> = {},
): WaveBar {
  return {
    x,
    y: (f.height - h) / 2,
    w,
    h,
    r: w / 2,
    color,
    alpha: 1,
    layer: "front",
    ...more,
  };
}

/** From a dot to nearly the whole height. */
export const tall = (f: WaveFrame, k: number, top = 29): number =>
  lerp(f.bar, f.px(top), clamp01(k));
/** Steps from the middle to the last bar. */
export const half = (f: WaveFrame): number => (f.count - 1) / 2;
