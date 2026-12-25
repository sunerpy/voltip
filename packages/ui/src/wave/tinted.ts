import { type Lab, hex, lab, ramp } from "./colour";
import { type LevelPoint, clamp01, ease, follower, lerp } from "./loudness";
import type { WaveTheme } from "./palette";
import {
  type ColourStop,
  type WaveBar,
  type WaveFrame,
  centred,
  dome,
  grain,
  half,
  row,
  tall,
} from "./row";

// The styles whose bars are shaded inside: glass with gold ends, violet with a vein of gold, and the
// colours of a prism. Their light moves on its own, and only as bright as the voice of the last
// second: it fades once the voice stops, and nothing moves while it is quiet.

// ---- light ---------------------------------------------------------------------------------------

const bell = (d: number, w: number): number => Math.exp(-(d * d) / (w * w));
/** A swing from −1 to 1 with a period in ms, `k` radians on. */
const wave = (now: number, period: number, k: number): number =>
  Math.sin((2 * Math.PI * (((now % period) + period) % period)) / period + k);

/** How bright the light is: bright at ordinary speech already, gone about a second after it. It
 *  follows the voice more slowly than the bars do, so it does not flicker with the words; what is
 *  left at the end is cut to nothing, so that the picture comes to rest. */
function glowOf(history: readonly LevelPoint[], now: number): number {
  const v = clamp01((follower(history, 200, 620)(now) - 0.015) / 0.985);
  return ease(clamp01(v / 0.6)) * (0.5 + 0.5 * v);
}

// ---- materials -----------------------------------------------------------------------------------

/** A material from its deepest shadow (0) over its main colour (about a half) to its highlight (1),
 *  in steps small enough that drawing only looks one up. */
type Tones = readonly string[];
type Stops = readonly (readonly [number, string])[];

const STEPS = 96;
const tint = (tones: Tones, t: number): string => tones[Math.round(clamp01(t) * STEPS)] ?? "";

function along(stops: readonly (readonly [number, Lab])[], t: number): Lab {
  let i = 0;
  while (i < stops.length - 2 && t > (stops[i + 1]?.[0] ?? 1)) i++;
  const [from, a] = stops[i] ?? [0, WHITE];
  const [to, b] = stops[i + 1] ?? [1, a];
  return ramp([a, b], (t - from) / (to - from));
}
const parsed = (stops: Stops): [number, Lab][] => stops.map(([at, colour]) => [at, lab(colour)]);
const tonesOf = (stops: Stops): Tones => {
  const labs = parsed(stops);
  return Array.from({ length: STEPS + 1 }, (_, i) => hex(along(labs, i / STEPS)));
};
/** Made when it is first drawn, for a light and a dark ground. */
function lazily<T>(make: (theme: WaveTheme) => T): (theme: WaveTheme) => T {
  const made = new Map<WaveTheme, T>();
  return (theme) => {
    const known = made.get(theme);
    if (known !== undefined) return known;
    const value = make(theme);
    made.set(theme, value);
    return value;
  };
}
const material = (stops: Readonly<Record<WaveTheme, Stops>>): ((theme: WaveTheme) => Tones) =>
  lazily((theme) => tonesOf(stops[theme]));

/** Brown-red shadows and warm white highlights: on a light ground old gold, bright only where it
 *  shines. */
const AURUM: Readonly<Record<WaveTheme, Stops>> = {
  light: [
    [0, "#4a1f0c"],
    [0.16, "#75390b"],
    [0.33, "#9a5d07"],
    [0.5, "#b67f10"],
    [0.66, "#daa72c"],
    [0.82, "#f6d36e"],
    [0.92, "#fce9ba"],
    [1, "#fffbf0"],
  ],
  dark: [
    [0, "#5c3315"],
    [0.16, "#875118"],
    [0.33, "#b47c25"],
    [0.5, "#daa83f"],
    [0.66, "#efc96c"],
    [0.82, "#fbe3a6"],
    [0.92, "#fff3d4"],
    [1, "#fffdf7"],
  ],
};
const GOLD = material(AURUM);
const LAPIS = material({
  light: [
    [0, "#0b1f4e"],
    [0.3, "#17408c"],
    [0.55, "#2a62c4"],
    [0.8, "#6fa4ec"],
    [1, "#e4f0ff"],
  ],
  dark: [
    [0, "#1e3f9c"],
    [0.3, "#2f62d2"],
    [0.55, "#4f8af4"],
    [0.8, "#9cc4ff"],
    [1, "#f0f7ff"],
  ],
});
const JADE = material({
  light: [
    [0, "#053329"],
    [0.3, "#0a5a47"],
    [0.55, "#118068"],
    [0.8, "#58bfa0"],
    [1, "#ddf8ec"],
  ],
  dark: [
    [0, "#0b5c48"],
    [0.3, "#148a6b"],
    [0.55, "#27b78e"],
    [0.8, "#86e3c0"],
    [1, "#edfff7"],
  ],
});
/** Its own violet, redder than a translation's. */
const VIOLET: Readonly<Record<WaveTheme, Stops>> = {
  light: [
    [0, "#2c0b2e"],
    [0.2, "#4f1a50"],
    [0.5, "#86367c"],
    [0.75, "#c67bb4"],
    [1, "#ffeaf8"],
  ],
  dark: [
    [0, "#5a2563"],
    [0.2, "#84408c"],
    [0.5, "#b86abc"],
    [0.75, "#e3a6de"],
    [1, "#fff2fd"],
  ],
};
/** From the violet to gold: a bar turns to gold step by step as the light passes. */
const VEIN_STEPS = 12;
const PLUM = lazily((theme): readonly Tones[] => {
  const [body, vein] = [parsed(VIOLET[theme]), parsed(AURUM[theme])];
  return Array.from({ length: VEIN_STEPS + 1 }, (_, n) =>
    Array.from({ length: STEPS + 1 }, (__, i) =>
      hex(ramp([along(body, i / STEPS), along(vein, i / STEPS)], n / VEIN_STEPS)),
    ),
  );
});

// ---- shading -------------------------------------------------------------------------------------

/** How light a round bar is from its top to its bottom, against its main tone: a bright edge, the
 *  tone itself, a dark edge, and a little light from below. */
const FORM: readonly (readonly [number, number])[] = [
  [0, 0.14],
  [0.08, 0.3],
  [0.2, 0.12],
  [0.34, 0.02],
  [0.54, -0.02],
  [0.74, -0.16],
  [0.9, -0.24],
  [1, -0.08],
];
function form(p: number): number {
  let i = 0;
  while (i < FORM.length - 2 && p > (FORM[i + 1]?.[0] ?? 1)) i++;
  const [from, a] = FORM[i] ?? [0, 0];
  const [to, b] = FORM[i + 1] ?? [1, a];
  return lerp(a, b, clamp01((p - from) / (to - from)));
}

/** Where a beam needs a colour stop, in its half heights. */
const BEAM = [-1.6, -0.8, 0, 0.8, 1.6] as const;

/** A bar's gradient from top to bottom: its form, and a beam of light over it. `colour` gives the
 *  colour of a tone, a place and the light there; the beam's middle is `lightY` px from the bar's
 *  top, half of it `reach` px high, and it lightens by `raise` at full `power`. */
function shade(
  h: number,
  colour: (tone: number, at: number, light: number) => string,
  tone: number,
  beam: { lightY: number; reach: number; power: number; raise: number },
  amount: number,
): ColourStop[] {
  const { lightY, reach, power, raise } = beam;
  // Two stops less than 0.7 px apart look like one. The beam's stays, so the light does not jump.
  const near = 0.7 / h;
  const lights =
    power > 0.004
      ? BEAM.map((k) => (lightY + k * reach) / h).filter((p) => p > near && p < 1 - near)
      : [];
  const free = (p: number): boolean =>
    p <= 0 ||
    p >= 1 ||
    (p > near && p < 1 - near && lights.every((light) => Math.abs(p - light) >= near));
  const places = [...lights, ...FORM.map(([p]) => p).filter(free)];
  places.sort((a, b) => a - b);
  return places.map((p) => {
    const light = power * bell(p * h - lightY, reach);
    return [p, colour(tone + form(p) * amount + raise * light, p, light)];
  });
}

/** A cylinder from left to right: lit at a third, dark on the far side. */
const round = (tones: Tones, shine: number, dim: number): ColourStop[] => [
  [0, tint(tones, 0.5), dim * 0.4],
  [0.3, tint(tones, 0.98), shine],
  [0.52, tint(tones, 0.9), 0],
  [0.68, tint(tones, 0.06), 0],
  [1, tint(tones, 0.04), dim],
];

// ---- styles --------------------------------------------------------------------------------------

/** Blue and green glass by turns, its ends in gold, and one ray of light that wanders through. */
export function liuli(f: WaveFrame): WaveBar[] {
  const gold = GOLD(f.theme);
  const glow = glowOf(f.history, f.now);
  const dark = f.theme === "dark";
  const base = dark ? lerp(0.53, 0.56, glow) : lerp(0.47, 0.5, glow);
  const [reach, raise] = dark ? [f.px(3.6), 0.32] : [f.px(3), 0.18];
  return row(f, ({ i, d, u, x }) => {
    const glass = (i % 2 === 0 ? LAPIS : JADE)(f.theme);
    const v = f.env(f.heard(d, 20, half(f)));
    const h = tall(f, v * dome(u, 0.4, 0.7) * grain(d, 0.7) * f.sway(d));
    // The gold comes with the length: in the quiet it is a bead of plain glass.
    const cap = (Math.min(f.px(2.4), 0.2 * h) * ease(clamp01((h - f.bar - 0.4) / 4))) / h;
    const lightY = h / 2 + f.px(7) * wave(f.flow, 5000, -x / 14);
    const inside = shade(
      h,
      (t) => tint(glass, t),
      base,
      { lightY, reach, power: glow, raise },
      0.8,
    );
    // Where the glass meets the gold there is always a stop, so that the edge does not flicker as
    // the light passes.
    const seam = (p: number): ColourStop => [
      p,
      tint(glass, base + form(p) * 0.8 + raise * glow * bell(p * h - lightY, reach)),
    ];
    const fill: ColourStop[] =
      cap < 0.01
        ? inside
        : [
            [0, tint(gold, 0.7)],
            [cap * 0.4, tint(gold, 0.86)],
            [cap * 0.8, tint(gold, 0.46)],
            [cap, tint(gold, 0.2)],
            seam(cap + 0.005),
            ...inside.filter(([p]) => p > cap + 0.02 && p < 1 - cap - 0.02),
            seam(1 - cap - 0.005),
            [1 - cap, tint(gold, 0.66)],
            [1 - cap * 0.55, tint(gold, 0.5)],
            [1, tint(gold, 0.24)],
          ];
    return centred(f, x, f.bar, h, tint(glass, base), {
      fill,
      across: round(glass, dark ? 0.32 : 0.2, 0.44),
    });
  });
}

/** Violet bars close together, and a band of gold that winds through them, wider the louder it is. */
export function plumgold(f: WaveFrame): WaveBar[] {
  const plum = PLUM(f.theme);
  const body = plum[0] ?? [];
  const glow = glowOf(f.history, f.now);
  const dark = f.theme === "dark";
  const tone = dark ? lerp(0.52, 0.55, glow) : lerp(0.44, 0.45, glow);
  // Thin bars need three stops to look round.
  const across: ColourStop[] = [
    [0.24, tint(body, 0.96), dark ? 0.26 : 0.2],
    [0.58, tint(body, 0.4), 0],
    [1, tint(body, 0.04), 0.34],
  ];
  return row(f, ({ d, u, x }) => {
    const v = f.env(f.heard(d, 13, half(f)));
    const h = tall(f, v * dome(u, 0.36, 0.75) * grain(d, 0.5) * f.sway(d * 0.6));
    const fill = shade(
      h,
      (t, _, light) => tint(plum[Math.round(clamp01(light * 1.15) * VEIN_STEPS)] ?? body, t),
      tone,
      {
        // The band's place is the row's, and the bars are like windows on it: it reads as one line.
        lightY: h / 2 + f.px(2.5 + 5 * glow) * wave(f.flow, 5200, -x / 13),
        reach: f.px(4.2),
        power: glow,
        raise: dark ? 0.24 : 0.1,
      },
      0.9,
    );
    return centred(f, x, f.bar, h, tint(body, tone), { fill, across });
  });
}

/** From leaf green over cyan, blue and violet to rose, equally light and in even steps of hue, past
 *  yellow and orange. `rest` is a dot that is not lit, `lit` the brightest bar. */
const SPECTRUM: Readonly<Record<WaveTheme, Record<"rest" | "lit", readonly Lab[]>>> = {
  light: {
    rest: [
      "#37993c",
      "#379579",
      "#379293",
      "#368ea9",
      "#3487ce",
      "#6676e0",
      "#9267d2",
      "#b15bb4",
      "#c6528c",
      "#d0515d",
    ].map(lab),
    lit: [
      "#099821",
      "#0a9373",
      "#098f90",
      "#098bab",
      "#0881d4",
      "#5b67fd",
      "#9450e9",
      "#bb3cc1",
      "#d5298b",
      "#e22248",
    ].map(lab),
  },
  dark: {
    rest: [
      "#42a345",
      "#23a180",
      "#239d9f",
      "#2299ba",
      "#208fe5",
      "#6e7fea",
      "#9b70dc",
      "#bb64be",
      "#d05b95",
      "#da5b65",
    ].map(lab),
    lit: [
      "#5cd060",
      "#13d0a4",
      "#12cbcd",
      "#12c5f2",
      "#6eb9fe",
      "#9badfe",
      "#c19dfe",
      "#ed84f1",
      "#fe84bd",
      "#fe8c91",
    ].map(lab),
  },
};
const WHITE: Lab = [1, 0, 0];
type Part = "cap" | "body" | "foot";
/** How much white the upper edge takes. */
const CAP_WHITE: Readonly<Record<WaveTheme, number>> = { light: 0.3, dark: 0.46 };
const PLACES = 117;
const DEGREES = 16;

/** A colour of the spectrum: `p` along it, lit by `k`, at a bar's upper edge, in it or at its lower
 *  edge. There are only so many, and each is computed once. */
const spectrum = lazily((theme) => {
  const known = new Map<string, string>();
  const { rest, lit } = SPECTRUM[theme];
  return (p: number, k: number, part: Part): string => {
    const at = Math.round(clamp01(p) * PLACES);
    const degree = Math.round(clamp01(k) * DEGREES);
    const key = `${part}${at}/${degree}`;
    const kept = known.get(key);
    if (kept !== undefined) return kept;
    const own = ramp([ramp(rest, at / PLACES), ramp(lit, at / PLACES)], degree / DEGREES);
    const white = part === "cap" ? CAP_WHITE[theme] * (degree / DEGREES) : 0;
    const [L, a, b] = ramp([own, WHITE], white);
    const made = hex([part === "foot" ? L - 0.035 : L, a, b]);
    known.set(key, made);
    return made;
  };
});

/** Thin bars in the colours of a prism. The louder it is, the higher and the more vivid they are,
 *  and the more of them light up, from the middle to the ends. */
export function prism(f: WaveFrame): WaveBar[] {
  const colour = spectrum(f.theme);
  const glow = glowOf(f.history, f.now);
  // What is lit moves more slowly than the heights: these follow each word, the light the last few.
  const slow = follower(f.history, 80, 360);
  return row(f, ({ i, d, u, p, x }) => {
    const heard = f.heard(d, 15, half(f));
    const near = slow(heard);
    // A low voice lights half the row, ordinary speech nearly all of it. An unlit bar hardly grows.
    const on = ease(clamp01((1.62 * clamp01(near * 1.05) ** 0.72 - u) / 0.5));
    const grown = clamp01(f.env(heard) * dome(u, 0.34, 0.75) * grain(d, 0.8) * f.sway(d));
    const h = tall(f, grown * lerp(0.4, 1, on));
    const k = on * lerp(0.7, 1, near);
    // The spectrum crosses the row at a slant: the longer a bar, the further apart the colours of
    // its ends. While there is a voice the whole of it swings slowly to and fro.
    const own = 0.075 + 0.82 * p;
    const at = own + 0.034 * glow * wave(f.flow, 5200, -i / 9);
    const tone = (y: number, part: Part): string =>
      colour(at + ((y - h / 2) / f.px(1)) * 0.0098, k, part);
    const top = f.px(2.2);
    const fill: ColourStop[] = [
      [0, tone(0, "cap")],
      [Math.min(0.42, top / h), tone(top, "body")],
      [0.5, tone(h / 2, "body")],
      [1, tone(h, "foot")],
    ];
    return centred(f, x, f.bar, h, colour(at, k, "body"), {
      ...(h - f.bar > 0.3 ? { fill } : {}),
      line: colour(own, 1, "body"),
    });
  });
}
