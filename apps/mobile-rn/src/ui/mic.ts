// The talk button's colours, as the desktop's `mic-*` utilities mix them (packages/ui/src/tokens.css):
// a glass ball in the hue of its state, and a solid one while it records.
import type { FunctionHue } from "../theme/functions";
import type { AppTheme } from "../theme/themes";
import { alpha, mix } from "./statTile";

export interface MicBall {
  /** The ball from top to bottom, and the light on it. */
  top: string;
  mid: string;
  bottom: string;
  shine: number;
  /** Its edge, the shade inside its lower rim and the glow under it. */
  edge: string;
  rim: string;
  glow: string;
  glyph: string;
}

/** The resting ball in `hue`. */
export function micBall(theme: AppTheme, hue: FunctionHue): MicBall {
  const { mark, icon } = theme.voltip.fn[hue];
  const base = theme.dark ? theme.colors.surface : "#ffffff";
  const [top, mid, bottom] = theme.dark ? [0.42, 0.55, 0.72] : [0, 0.06, 0.24];
  return {
    top: mix(base, mark, top),
    mid: mix(base, mark, mid),
    bottom: mix(base, mark, bottom),
    shine: theme.dark ? 0.22 : 0.9,
    edge: alpha(mark, 0.62),
    rim: alpha(mark, 0.16),
    glow: alpha(mark, 0.28),
    // White reads on a dark theme's ball, the hue's own shade on a light one's.
    glyph: theme.dark ? "#ffffff" : icon,
  };
}

/** The ball while it records: solid, the one place the talking blue fills a control. */
export function liveBall(theme: AppTheme): MicBall {
  const { mark } = theme.voltip.fn.talk;
  // The night themes' blue is a pale one: more of the deep shade under it keeps the glyph's contrast.
  const live = mix("#0a3fb0", mark, theme.dark && theme.voltip.glass ? 0.58 : 0.82);
  return {
    top: mix("#ffffff", mark, 0.68),
    mid: live,
    bottom: mix("#000000", live, 0.78),
    shine: 0,
    edge: "transparent",
    rim: "transparent",
    glow: alpha(mark, 0.42),
    glyph: "#ffffff",
  };
}
