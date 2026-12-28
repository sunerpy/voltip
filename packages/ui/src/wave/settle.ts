import { clamp01, ease, lerp } from "./loudness";
import type { WaveTheme } from "./palette";
import type { ColourStop, WaveBar } from "./row";
import { WAVE_HEIGHT, WAVE_WIDTH } from "./styles";

/** How long each part takes, in ms, and what the line measures on a waveform 102 × 30 px. */
export const SETTLE = {
  /** All bars, until they are one line. */
  fall: 260,
  /** One bar of them: the ends fall first, the middle last. */
  drop: 140,
  /** The light, once to and fro. */
  sweep: 1500,
  /** The line, folding into a check mark. */
  check: 300,
  /** The picture, fading out after a cancelled take. */
  fade: 160,
  /** The line, going over into the colour of the clean-up. */
  tint: 220,
  length: 72,
  weight: 2,
} as const;

/** The check mark's three points around its middle, and how thick it is. */
const TICK = [-7.4, 0.4, -2.6, 5.2, 7.4, -5.2] as const;
const TICK_WEIGHT = 2.4;
/** How many steps the line's colours are drawn in. */
const STEPS = 48;
/** Half its length and how much thicker it is than the line, for each layer of the light. */
const GLINT: Readonly<Record<WaveTheme, readonly (readonly [number, number])[]>> = {
  light: [
    [9, 0.7],
    [6.5, 1.3],
    [3.8, 1.9],
  ],
  dark: [
    [9, 0.5],
    [6, 0.9],
    [3.5, 1.2],
  ],
};

export interface SettleInput {
  /** When the text was there, in ms after the recording ended; not yet when absent. Before the bars
   *  are down they finish falling first. */
  done?: number;
  /** When the take was given up: the picture of that moment fades out. */
  cancel?: number;
  theme?: WaveTheme;
  /** Less motion: the line, the check mark and the empty place replace each other at once. */
  still?: boolean;
  /** The waveform's box in px. */
  width?: number;
  height?: number;
  /** The middle of the line, in px from the waveform's left edge; its own middle when absent. */
  centre?: number;
  /** The middle of the check mark, when it is elsewhere. */
  tick?: number;
  /** The line takes this colour from `at` ms on, until it folds into the check mark. */
  tint?: { color: string; at: number };
  /** The check mark's colour, which the line takes on as it folds; its own when absent. */
  check?: string;
}

const channels = (colour: string): number[] =>
  [1, 3, 5].map((i) => Number.parseInt(colour.slice(i, i + 2), 16));
/** Between two colours near each other: straight in sRGB, which is fast and looks the same there. */
function blend(from: string, to: string, t: number): string {
  if (t <= 0 || from === to) return from;
  if (t >= 1) return to;
  const other = channels(to);
  return `#${channels(from)
    .map((c, i) =>
      Math.round(lerp(c, other[i] ?? c, t))
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

const bell = (d: number, w: number): number => Math.exp(-(d * d) / (w * w));
const middleOf = (bar: WaveBar): number => bar.x + bar.w / 2;
const faded = (bars: readonly WaveBar[], k: number): WaveBar[] =>
  bars.map((bar) => ({
    ...bar,
    alpha: bar.alpha * k,
    ...(bar.glow && { glow: { ...bar.glow, alpha: bar.glow.alpha * k } }),
  }));

/** The line's colour at `p` (0–1): every bar has as much of it as the others, and each stretch goes
 *  over into the next. */
function strandAt(colours: readonly string[], p: number): string {
  const last = colours.length - 1;
  const k = Math.min(last, Math.max(0, p * colours.length - 0.5));
  const i = Math.min(last - 1, Math.floor(k));
  const from = colours[i] ?? "";
  return blend(from, colours[i + 1] ?? from, k - i);
}

function stroke(
  path: readonly number[],
  weight: number,
  color: string,
  across: readonly ColourStop[],
): WaveBar {
  const xs = path.filter((_, i) => i % 2 === 0);
  const ys = path.filter((_, i) => i % 2 === 1);
  const x = Math.min(...xs);
  return {
    x,
    y: Math.min(...ys) - weight / 2,
    w: Math.max(...xs) - x,
    h: weight,
    r: weight / 2,
    color,
    alpha: 1,
    layer: "front",
    across,
    path,
  };
}

/** What the waveform turns into once the recording is over, `t` ms after it: the bars fall into one
 *  thin line, from the ends to the middle; a light runs to and fro along it while the speech is
 *  recognised; and the line folds into a check mark when the text is there. It works for every style,
 *  in the colours of its bars, but for the time the text is polished (`tint`) and for the check mark
 *  (`check`). `bars` is what was drawn as the recording ended, and stays the same.
 *  The same input always gives the same picture. */
export function settleWave(
  bars: readonly WaveBar[],
  t: number,
  input: SettleInput = {},
): WaveBar[] {
  const {
    done,
    cancel,
    theme = "light",
    still = false,
    width = WAVE_WIDTH,
    height = WAVE_HEIGHT,
    centre = width / 2,
    tick = centre,
    tint,
    check,
  } = input;
  if (cancel !== undefined && t >= cancel) {
    const k = still ? 0 : 1 - ease(clamp01((t - cancel) / SETTLE.fade));
    return k <= 0 ? [] : faded(settleWave(bars, cancel, { ...input, cancel: undefined }), k);
  }
  const front = bars.filter((bar) => bar.layer !== "back" && bar.alpha > 0.05);
  front.sort((a, b) => middleOf(a) - middleOf(b));
  const [first] = front;
  const last = front.at(-1);
  if (t < 0 || first === undefined || last === undefined || first === last) return [...bars];
  const length = (SETTLE.length * width) / WAVE_WIDTH;
  const own = front.map((bar) => bar.line ?? bar.color);
  if (t < SETTLE.fall && !still) {
    return falling({ bars, front, colours: own, t, left: centre - length / 2, length, height });
  }

  const middle = height / 2;
  const landed = still ? 0 : SETTLE.fall;
  const end = done === undefined ? Number.POSITIVE_INFINITY : Math.max(done, landed);
  // The middle fell last, so the light starts from there.
  const since = Math.min(t, end) - landed;
  const folded = t < end ? 0 : still ? 1 : clamp01((t - end) / SETTLE.check);
  const tinted =
    tint === undefined || t < tint.at
      ? 0
      : (still ? 1 : ease(clamp01((t - tint.at) / SETTLE.tint))) *
        (check === undefined ? 1 - ease(folded) : 1);
  const marked = check === undefined ? 0 : ease(clamp01(folded / 0.7));
  const colours = own.map((colour) =>
    blend(blend(colour, tint?.color ?? colour, tinted), check ?? colour, marked),
  );
  const main = strandAt(colours, 0.5);
  const shine = still ? 0 : ease(clamp01(since / 200)) * (1 - ease(clamp01(folded / 0.4)));
  const inset = SETTLE.weight / 2;
  const spot = (length / 2 - 9) * Math.sin((2 * Math.PI * since) / SETTLE.sweep);
  const dark = theme === "dark";
  // The line keeps its own colours, and the light only stands out from it: whiter on a dark ground,
  // where the rest is a little fainter; deeper on a light one, where the rest stays as it is.
  const [most, dim] = dark ? [0.55, 0.15] : [0.2, 0];
  const lift = (colour: string, k: number): string =>
    blend(colour, dark ? "#ffffff" : "#000000", k);
  const across = Array.from({ length: STEPS + 1 }, (_, i): ColourStop => {
    const p = i / STEPS;
    const g = bell((p - 0.5) * length - spot, 11);
    return [p, lift(strandAt(colours, p), most * shine * g * g), 1 - shine * (1 - g) * dim];
  });
  // The light is a little thicker than the line and pointed at both ends. It is gone before the
  // line folds.
  const glint = shine * (1 - clamp01(folded / 0.2));
  const light: WaveBar[] = [];
  if (glint > 0) {
    const tip = lift(strandAt(colours, spot / length + 0.5), dark ? 0.7 : most);
    for (const [half, more] of GLINT[theme]) {
      light.push(
        stroke(
          [centre + spot - half, middle, centre + spot + half, middle],
          SETTLE.weight + more,
          tip,
          [
            [0, tip, 0],
            [0.5, tip, glint],
            [1, tip, 0],
          ],
        ),
      );
    }
  }
  if (folded <= 0) {
    const [from, to] = [centre - length / 2 + inset, centre + length / 2 - inset];
    return [stroke([from, middle, to, middle], SETTLE.weight, main, across), ...light];
  }
  // First shorter, then at once bent: the fold goes a little past the mark and back.
  const drawn = ease(clamp01(folded / 0.75));
  const back = clamp01((folded - 0.22) / 0.78) - 1;
  const fold = 1 + 2.2 * back * back * back + 1.2 * back * back;
  const half = length / 2 - inset;
  const flat = [-half, 0, -half / 3, 0, half, 0];
  const size = height / WAVE_HEIGHT;
  const at = lerp(centre, tick, drawn);
  const path = TICK.map((v, i) =>
    i % 2 === 1 ? middle + v * size * fold : at + lerp(flat[i] ?? 0, v * size, drawn),
  );
  return [stroke(path, lerp(SETTLE.weight, TICK_WEIGHT * size, drawn), main, across), ...light];
}

/** The bars on their way down: each to its place on the line, which spreads from under them. */
function falling({
  bars,
  front,
  colours,
  t,
  left,
  length,
  height,
}: {
  bars: readonly WaveBar[];
  front: readonly WaveBar[];
  colours: readonly string[];
  t: number;
  left: number;
  length: number;
  height: number;
}): WaveBar[] {
  const { fall, drop, weight } = SETTLE;
  const line = height / 2;
  const from = front[0]?.x ?? 0;
  const end = front.at(-1);
  const span = end === undefined ? 1 : end.x + end.w - from;
  const middle = from + span / 2;
  const gather = ease(t / fall);
  // They all draw together towards the middle, and keep their order.
  const place = (x: number): number => lerp(x, left + ((x - from) / span) * length, gather);
  const mids = front.map(middleOf);
  const count = front.length;
  const behind = faded(
    bars.filter((bar) => bar.layer === "back"),
    1 - ease(clamp01(t / (fall * 0.4))),
  ).map((bar) => ({ ...bar, x: place(middleOf(bar)) - bar.w / 2 }));
  const threads: WaveBar[] = [];
  const down = front.map((bar, i): WaveBar => {
    const mid = mids[i] ?? 0;
    const own = colours[i] ?? bar.color;
    const u = Math.min(1, Math.abs(mid - middle) / (span / 2));
    const k = ease(clamp01((t - (1 - u) * (fall - drop)) / drop));
    const x = place(mid);
    const h = lerp(bar.h, weight, k);
    // Nearly down, the line spreads from the bar's foot to its neighbours', and the bar goes into it.
    const spun = ease(clamp01((k - 0.45) / 0.55));
    if (spun > 0) {
      const a = i === 0 ? place(from) : place(((mids[i - 1] ?? mid) + mid) / 2);
      const z =
        i === count - 1 ? place(from + span) : place((mid + (mids[i + 1] ?? mid)) / 2) + 0.4;
      threads.push({
        x: lerp(x, a, spun),
        y: line - weight / 2,
        w: (z - a) * spun,
        h: weight,
        r: i === 0 || i === count - 1 ? weight / 2 : 0,
        color: own,
        alpha: 1,
        layer: "front",
        across: [
          [0, blend(colours[Math.max(0, i - 1)] ?? own, own, 0.5)],
          [0.5, own],
          [1, blend(own, colours[Math.min(count - 1, i + 1)] ?? own, 0.5)],
        ],
      });
    }
    return {
      ...bar,
      x: x - bar.w / 2,
      y: lerp(bar.y + bar.h / 2, line, k) - h / 2,
      h,
      color: blend(bar.color, own, k),
      alpha: lerp(bar.alpha, 1, k) * (1 - clamp01((spun - 0.5) / 0.5)),
      ...(bar.fill && {
        fill: bar.fill.map(([p, colour, alpha]): ColourStop => [p, blend(colour, own, k), alpha]),
      }),
      ...(bar.across && {
        across: bar.across.map(([p, colour, alpha = 1]): ColourStop => [
          p,
          colour,
          alpha * (1 - k),
        ]),
      }),
      ...(bar.glow && { glow: { ...bar.glow, alpha: bar.glow.alpha * (1 - k) } }),
    };
  });
  return [...behind, ...threads, ...down];
}
