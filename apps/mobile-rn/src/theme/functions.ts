// What the app does and how a take stands, in colour (docs/mobile-rn.md §5): the ten themes'
// function colours, the same ones the desktop's tokens.css holds (functions.test.ts compares them).
// Each theme has its own; they say what something is, so the wallpaper's accent does not change them.
import type { ThemeId } from "@voltip/shared";

export const FUNCTION_HUES = [
  "talk",
  "translate",
  "ask",
  "polish",
  "ok",
  "warn",
  "danger",
] as const;
export type FunctionHue = (typeof FUNCTION_HUES)[number];

export interface FunctionColour {
  /** The hue itself: rings, waves, the talk button. */
  mark: string;
  /** A soft block in it, and a glyph on that block or on the page (3:1). */
  soft: string;
  icon: string;
}

export type FunctionColours = Readonly<Record<FunctionHue, FunctionColour>>;

export const FUNCTION_COLOURS: Readonly<Record<ThemeId, FunctionColours>> = {
  glass: {
    talk: { mark: "#2583ff", soft: "#dfecfe", icon: "#2583ff" },
    translate: { mark: "#8758f5", soft: "#ece7fd", icon: "#8758f5" },
    ask: { mark: "#0dab92", soft: "#ddf5ef", icon: "#049680" },
    polish: { mark: "#6366f1", soft: "#e7e9fc", icon: "#6366f1" },
    ok: { mark: "#22c55e", soft: "#dff5e9", icon: "#026b2e" },
    warn: { mark: "#f59e0b", soft: "#faf0de", icon: "#835100" },
    danger: { mark: "#e5484d", soft: "#f8e5e7", icon: "#e5484d" },
  },
  glass_dark: {
    talk: { mark: "#5d9ffe", soft: "#283959", icon: "#5d9ffe" },
    translate: { mark: "#a68efd", soft: "#373659", icon: "#a68efd" },
    ask: { mark: "#21b399", soft: "#1c3d45", icon: "#21b399" },
    polish: { mark: "#8b96fe", soft: "#313859", icon: "#8b96fe" },
    ok: { mark: "#22c55e", soft: "#1c4139", icon: "#22c55e" },
    warn: { mark: "#f59e0b", soft: "#473929", icon: "#f59e0b" },
    danger: { mark: "#fd7372", soft: "#48313d", icon: "#fd7372" },
  },
  dawn: {
    talk: { mark: "#e8653a", soft: "#ffeae2", icon: "#db592e" },
    translate: { mark: "#c14cae", soft: "#fce9f7", icon: "#c14cae" },
    ask: { mark: "#6876e0", soft: "#eaeefe", icon: "#6876e0" },
    polish: { mark: "#8f55d0", soft: "#f2ebfe", icon: "#8f55d0" },
    ok: { mark: "#22c55e", soft: "#e1f5e7", icon: "#067232" },
    warn: { mark: "#f59e0b", soft: "#fdf0dc", icon: "#8b5802" },
    danger: { mark: "#e5484d", soft: "#fbe5e4", icon: "#e5484d" },
  },
  dusk: {
    talk: { mark: "#ff9a7e", soft: "#5e3b38", icon: "#ff9a7e" },
    translate: { mark: "#d98fe6", soft: "#4f3862", icon: "#d98fe6" },
    ask: { mark: "#9aa8fb", soft: "#384065", icon: "#9aa8fb" },
    polish: { mark: "#b995ed", soft: "#493853", icon: "#b995ed" },
    ok: { mark: "#22c55e", soft: "#25403b", icon: "#22c55e" },
    warn: { mark: "#f59e0b", soft: "#4f382a", icon: "#f59e0b" },
    danger: { mark: "#fa7090", soft: "#562940", icon: "#fa7090" },
  },
  mint: {
    talk: { mark: "#0a8fb8", soft: "#daf2f9", icon: "#0a8fb8" },
    translate: { mark: "#8069e4", soft: "#edecfe", icon: "#8069e4" },
    ask: { mark: "#4b9840", soft: "#e4f6df", icon: "#47943c" },
    polish: { mark: "#6366f1", soft: "#e7e9fb", icon: "#6366f1" },
    ok: { mark: "#22c55e", soft: "#dff6e8", icon: "#007431" },
    warn: { mark: "#f59e0b", soft: "#faf1de", icon: "#8c5904" },
    danger: { mark: "#e5484d", soft: "#f8e5e6", icon: "#e5484d" },
  },
  deepsea: {
    talk: { mark: "#3fc6de", soft: "#1d4752", icon: "#3fc6de" },
    translate: { mark: "#a79fff", soft: "#363f5c", icon: "#a79fff" },
    ask: { mark: "#7bd68a", soft: "#27483b", icon: "#7bd68a" },
    polish: { mark: "#84a8fd", soft: "#303e56", icon: "#84a8fd" },
    ok: { mark: "#22c55e", soft: "#184536", icon: "#22c55e" },
    warn: { mark: "#f59e0b", soft: "#433d25", icon: "#f59e0b" },
    danger: { mark: "#fd8985", soft: "#44393e", icon: "#fd8985" },
  },
  light: {
    talk: { mark: "#2583ff", soft: "#e3efff", icon: "#2583ff" },
    translate: { mark: "#8758f5", soft: "#efe9fe", icon: "#8758f5" },
    ask: { mark: "#0dab92", soft: "#e0f4f1", icon: "#087a68" },
    polish: { mark: "#6366f1", soft: "#ebebfd", icon: "#6366f1" },
    ok: { mark: "#22c55e", soft: "#e2f7ea", icon: "#067c36" },
    warn: { mark: "#f59e0b", soft: "#fef2df", icon: "#945e05" },
    danger: { mark: "#e5484d", soft: "#fce7e8", icon: "#e5484d" },
  },
  dark: {
    talk: { mark: "#2583ff", soft: "#273a56", icon: "#5b9eff" },
    translate: { mark: "#9064fe", soft: "#3c3456", icon: "#ad98fd" },
    ask: { mark: "#0dab92", soft: "#224240", icon: "#2cb79d" },
    polish: { mark: "#6c70fc", soft: "#353656", icon: "#919cfe" },
    ok: { mark: "#22c55e", soft: "#264736", icon: "#22c55e" },
    warn: { mark: "#f59e0b", soft: "#504025", icon: "#f59e0b" },
    danger: { mark: "#e5484d", soft: "#4d2e33", icon: "#e5484d" },
  },
  warm: {
    talk: { mark: "#b85c38", soft: "#fce3d4", icon: "#b85c38" },
    translate: { mark: "#8e4882", soft: "#f9e0ea", icon: "#8e4882" },
    ask: { mark: "#668a3a", soft: "#e5f0d2", icon: "#668a3a" },
    polish: { mark: "#6e519d", soft: "#ece6f6", icon: "#6e519d" },
    ok: { mark: "#22c55e", soft: "#e2f5e2", icon: "#007431" },
    warn: { mark: "#f59e0b", soft: "#fef0d7", icon: "#8c5904" },
    danger: { mark: "#e5484d", soft: "#fce5e0", icon: "#e5484d" },
  },
  graphite: {
    talk: { mark: "#5aa8ff", soft: "#2c4465", icon: "#5aa8ff" },
    translate: { mark: "#a48dff", soft: "#433f6c", icon: "#a48dff" },
    ask: { mark: "#4cc0a6", soft: "#21464e", icon: "#4cc0a6" },
    polish: { mark: "#7278ff", soft: "#343a66", icon: "#8b96fe" },
    ok: { mark: "#22c55e", soft: "#244a46", icon: "#22c55e" },
    warn: { mark: "#f59e0b", soft: "#4e4235", icon: "#f59e0b" },
    danger: { mark: "#ec4f53", soft: "#4c3244", icon: "#ec4f53" },
  },
};

/** The talk button while it records, in each theme: the dark shade under the colour of talking, and
 *  how much of that colour lies on it (the desktop's `--fn-talk-deep` and `--mic-solid`). */
export const LIVE_TALK: Readonly<Record<ThemeId, { deep: string; share: number }>> = {
  glass: { deep: "#0a3fb0", share: 0.82 },
  glass_dark: { deep: "#0a3fb0", share: 0.58 },
  dawn: { deep: "#b83a06", share: 0.82 },
  dusk: { deep: "#8a2a10", share: 0.58 },
  mint: { deep: "#036989", share: 0.82 },
  deepsea: { deep: "#00505f", share: 0.5 },
  light: { deep: "#0a3fb0", share: 0.82 },
  dark: { deep: "#0a3fb0", share: 0.82 },
  warm: { deep: "#933607", share: 0.82 },
  graphite: { deep: "#0c4a94", share: 0.66 },
};
