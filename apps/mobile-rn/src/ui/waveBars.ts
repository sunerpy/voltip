// The recording's wave, computed (docs/mobile-rn.md §5): bars around a middle that follow how loud
// the microphone is and take a warmer colour the louder it gets, as on the desktop. There is only
// the loudness to draw, no spectrum: the bars differ by where they are, by a fixed grain, and by
// when the sound reaches them, the middle first. The same samples always give the same bars.

import type { ThemeId } from "@voltip/shared";

/** How loud the microphone was, 0 to 1 (`levelFraction`), and when (ms). */
export interface LevelSample {
  t: number;
  level: number;
}

export interface WaveBar {
  height: number;
  color: string;
}

export const WAVE = { bars: 15, bar: 4, gap: 3, min: 4, max: 29 } as const;
/** How long a sample can still be seen: the slowest colour, and the way out to the last bar. */
export const WAVE_MEMORY_MS = 3000;

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** The level in the picture: quiet below about −52 dBFS, full at −12; speech between 0.4 and 0.8. */
const loudness = (level: number) => clamp01((level - 0.14) / 0.66) ** 1.15;

/** The loudness at any time, risen in `attack` and fallen in `release` ms: exact between two
 *  samples, so it does not depend on how often it is drawn. The first sample is where it starts. */
function follow(samples: readonly LevelSample[], attack: number, release: number) {
  const step = (from: number, to: number, ms: number) =>
    to + (from - to) * Math.exp(-Math.max(0, ms) / (to > from ? attack : release));
  const points: { t: number; at: number; goal: number }[] = [];
  for (const { t, level } of samples) {
    const goal = loudness(level);
    const last = points.at(-1);
    points.push({ t, goal, at: last === undefined ? goal : step(last.at, last.goal, t - last.t) });
  }
  return (time: number) => {
    // The newest sample at that time: nearly always one of the last few.
    let i = points.length - 1;
    while (i >= 0 && (points[i]?.t ?? 0) > time) i -= 1;
    const last = points[i];
    return last === undefined ? (points[0]?.at ?? 0) : step(last.at, last.goal, time - last.t);
  };
}

type Lab = readonly [number, number, number];
const BLACK: Lab = [0, 0, 0];

const linear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const gamma = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);

/** `#rrggbb` in OKLab, where the colours between two others do not turn grey. */
function lab(hex: string): Lab {
  const channel = (i: number) => linear(parseInt(hex.slice(i, i + 2), 16) / 255);
  const [r, g, b] = [channel(1), channel(3), channel(5)];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function srgb([L, a, b]: Lab): string {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return `#${[
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ]
    .map((c) =>
      Math.round(clamp01(gamma(clamp01(c))) * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

/** From the talking blue over violet and magenta to rose, the loudest. */
const DAY = ["#2583ff", "#5b6bf3", "#8758f5", "#c04bb4", "#dc3a78"] as const;
const NIGHT = ["#5d9ffe", "#8b96fe", "#ae8bfb", "#e07bd0", "#ff75a8"] as const;
/** From quiet to loud, in each theme's colour of talking. Where that is not the blue it turns only a
 *  little, or it would be the colour of a translation (the desktop's `paletteFor`). */
export const WAVE_COLOURS: Readonly<Record<ThemeId, readonly string[]>> = {
  glass: DAY,
  glass_dark: NIGHT,
  dawn: ["#da6b47", "#de6b46", "#d45e37", "#c74d23", "#b93c07"],
  dusk: ["#d48069", "#df8a73", "#e9957d", "#f49f88", "#feaa92"],
  mint: ["#3c97ba", "#3995be", "#2b89b8", "#1a7aae", "#046ba5"],
  deepsea: ["#35a4b8", "#38aec8", "#3db8da", "#44c2eb", "#4dccfe"],
  light: DAY,
  dark: NIGHT,
  warm: ["#c87658", "#c06948", "#b45935", "#a94920", "#9d3701"],
  graphite: NIGHT,
};
const stops = new Map<ThemeId, readonly Lab[]>();

function stopsOf(theme: ThemeId): readonly Lab[] {
  const known = stops.get(theme);
  if (known !== undefined) return known;
  const made = WAVE_COLOURS[theme].map(lab);
  stops.set(theme, made);
  return made;
}

function warmth(along: readonly Lab[], t: number): string {
  const at = clamp01(t) * (along.length - 1);
  const i = Math.min(along.length - 2, Math.floor(at));
  const [from = BLACK, to = from] = along.slice(i, i + 2);
  return srgb([
    lerp(from[0], to[0], at - i),
    lerp(from[1], to[1], at - i),
    lerp(from[2], to[2], at - i),
  ]);
}

/** The fixed lengths by distance from the middle: an outline like a voice's, not a lens's. */
const GRAIN = [1, 0.7, 0.92, 0.58, 0.86, 0.66, 0.96, 0.54] as const;
const MIDDLE = (WAVE.bars - 1) / 2;

/** How long bar `d` bars from the middle is next to the others. */
function shape(d: number): number {
  const dome = 0.36 + 0.64 * Math.cos((d / MIDDLE) * (Math.PI / 2)) ** 0.7;
  return dome * (1 - (1 - (GRAIN[d] ?? 1)) * 0.85);
}

function draw(loud: (d: number) => number, warm: (d: number) => number, theme: ThemeId): WaveBar[] {
  const colours = stopsOf(theme);
  return Array.from({ length: WAVE.bars }, (_, i) => {
    const d = Math.abs(i - MIDDLE);
    return {
      height: lerp(WAVE.min, WAVE.max, clamp01(loud(d) * shape(d))),
      color: warmth(colours, (warm(d) * (0.72 + 0.28 * shape(d))) ** 1.2),
    };
  });
}

/** The bars at `now`. */
export function waveBars(samples: readonly LevelSample[], now: number, theme: ThemeId): WaveBar[] {
  const loud = follow(samples, 50, 180);
  // The colour goes with the last few words, the height with each: it does not flicker in speech.
  const warm = follow(samples, 90, 480);
  // A long sound still moves a little.
  const sway = (d: number) => 1 + 0.06 * Math.sin(now / 210 + d * 1.9);
  return draw(
    (d) => loud(now - d * 20) * sway(d),
    (d) => warm(now - d * 20),
    theme,
  );
}

/** The bars with reduced motion: they stand at speech, in the colour of talking. */
export function stillBars(theme: ThemeId): WaveBar[] {
  return draw(
    () => 0.6,
    () => 0,
    theme,
  );
}
