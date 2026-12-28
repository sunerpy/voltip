import { clamp01, lerp } from "./loudness";

/** A colour in OKLab: mixing there keeps the colours in between vivid. */
export type Lab = readonly [number, number, number];

const toLinear = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toGamma = (c: number): number =>
  c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055;

function channels(colour: string): [number, number, number] {
  const at = (i: number): number => toLinear(Number.parseInt(colour.slice(i, i + 2), 16) / 255);
  return [at(1), at(3), at(5)];
}

/** `#rrggbb` → OKLab. */
export function lab(colour: string): Lab {
  const [r, g, b] = channels(colour);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/** OKLab → linear red, green and blue; what a screen can show is within 0–1. */
function linear([L, a, b]: Lab): [number, number, number] {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

/** OKLab → `#rrggbb`, cut to what a screen can show. */
export function hex(colour: Lab): `#${string}` {
  return `#${linear(colour)
    .map((c) =>
      Math.round(clamp01(toGamma(clamp01(c))) * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

/** The colour at `t` (0–1) along `stops`. */
export function ramp(stops: readonly Lab[], t: number): Lab {
  const k = clamp01(t) * (stops.length - 1);
  const i = Math.max(0, Math.min(stops.length - 2, Math.floor(k)));
  const from = stops[i] ?? [0, 0, 0];
  const to = stops[i + 1] ?? from;
  const at = k - i;
  return [lerp(from[0], to[0], at), lerp(from[1], to[1], at), lerp(from[2], to[2], at)];
}

/** Lightness, chroma and hue in degrees. */
export function lch([L, a, b]: Lab): [number, number, number] {
  return [L, Math.hypot(a, b), ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360];
}

export function fromLch(L: number, chroma: number, hue: number): Lab {
  const rad = (hue * Math.PI) / 180;
  return [L, chroma * Math.cos(rad), chroma * Math.sin(rad)];
}

/** The same, less vivid where a screen cannot show it: cut to what it can, a deep coral turns red. */
export function shownLch(L: number, chroma: number, hue: number): Lab {
  let vivid = chroma;
  let colour = fromLch(L, vivid, hue);
  while (vivid > 0 && linear(colour).some((c) => c < 0 || c > 1)) {
    vivid -= 0.004;
    colour = fromLch(L, Math.max(0, vivid), hue);
  }
  return colour;
}

/** WCAG relative luminance of `#rrggbb`. */
function luminance(colour: string): number {
  const [r, g, b] = channels(colour);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** The WCAG contrast of two colours, 1 to 21. */
export function contrast(one: string, other: string): number {
  const a = luminance(one);
  const b = luminance(other);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** `colour` made darker, or lighter on a dark ground, until it stands out from `ground` by
 *  `ratio`; unchanged when it already does. */
export function readable(colour: Lab, ground: string, ratio: number): Lab {
  const step = luminance(ground) > 0.4 ? -0.01 : 0.01;
  let [L] = colour;
  const [, a, b] = colour;
  while (contrast(hex([L, a, b]), ground) < ratio && (step < 0 ? L > 0 : L < 1)) L += step;
  return [L, a, b];
}
