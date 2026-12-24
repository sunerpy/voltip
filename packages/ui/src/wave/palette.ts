import { type ThemeId, isDarkTheme } from "@voltip/shared";
import { type Lab, fromLch, hex, lab, lch, readable, shownLch } from "./colour";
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
  /** From quiet to loud. A blue, a violet or a green never passes through orange, which is the
   *  warnings' colour. */
  heat: readonly Lab[];
}

/** What a theme gives what a take is for and the clean-up, as in the tokens (`--fn-*`), which a canvas
 *  does not read. A theme that is not here has the blue, the violet and the green of `MODES`. */
export const THEME_HUES: Readonly<
  Partial<Record<ThemeId, Readonly<Record<WaveMode | "polish", `#${string}`>>>>
> = {
  dawn: { talk: "#e8653a", translate: "#c14cae", ask: "#6876e0", polish: "#8f55d0" },
  mint: { talk: "#0a8fb8", translate: "#8069e4", ask: "#4b9840", polish: "#6366f1" },
  warm: { talk: "#b85c38", translate: "#8e4882", ask: "#668a3a", polish: "#6e519d" },
  dusk: { talk: "#ff9a7e", translate: "#d98fe6", ask: "#9aa8fb", polish: "#b995ed" },
  deepsea: { talk: "#3fc6de", translate: "#a79fff", ask: "#7bd68a", polish: "#84a8fd" },
};

/** Whether `theme` is a dark ground for a waveform. */
export function waveTheme(theme: ThemeId): WaveTheme {
  return isDarkTheme(theme) ? "dark" : "light";
}

/** `color` as `theme` has it: the mode's own is that of the theme. */
export function waveColorIn(theme: ThemeId, color: WaveColor, mode: WaveMode): WaveColor {
  return color === "mode" ? (THEME_HUES[theme]?.[mode] ?? color) : color;
}

/** The colour of the clean-up (`--fn-polish`), which the line takes while the text is polished, as
 *  the pill around it does. */
export function polishTint(theme: ThemeId): `#${string}` {
  const ground = waveTheme(theme);
  const own = THEME_HUES[theme]?.polish ?? (ground === "dark" ? "#8b96fe" : "#6366f1");
  return hex(readable(lab(own), WAVE_GROUND[ground], 3.3));
}

/** The colour of the check mark a take ends in, readable as a graphic on its ground: the green of
 *  what went well (`--fn-ok`), or an answer's own colour (`--fn-ask`). */
export function doneMark(theme: ThemeId, kind: "ok" | "ask"): `#${string}` {
  const ground = waveTheme(theme);
  if (kind === "ok") return ground === "dark" ? "#22c55e" : "#00a842";
  return hex(paletteFor(waveColorIn(theme, "mode", "ask"), "ask", ground).base);
}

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

/** The colours of `THEME_HUES`. A loud voice turns them this little (in degrees), or it would have the
 *  colour of something else the take can be for: it is seen in how deep they get instead. */
const THEMED: ReadonlySet<string> = new Set(
  Object.values(THEME_HUES).flatMap((hues) => Object.values(hues)),
);
const THEMED_TURN = 16;

/** Where a loud voice takes a colour of one's own: a green goes on to yellow-green and every other
 *  colour to rose, as the modes' own do; one that is rose already goes to violet. */
function loudHue(hue: number, most: number): number {
  const green = hue >= 100 && hue <= 200;
  const toRose = ((5 - hue + 540) % 360) - 180;
  if (most < 45) {
    // Between a coral and rose lies the red of what failed: it only gets deeper.
    const goal = green ? 118 - hue : toRose < 0 && toRose > -45 ? 0 : toRose;
    return hue + Math.max(-most, Math.min(most, goal));
  }
  if (green) return 118;
  return Math.abs(toRose) < 45 ? hue - 45 : hue + toRose;
}

/** A palette built from one colour, each part readable on its ground. */
function derived(colour: string, theme: WaveTheme): Palette {
  const ground = WAVE_GROUND[theme];
  // A little more than the floor: a quiet bar is drawn slightly darker (`lit`).
  const base = readable(lab(colour), ground, 3.6);
  const [L, chroma, hue] = lch(base);
  const turned = (by: number): Lab => readable(fromLch(L, chroma, hue + by), ground, 3.6);
  // A grey stays grey: it has no hue to turn.
  const vivid = chroma < 0.03 ? chroma : Math.max(chroma, 0.19);
  const dark = theme === "dark";
  const themed = THEMED.has(colour);
  const last = loudHue(hue, themed ? THEMED_TURN : 180);
  // The lightness and the chroma of a quiet and of a loud bar.
  const [quiet, loud] = themed
    ? [
        lch(shownLch(L + (dark ? -0.1 : 0.08), chroma * 0.86, hue)),
        lch(shownLch(L + (dark ? 0.03 : -0.1), vivid, last)),
      ]
    : [
        [L, chroma],
        [dark ? Math.max(L, 0.76) : Math.min(L, 0.58), vivid],
      ];
  const [pale = L, faint = chroma] = quiet;
  const [strong = L, rich = vivid] = loud;
  const heat = [0, 0.25, 0.5, 0.75, 1].map((t) =>
    readable(fromLch(lerp(pale, strong, t), lerp(faint, rich, t), lerp(hue, last, t)), ground, 3.3),
  );
  // Coral turned the other way is red: there a neighbour is on the side of the browns.
  const [near, grow] = themed ? [THEMED_TURN, THEMED_TURN / 2] : [40, -35];
  return { base, near: turned(near), grow: turned(grow), heat };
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
  const made = derived(own.toLowerCase(), theme);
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
