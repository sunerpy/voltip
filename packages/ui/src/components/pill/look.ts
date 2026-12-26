import {
  type OverlaySize,
  type OverlayStyle,
  type TakeKind,
  type ThemeId,
  isDarkTheme,
  overlayStyleUses,
} from "@voltip/shared";
import type { CSSProperties } from "react";
import { hex, lab, readable } from "../../wave/colour";
import {
  WAVE_COLORS,
  WAVE_GROUND,
  type WaveColor,
  type WaveMode,
  doneMark,
  isOwnColor,
  waveAccent,
  waveTheme,
} from "../../wave/palette";
import type { FunctionKind } from "../FunctionIcon";

/** What the pill measures in each size, in px (docs/dictation.md §39.6). */
export interface PillMetrics {
  /** The capsule. */
  width: number;
  height: number;
  /** The waveform inside it. */
  wave: readonly [width: number, height: number];
  /** The room before the capsule's icon and after its last button. */
  start: number;
  end: number;
  icon: number;
  button: number;
  /** The text box: its widest, the text in it, and the small type around the text. */
  box: number;
  text: number;
  line: number;
  small: number;
  radius: number;
  /** What the shared controls' type and heights are multiplied by. */
  scale: number;
}

export const PILL_METRICS: Readonly<Record<OverlaySize, PillMetrics>> = {
  small: {
    width: 180,
    height: 38,
    wave: [84, 26],
    start: 13,
    end: 6,
    icon: 15,
    button: 26,
    box: 400,
    text: 13.5,
    line: 21,
    small: 11.5,
    radius: 18,
    scale: 0.92,
  },
  medium: {
    width: 208,
    height: 44,
    wave: [102, 30],
    start: 15,
    end: 7,
    icon: 17,
    button: 30,
    box: 440,
    text: 15,
    line: 24,
    small: 12,
    radius: 20,
    scale: 1,
  },
  large: {
    width: 232,
    height: 49,
    wave: [112, 34],
    start: 17,
    end: 8,
    icon: 19,
    button: 34,
    box: 460,
    text: 16.5,
    line: 27,
    small: 13,
    radius: 22,
    scale: 1.1,
  },
};

/** How many lines of live text the box shows before the oldest one goes. */
export const TEXT_LINES = 4;
/** Between the capsule and the box. */
export const PILL_GAP = 10;

/** What a take is for, or that a phone sends it: the capsule's icon and colour. */
export type PillKind = TakeKind | "phone";

export const PILL_ICON: Readonly<Record<PillKind, FunctionKind>> = {
  dictation: "talk",
  edit: "edit",
  home: "home",
  translate: "translate",
  ask: "ask",
  translate_selection: "translate",
  phone: "phone",
};

/** The waveform knows three colours: a translation, a question, and everything that is dictated. A
 *  voice edit is a part of asking; a translation of selected text is one. */
export function waveModeOf(kind: PillKind): WaveMode {
  if (kind === "edit") return "ask";
  if (kind === "translate_selection") return "translate";
  return kind === "translate" || kind === "ask" ? kind : "talk";
}

export type PillTone = WaveMode | "polish" | "ok" | "warn" | "danger";

/** The colours one surface of the pill is drawn in: `--pill-hue` for the edge and the light,
 *  `--pill-soft` behind a mark, `--pill-ink` for words and marks. */
type Hues = Record<"--pill-hue" | "--pill-soft" | "--pill-ink" | "--pill-icon", string>;

export function toneHues(tone: PillTone): Hues {
  return {
    "--pill-hue": `var(--fn-${tone})`,
    "--pill-soft": `var(--fn-${tone}-soft)`,
    "--pill-ink": `var(--fn-${tone}-text)`,
    "--pill-icon": `var(--fn-${tone}-icon)`,
  };
}

/** The colours of a text that went in: the edge, the lines and the check mark between them are of one
 *  green. */
export function doneHues(theme: ThemeId): Hues {
  return { ...toneHues("ok"), "--pill-hue": doneMark(theme, "ok") };
}

/** The colour the waveform is drawn in; one this build does not know is the kind's own. */
export function waveColorOf(color: OverlayStyle["color"]): WaveColor {
  return isOwnColor(color) || isNamed(color) ? color : "mode";
}

function isNamed(color: string): color is (typeof WAVE_COLORS)[number] {
  return (WAVE_COLORS as readonly string[]).includes(color);
}

/** The colours of a take of `kind`: its own, or the one chosen for every kind. A waveform in
 *  colours of its own leaves the rest of the pill in the kind's. */
export function takeHues(style: OverlayStyle, kind: PillKind, theme: ThemeId): Hues {
  const ground = waveTheme(theme);
  const chosen = overlayStyleUses(style, "color")
    ? waveAccent(waveColorOf(style.color), ground)
    : undefined;
  if (chosen === undefined) return toneHues(waveModeOf(kind));
  // Dark enough (or light enough) to read on its own soft tint too.
  const ink = hex(readable(lab(chosen), WAVE_GROUND[ground], 5.6));
  return {
    "--pill-hue": chosen,
    "--pill-soft": `color-mix(in srgb, ${chosen} ${isDarkTheme(theme) ? "22%" : "12%"}, var(--float))`,
    "--pill-ink": ink,
    "--pill-icon": ink,
  };
}

/** What a surface of the pill is drawn with: the theme's ground, or ink. `box` is the text box beside
 *  the capsule. */
export function surfaceClass(style: OverlayStyle, box = false): string {
  if (style.surface !== "ink") return "pill-glass";
  if (box) return "pill-ink-box";
  return style.wave === "prism" ? "pill-ink pill-ink-prism" : "pill-ink";
}

/** The shared controls inside the pill in one tone: `Button`'s soft look reads the accent. */
export function accentOf(
  tone: WaveMode,
): CSSProperties & Record<"--accent" | "--accent-soft" | "--accent-text", string> {
  return {
    "--accent": `var(--fn-${tone})`,
    "--accent-soft": `var(--fn-${tone}-soft)`,
    "--accent-text": `var(--fn-${tone}-text)`,
  };
}
