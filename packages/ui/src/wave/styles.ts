import { type Lab, hex, lab, ramp } from "./colour";
import { type LevelPoint, clamp01, ease, follower, lerp } from "./loudness";
import { FIXED, type WaveColor, type WaveMode, type WaveTheme, lit, paletteFor } from "./palette";
import { type WaveBar, type WaveFrame, centred, cycle, dome, grain, half, row, tall } from "./row";
import { liuli, plumgold, prism } from "./tinted";

export type { ColourStop, WaveBar, WaveSpark } from "./row";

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

/** The moment a light that moves on its own stays at with less motion. */
export const STILL_AT = 15_000;

/** How long the voice takes from the first bar that hears it to the last, at most. */
const LAG_MAX_MS = 900;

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

const WHITE: Lab = lab("#ffffff");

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
  { id: "liuli", fixed: true, bar: 5, gap: 3, draw: liuli },
  { id: "plumgold", fixed: true, bar: 3, gap: 1, draw: plumgold },
  { id: "prism", fixed: true, bar: 2.5, gap: 2, draw: prism },
] as const satisfies readonly WaveStyle[];

/** Every waveform style; the settings list them in the order of `OVERLAY_WAVES`. */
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
    flow: still ? STILL_AT : now,
    still,
    theme,
    palette: paletteFor(color, mode, theme),
  });
}
