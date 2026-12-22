import { type Lab, hex, lab, ramp } from "./colour";
import { type LevelPoint, clamp01, ease, follower, lerp } from "./loudness";
import {
  FIXED,
  type Palette,
  type WaveColor,
  type WaveMode,
  type WaveTheme,
  lit,
  paletteFor,
} from "./palette";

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
}

export interface WaveInput {
  /** Oldest first, about three seconds of it; none reads as quiet. */
  history?: readonly LevelPoint[];
  /** The moment to draw, on the samples' clock; it may lie between two of them. */
  now?: number;
  mode?: WaveMode;
  theme?: WaveTheme;
  /** Styles with colours of their own ignore it. */
  color?: WaveColor;
  /** The waveform's box in px. A wider one holds more bars, not wider ones. */
  width?: number;
  height?: number;
  /** Less motion: every bar shows the current loudness, and nothing drifts. */
  still?: boolean;
}

/** The size the styles are drawn for. */
export const WAVE_WIDTH = 102;
export const WAVE_HEIGHT = 30;

/** How long the voice takes from the first bar that hears it to the last, at most. */
const LAG_MAX_MS = 900;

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
  still: boolean;
  theme: WaveTheme;
  palette: Palette;
}

/** A waveform style. Adding one is adding its record here. */
export interface WaveStyle {
  id: string;
  /** Whether its colours are its own, so that the colour setting does not apply. */
  fixed: boolean;
  /** A bar and the gap after it, in px on a waveform 30 px high. */
  bar: number;
  gap: number;
  draw: (frame: WaveFrame) => WaveBar[];
}

/** How long the bars are next to each other, by their distance from the middle: the outline looks
 *  like a voice, not like a lens. */
const GRAIN = [
  1, 0.7, 0.92, 0.58, 0.86, 0.66, 0.96, 0.54, 0.8, 0.62, 0.9, 0.56, 0.84, 0.64, 0.92, 0.58, 0.8,
  0.6,
];
const cycle = (values: readonly number[], i: number): number =>
  values[Math.round(i) % values.length] ?? 1;
const grain = (d: number, amount = 1): number => 1 - (1 - cycle(GRAIN, d)) * amount;
/** High in the middle, low at the ends; `edge` is the ends' share. */
const dome = (u: number, edge: number, pow = 1): number =>
  edge + (1 - edge) * Math.cos((u * Math.PI) / 2) ** pow;

const WHITE: Lab = lab("#ffffff");

/** One bar of the row: its number, its distance from the middle, that distance from 0 to 1, how far
 *  along the row it is from 0 to 1, and its left edge. */
interface Slot {
  i: number;
  d: number;
  u: number;
  p: number;
  x: number;
}

function row(f: WaveFrame, each: (slot: Slot) => WaveBar | readonly WaveBar[]): WaveBar[] {
  const c = (f.count - 1) / 2;
  const slots = Array.from({ length: f.count }, (_, i): Slot => {
    const d = Math.abs(i - c);
    return { i, d, u: d / c, p: i / (f.count - 1), x: f.x0 + i * (f.bar + f.gap) };
  });
  return slots.flatMap(each);
}

function centred(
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
const tall = (f: WaveFrame, k: number, top = 29): number => lerp(f.bar, f.px(top), clamp01(k));
/** Steps from the middle to the last bar. */
const half = (f: WaveFrame): number => (f.count - 1) / 2;

/** From 0 to 1 as a bar becomes heard at all. */
const audible = (v: number): number => ease(clamp01(v * 9));
/** How long the n-th bar of a moving row is: it keeps its length as it moves. */
const own = (n: number): number => 1 - (0.3 * ((((n * 5) % 7) + 7) % 7)) / 6;

/** New sound comes in at the right and moves left as it fades. */
function flow(f: WaveFrame): WaveBar[] {
  const pitch = f.bar + f.gap;
  const right = f.width - f.bar;
  // One bar is this much time; a wide waveform moves faster, so that it holds what is remembered.
  const slot = Math.min(90, (2700 * pitch) / f.width);
  const quick = follower(f.history, 30, 90);
  const base = f.palette.base;
  const fade = (x: number): number => ease(clamp01(x / (f.width * 0.55)));
  const out: WaveBar[] = [];
  const put = (x: number, h: number, v: number, alpha: number): void => {
    if (alpha > 0.01) out.push(centred(f, x, f.bar, h, lit(base, v, f.theme), { alpha }));
  };
  const places = Math.floor(right / pitch);
  if (f.still) {
    const v = quick(f.now);
    for (let k = 0; k <= places; k++) {
      const x = right - k * pitch;
      put(x, tall(f, v * grain(k)), v, fade(x));
    }
    return out;
  }
  // Where nothing is heard stands a row of dots that never moves; a passing bar takes a dot's place.
  for (let k = 0; k <= places; k++) {
    const x = right - k * pitch;
    put(x, f.bar, 0, fade(x) * (1 - audible(quick(f.now - k * slot))));
  }
  const newest = Math.floor(f.now / slot);
  const phase = f.now / slot - newest;
  for (let k = 0; k <= places + 1; k++) {
    const x = right - pitch * (k + phase);
    if (x < 0) break;
    // A bar is the mean of three moments of its slot. The newest one has only the part that has
    // passed, so it grows instead of jumping.
    const start = (newest - k) * slot;
    const span = Math.min(slot, f.now - start);
    const v =
      (quick(start + span / 6) + quick(start + span / 2) + quick(start + (span * 5) / 6)) / 3;
    put(
      x,
      tall(f, v * 1.06 * own(newest - k)),
      v,
      fade(x) * audible(v) * (k === 0 ? ease(clamp01(phase * 1.6)) : 1),
    );
  }
  return out;
}

const STYLES = [
  {
    // One colour, round bars.
    id: "mode",
    fixed: false,
    bar: 3,
    gap: 3,
    draw: (f) =>
      row(f, ({ d, u, x }) => {
        const v = f.env(f.heard(d, 22, half(f)));
        const h = tall(f, v * dome(u, 0.34, 0.7) * grain(d) * f.sway(d));
        return centred(f, x, f.bar, h, lit(f.palette.base, v, f.theme));
      }),
  },
  {
    // Blue, violet and cyan along the row.
    id: "aurora",
    fixed: true,
    bar: 3,
    gap: 2,
    draw: (f) =>
      row(f, ({ i, u, p, x }) => {
        const v = f.env(f.heard(i, 14, f.count - 1));
        const wave = 0.86 + 0.14 * Math.sin(i * 0.95 + 0.6);
        const h = tall(f, v * dome(u, 0.42, 0.6) * wave * grain(i * 5 + 1, 0.7) * f.sway(i), 28);
        return centred(f, x, f.bar, h, lit(ramp(FIXED[f.theme].aurora, p), v, f.theme));
      }),
  },
  {
    // The colour follows the loudness. It moves more slowly than the height: the height follows
    // each word and the colour the last few, so that it does not flicker.
    id: "heat",
    fixed: false,
    bar: 4,
    gap: 3,
    draw: (f) => {
      const tone = follower(f.history, 90, 480);
      return row(f, ({ d, u, x }) => {
        const at = f.heard(d, 20, half(f));
        const shape = dome(u, 0.36, 0.7) * grain(d, 0.85);
        const colour = ramp(f.palette.heat, (tone(at) * (0.72 + 0.28 * shape)) ** 1.2);
        return centred(f, x, f.bar, tall(f, f.env(at) * shape * f.sway(d)), hex(colour));
      });
    },
  },
  {
    // A taller, fainter row behind that falls more slowly.
    id: "echo",
    fixed: false,
    bar: 3,
    gap: 5,
    draw: (f) => {
      const slow = follower(f.history, 70, 620);
      const near = hex(f.palette.near);
      const back = row(f, ({ d, u, x }) => {
        const v = slow(f.heard(d, 24, half(f)));
        const w = lerp(f.bar, (f.bar * 7) / 3, ease(clamp01(v * 5)));
        const h = tall(f, v * 1.14 * dome(u, 0.36, 0.7) * grain(d, 0.55), 30);
        return centred(f, x + (f.bar - w) / 2, w, h, near, {
          alpha: f.theme === "dark" ? 0.36 : 0.26,
          layer: "back",
        });
      });
      const front = row(f, ({ d, u, x }) => {
        const v = f.env(f.heard(d, 24, half(f)));
        const h = tall(f, v * dome(u, 0.28, 0.75) * grain(d, 0.9) * f.sway(d), 25);
        return centred(f, x, f.bar, h, lit(f.palette.base, v, f.theme));
      });
      return [...back, ...front];
    },
  },
  {
    // Many thin bars with square ends, like a recorder's.
    id: "fine",
    fixed: false,
    bar: 1.5,
    gap: 1.5,
    draw: (f) =>
      row(f, ({ d, u, x }) => {
        const k = d - 0.5;
        const v = f.env(f.heard(k, 13, half(f)));
        const h = lerp(f.px(2), f.px(29), clamp01(v * dome(u, 0.42) * grain(k * 3 + 1, 0.85)));
        return centred(f, x, f.bar, h, lit(f.palette.base, v, f.theme), { r: 0.5 });
      }),
  },
  {
    // A few thick round bars.
    id: "bold",
    fixed: true,
    bar: 8,
    gap: 6,
    draw: (f) =>
      row(f, ({ d, u, p, x }) => {
        const v = f.env(f.heard(d, 34, half(f)));
        const w = lerp((f.bar * 5) / 8, f.bar, ease(clamp01(v * 3)));
        const share = cycle([1, 0.74, 0.94, 0.78], d);
        const k = (v * dome(u, 0.42, 0.8) * share * f.sway(d) - 0.04) / 0.96;
        const h = lerp(w, f.px(29), clamp01(k));
        return centred(
          f,
          x + (f.bar - w) / 2,
          w,
          h,
          lit(ramp(FIXED[f.theme].berry, p), v, f.theme),
        );
      }),
  },
  {
    // Thin bars in a smooth arc whose light grows with the voice.
    id: "glow",
    fixed: false,
    bar: 2.5,
    gap: 5.5,
    draw: (f) => {
      const { base, near } = f.palette;
      const dark = f.theme === "dark";
      return row(f, ({ d, u, x }) => {
        const v = f.env(f.heard(d, 22, half(f)));
        const core = dark ? hex(ramp([base, WHITE], lerp(0.12, 0.72, v))) : lit(base, v, f.theme);
        const glow = dark
          ? { color: hex(base), radius: lerp(2, 7, v), alpha: lerp(0.25, 1, v) }
          : {
              color: hex(ramp([base, near], 0.6)),
              radius: lerp(1.5, 7, Math.sqrt(v)),
              alpha: lerp(0.1, 0.54, Math.sqrt(v)),
            };
        const h = tall(f, v * dome(u, 0.16) * grain(d, 0.22) * f.sway(d), 27);
        return centred(f, x, f.bar, h, core, { glow });
      });
    },
  },
  {
    // Dots in the quiet; the louder it gets, the more of them grow into bars.
    id: "dots",
    fixed: false,
    bar: 4,
    gap: 4,
    draw: (f) =>
      row(f, ({ d, u, x }) => {
        const v = f.env(f.heard(d, 18, half(f)));
        const from = 0.84 * u ** 1.3;
        const k = clamp01((v - from) / (1 - from)) * dome(u, 0.62) * grain(d, 0.5) * f.sway(d);
        const colour = ramp([f.palette.base, f.palette.grow], k);
        return centred(f, x, f.bar, tall(f, k), lit(colour, v, f.theme));
      }),
  },
  { id: "flow", fixed: false, bar: 3, gap: 2, draw: flow },
  {
    // Orange in the middle, rose and violet at the ends.
    id: "sunset",
    fixed: true,
    bar: 5,
    gap: 3,
    draw: (f) =>
      row(f, ({ d, u, x }) => {
        const v = f.env(f.heard(d, 26, half(f)));
        const w = lerp((f.bar * 4) / 5, f.bar, ease(clamp01(v * 4)));
        const h = lerp(w, f.px(29), clamp01(v * dome(u, 0.2) * grain(d, 0.36) * f.sway(d)));
        const colour = ramp(FIXED[f.theme].sunset, u ** 0.9);
        return centred(f, x + (f.bar - w) / 2, w, h, lit(colour, v * 0.8, f.theme));
      }),
  },
  {
    // Bars that stand on a line, with a fainter reflection below it.
    id: "mint",
    fixed: true,
    bar: 3,
    gap: 3,
    draw: (f) => {
      const line = f.height / 2 + f.bar / 2 + f.px(3.5) * f.env(f.now);
      return row(f, ({ i, u, p, x }) => {
        const v = f.env(f.heard(i, 16, f.count - 1));
        const k = clamp01(v * dome(u, 0.34, 0.8) * grain(i * 3, 0.9) * f.sway(i));
        const h = lerp(f.bar, line - 0.5, k);
        const color = lit(ramp(FIXED[f.theme].mint, p), v, f.theme);
        const top = centred(f, x, f.bar, h, color, { y: line - h });
        const m = Math.min((h - f.bar) * 0.52, f.height - line - 1.5);
        if (m < 0.4) return top;
        const below = centred(f, x, f.bar, m, color, {
          y: line + 1.5,
          r: Math.min(f.bar, m) / 2,
          alpha: f.theme === "dark" ? 0.42 : 0.34,
          layer: "back",
        });
        return [below, top];
      });
    },
  },
] as const satisfies readonly WaveStyle[];

/** The waveform styles in the order the settings list them. */
export type WaveId = (typeof STYLES)[number]["id"];
export const WAVE_STYLES: readonly (WaveStyle & { id: WaveId })[] = STYLES;
export const DEFAULT_WAVE: WaveId = "heat";

export function isWaveId(value: unknown): value is WaveId {
  return WAVE_STYLES.some((style) => style.id === value);
}

/** The style of that name, or the default one for a name this build does not know. */
export function waveStyle(id: string): WaveStyle & { id: WaveId } {
  const style =
    WAVE_STYLES.find((s) => s.id === id) ?? WAVE_STYLES.find((s) => s.id === DEFAULT_WAVE);
  if (style === undefined) throw new Error("no waveform styles");
  return style;
}

/** To the half pixel, so that bars stay crisp on ordinary screens too. */
const crisp = (v: number): number => Math.max(1, Math.round(v * 2) / 2);

/** Every bar of the style `id` at `now`: the same input always gives the same bars. */
export function sampleWave(
  id: string,
  {
    history = [],
    now = 0,
    mode = "talk",
    theme = "light",
    color = "mode",
    width = WAVE_WIDTH,
    height = WAVE_HEIGHT,
    still = false,
  }: WaveInput = {},
): WaveBar[] {
  const style = waveStyle(id);
  // A higher waveform has somewhat thicker bars, and a wider one has more of them.
  const thicker = Math.sqrt(height / WAVE_HEIGHT);
  const bar = crisp(style.bar * thicker);
  const gap = crisp(style.gap * thicker);
  const count = Math.max(3, Math.floor((width + gap) / (bar + gap)));
  const env = follower(history);
  return style.draw({
    count,
    bar,
    gap,
    x0: Math.floor((width - (count * (bar + gap) - gap)) / 2),
    width,
    height,
    px: (reference) => (reference * height) / WAVE_HEIGHT,
    history,
    env,
    heard: (k, ms, far) => (still ? now : now - k * Math.min(ms, LAG_MAX_MS / Math.max(1, far))),
    sway: (k) => (still ? 1 : 1 + 0.06 * Math.sin(now / 210 + k * 1.9)),
    now,
    still,
    theme,
    palette: paletteFor(color, mode, theme),
  });
}
