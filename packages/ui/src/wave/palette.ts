import { type Lab, fromLch, hex, lab, lch, readable } from "./colour";
import { lerp } from "./loudness";

/** What the take does; each has a colour of its own. */
export type WaveMode = "talk" | "translate" | "ask";
/** Whether the bars stand on a light or a dark ground. */
export type WaveTheme = "light" | "dark";

/** The colours to choose from: the mode's own, one for every mode, or one of the user's own. */
export const WAVE_COLORS = ["mode", "blue", "purple", "green", "pink"] as const;
export type WaveColor = (typeof WAVE_COLORS)[number] | `#${string}`;

const COLOUR = /^#[0-9a-f]{6}$/i;

/** Whether `text` is a colour of one's own as the settings keep it, `#rrggbb`. */
export function isOwnColor(text: string): text is `#${string}` {
  return COLOUR.test(text);
}

/** What a waveform is drawn with. */
export interface Palette {
  base: Lab;
  /** A neighbour of `base`: the second layer's and the light glow's colour. */
  near: Lab;
  /** What a dot turns into as it grows. */
  grow: Lab;
  /** From quiet to loud. It never passes through orange, which is the warnings' colour. */
  heat: readonly Lab[];
}

/** The colour of the clean-up (the tokens' `--fn-polish`), which the line takes while the text is
 *  polished, as the pill around it does. */
export const POLISH_TINT: Readonly<Record<WaveTheme, `#${string}`>> = {
  light: "#6366f1",
  dark: "#8b96fe",
};

/** The colour of the check mark a take ends in: the green of what went well (the tokens' `--fn-ok`),
 *  and a question's own green (`--fn-ask`), each readable as a graphic on its ground. */
export const DONE_MARK: Readonly<Record<WaveTheme, Readonly<Record<"ok" | "ask", `#${string}`>>>> =
  {
    light: { ok: "#00a842", ask: "#0b9781" },
    dark: { ok: "#22c55e", ask: "#21b399" },
  };

/** The grounds a waveform has to stand out from: the lightest of each kind. */
export const WAVE_GROUND: Readonly<Record<WaveTheme, string>> = {
  light: "#ffffff",
  dark: "#2d3344",
};

const palette = (base: string, near: string, grow: string, heat: string[]): Palette => ({
  base: lab(base),
  near: lab(near),
  grow: lab(grow),
  heat: heat.map(lab),
});

const MODES: Readonly<Record<WaveTheme, Readonly<Record<WaveMode, Palette>>>> = {
  light: {
    talk: palette("#2583ff", "#8758f5", "#0a8fb8", [
      "#2583ff",
      "#5b6bf3",
      "#8758f5",
      "#c04bb4",
      "#dc3a78",
    ]),
    translate: palette("#8758f5", "#d64b85", "#2583ff", [
      "#8758f5",
      "#a650dd",
      "#c445bc",
      "#d63f98",
      "#dc3a78",
    ]),
    ask: palette("#0b9781", "#2583ff", "#0a8fb8", [
      "#0b9781",
      "#0f9860",
      "#1b9940",
      "#469712",
      "#7c9300",
    ]),
  },
  dark: {
    talk: palette("#5d9ffe", "#a68efd", "#3fc6de", [
      "#5d9ffe",
      "#8b96fe",
      "#ae8bfb",
      "#e07bd0",
      "#ff75a8",
    ]),
    translate: palette("#a68efd", "#e9729f", "#5d9ffe", [
      "#a68efd",
      "#c487f5",
      "#e07fdd",
      "#f378bf",
      "#ff75a8",
    ]),
    ask: palette("#21b399", "#5d9ffe", "#3fc6de", [
      "#21b399",
      "#3fc581",
      "#6fd262",
      "#a3df48",
      "#cbee50",
    ]),
  },
};

const PINK: Readonly<Record<WaveTheme, string>> = { light: "#d64b85", dark: "#f083b4" };

/** The palettes whose colours belong to the style, from one end to the other. */
export const FIXED = {
  light: {
    aurora: ["#2583ff", "#6366f1", "#8758f5", "#3c78db", "#0a8fb8"].map(lab),
    berry: ["#6366f1", "#8758f5", "#d64b85"].map(lab),
    sunset: ["#de6036", "#d64b85", "#9a4fd8"].map(lab),
    mint: ["#0f927a", "#0b9781", "#0a8fb8"].map(lab),
  },
  dark: {
    aurora: ["#5d9ffe", "#8b96fe", "#a68efd", "#6fb0f2", "#3fc6de"].map(lab),
    berry: ["#8b96fe", "#a68efd", "#e9729f"].map(lab),
    sunset: ["#ff9a7e", "#e9729f", "#b48bf5"].map(lab),
    mint: ["#2cc79c", "#36bfa6", "#3fc6de"].map(lab),
  },
} as const satisfies Record<WaveTheme, Record<string, readonly Lab[]>>;

/** Where a loud voice takes a colour of one's own: a green goes on to yellow-green and every other
 *  colour to rose, as the modes' own do; one that is rose already goes to violet. */
function loudHue(hue: number): number {
  if (hue >= 100 && hue <= 200) return 118;
  const toRose = ((5 - hue + 540) % 360) - 180;
  return Math.abs(toRose) < 45 ? hue - 45 : hue + toRose;
}

/** A palette built from one colour, each part readable on its ground. */
function derived(colour: string, theme: WaveTheme): Palette {
  const ground = WAVE_GROUND[theme];
  // A little more than the floor: a quiet bar is drawn slightly darker (`lit`).
  const base = readable(lab(colour), ground, 3.6);
  const [L, chroma, hue] = lch(base);
  const turned = (by: number): Lab => readable(fromLch(L, chroma, hue + by), ground, 3.6);
  const last = loudHue(hue);
  // A grey stays grey: it has no hue to turn.
  const vivid = chroma < 0.03 ? chroma : Math.max(chroma, 0.19);
  const heat = [0, 0.25, 0.5, 0.75, 1].map((t) =>
    readable(
      fromLch(
        lerp(L, theme === "dark" ? Math.max(L, 0.76) : Math.min(L, 0.58), t),
        lerp(chroma, vivid, t),
        lerp(hue, last, t),
      ),
      ground,
      3.3,
    ),
  );
  return { base, near: turned(40), grow: turned(-35), heat };
}

const cache = new Map<string, Palette>();
const CACHED = 64;

/** The palette of `color` for `mode`; a colour that cannot be read is the mode's own. */
export function paletteFor(color: WaveColor, mode: WaveMode, theme: WaveTheme): Palette {
  if (color === "blue") return MODES[theme].talk;
  if (color === "purple") return MODES[theme].translate;
  if (color === "green") return MODES[theme].ask;
  const own = color === "pink" ? PINK[theme] : color;
  if (!isOwnColor(own)) return MODES[theme][mode];
  const key = `${theme}${own.toLowerCase()}`;
  const known = cache.get(key);
  if (known !== undefined) return known;
  if (cache.size >= CACHED) cache.clear();
  const made = derived(own, theme);
  cache.set(key, made);
  return made;
}

/** One colour for what goes with the waveform (an icon, a rim, a button), readable as a graphic
 *  on `theme`'s ground; `undefined` for the mode's own, which the theme's tokens have. */
export function waveAccent(color: WaveColor, theme: WaveTheme): string | undefined {
  if (color === "mode" || (color.startsWith("#") && !isOwnColor(color))) return undefined;
  return hex(paletteFor(color, "talk", theme).base);
}

/** The louder, the clearer: deeper and more vivid on a light ground, brighter on a dark one. */
export function lit([L, a, b]: Lab, v: number, theme: WaveTheme): string {
  const s = theme === "dark" ? lerp(0.94, 1, v) : lerp(0.9, 1.06, v);
  return hex([L + (theme === "dark" ? lerp(-0.035, 0.07, v) : lerp(0, -0.045, v)), a * s, b * s]);
}
