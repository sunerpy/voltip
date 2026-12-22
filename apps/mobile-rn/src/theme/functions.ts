// What the app does and how a take stands, in colour (docs/mobile-rn.md §5): the ten themes'
// function colours, the same ones the desktop's tokens.css holds (functions.test.ts compares them).
// They say what something is, so the wallpaper's accent does not change them.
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
    ask: { mark: "#0dab92", soft: "#dcf1f0", icon: "#056959" },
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
    talk: { mark: "#2583ff", soft: "#e2ecfc", icon: "#2583ff" },
    translate: { mark: "#8758f5", soft: "#efe7fa", icon: "#8758f5" },
    ask: { mark: "#0dab92", soft: "#dff1ed", icon: "#05705f" },
    polish: { mark: "#6366f1", soft: "#eae9fa", icon: "#6366f1" },
    ok: { mark: "#22c55e", soft: "#e1f5e7", icon: "#067232" },
    warn: { mark: "#f59e0b", soft: "#fdf0dc", icon: "#8b5802" },
    danger: { mark: "#e5484d", soft: "#fbe5e4", icon: "#e5484d" },
  },
  dusk: {
    talk: { mark: "#69a6fe", soft: "#333a5b", icon: "#69a6fe" },
    translate: { mark: "#ab95fe", soft: "#41375b", icon: "#ab95fe" },
    ask: { mark: "#2ab89e", soft: "#273e48", icon: "#2ab89e" },
    polish: { mark: "#929efe", soft: "#3c385b", icon: "#929efe" },
    ok: { mark: "#22c55e", soft: "#25403b", icon: "#22c55e" },
    warn: { mark: "#f59e0b", soft: "#4f382a", icon: "#f59e0b" },
    danger: { mark: "#fd807d", soft: "#513241", icon: "#fd807d" },
  },
  mint: {
    talk: { mark: "#2583ff", soft: "#dfedfd", icon: "#2583ff" },
    translate: { mark: "#8758f5", soft: "#ece8fc", icon: "#8758f5" },
    ask: { mark: "#0dab92", soft: "#dcf2ef", icon: "#087160" },
    polish: { mark: "#6366f1", soft: "#e7e9fb", icon: "#6366f1" },
    ok: { mark: "#22c55e", soft: "#dff6e8", icon: "#007431" },
    warn: { mark: "#f59e0b", soft: "#faf1de", icon: "#8c5904" },
    danger: { mark: "#e5484d", soft: "#f8e5e6", icon: "#e5484d" },
  },
  deepsea: {
    talk: { mark: "#75adfd", soft: "#294056", icon: "#75adfd" },
    translate: { mark: "#b19dfe", soft: "#353d56", icon: "#b19dfe" },
    ask: { mark: "#36bfa6", soft: "#1c4444", icon: "#36bfa6" },
    polish: { mark: "#98a4ff", soft: "#303e56", icon: "#98a4ff" },
    ok: { mark: "#22c55e", soft: "#184536", icon: "#22c55e" },
    warn: { mark: "#f59e0b", soft: "#433d25", icon: "#f59e0b" },
    danger: { mark: "#fd8985", soft: "#44393e", icon: "#fd8985" },
  },
  light: {
    talk: { mark: "#2583ff", soft: "#e3efff", icon: "#2583ff" },
    translate: { mark: "#8758f5", soft: "#efe9fe", icon: "#8758f5" },
    ask: { mark: "#0dab92", soft: "#e0f4f1", icon: "#047664" },
    polish: { mark: "#6366f1", soft: "#ebebfd", icon: "#6366f1" },
    ok: { mark: "#22c55e", soft: "#e2f7ea", icon: "#037a35" },
    warn: { mark: "#f59e0b", soft: "#fef2df", icon: "#935d03" },
    danger: { mark: "#e5484d", soft: "#fce7e8", icon: "#e5484d" },
  },
  dark: {
    talk: { mark: "#2583ff", soft: "#172d51", icon: "#2583ff" },
    translate: { mark: "#8758f5", soft: "#2b254f", icon: "#8758f5" },
    ask: { mark: "#0dab92", soft: "#13353c", icon: "#0dab92" },
    polish: { mark: "#6366f1", soft: "#24284f", icon: "#6366f1" },
    ok: { mark: "#22c55e", soft: "#173b31", icon: "#22c55e" },
    warn: { mark: "#f59e0b", soft: "#413321", icon: "#f59e0b" },
    danger: { mark: "#e5484d", soft: "#3e222e", icon: "#e5484d" },
  },
  warm: {
    talk: { mark: "#2583ff", soft: "#e3ecf7", icon: "#2583ff" },
    translate: { mark: "#8758f5", soft: "#efe7f6", icon: "#8758f5" },
    ask: { mark: "#0dab92", soft: "#e0f1e9", icon: "#087160" },
    polish: { mark: "#6366f1", soft: "#ebe9f5", icon: "#6366f1" },
    ok: { mark: "#22c55e", soft: "#e2f5e2", icon: "#007431" },
    warn: { mark: "#f59e0b", soft: "#fef0d7", icon: "#8c5904" },
    danger: { mark: "#e5484d", soft: "#fce5e0", icon: "#e5484d" },
  },
  graphite: {
    talk: { mark: "#2a85fe", soft: "#253d66", icon: "#2a85fe" },
    translate: { mark: "#946cfe", soft: "#3a3866", icon: "#946cfe" },
    ask: { mark: "#0dab92", soft: "#1f4550", icon: "#0dab92" },
    polish: { mark: "#7278ff", soft: "#343a66", icon: "#7278ff" },
    ok: { mark: "#22c55e", soft: "#244a46", icon: "#22c55e" },
    warn: { mark: "#f59e0b", soft: "#4e4235", icon: "#f59e0b" },
    danger: { mark: "#ec4f53", soft: "#4c3244", icon: "#ec4f53" },
  },
};
