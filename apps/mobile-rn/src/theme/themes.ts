// Voltip's themes for Paper, React Navigation and the system bars (docs/mobile-rn.md §5). The
// colours of each are its palette (palettes.ts); this turns them into Material Design 3's roles.
// While the appearance follows the system on Android 12+, the accent is the wallpaper's instead:
// - Material Color Utilities (the library Android's own dynamic colour comes from) draws it with
//   SchemeFidelity, which keeps the seed's own chroma, so a vivid wallpaper stays vivid;
// - it is then moved along its tones until it reads on everything the theme puts it on;
// - ok and warning are nudged towards its hue (MD3's harmonisation), so they sit with it. That keeps
//   their tone, and with it their contrast;
// - the page, the cards and the lights stay the theme's.
import {
  Blend,
  Contrast,
  type DynamicColor,
  Hct,
  MaterialDynamicColors,
  SchemeFidelity,
  argbFromHex,
  hexFromArgb,
} from "@material/material-color-utilities";
import { type Settings, type ThemeId, resolveTheme } from "@voltip/shared";
import { MD3DarkTheme, MD3LightTheme, type MD3Theme } from "react-native-paper";

import { FUNCTION_COLOURS, type FunctionColours } from "./functions";
import { LIGHT_PLACES, PALETTES, type Palette } from "./palettes";

/** One soft light behind the pages: a radial gradient from `color` at `opacity` in its centre to
 *  nothing at its edge. The centre and the radii are fractions of the page's width (`cx`, `rx`) and
 *  height (`cy`, `ry`). */
export interface AuroraSpot {
  color: string;
  opacity: number;
  cx: number;
  cy: number;
  rx: number;
  ry: number;
}

/** The lights behind the pages of theme `id`. */
export function auroraOf(id: ThemeId): readonly AuroraSpot[] {
  return PALETTES[id].lights.flatMap(([color, opacity], i) => {
    const place = LIGHT_PLACES[i];
    return place === undefined ? [] : [{ ...place, color, opacity }];
  });
}

/** The corners of every theme: a card, the talk card, and a block inside a card. */
export const RADIUS = { card: 22, hero: 28, inner: 14 } as const;

/** The colours the screens use beyond MD3's roles (status lamps, the meter, notices). */
export interface VoltipColors {
  ok: string;
  okSoft: string;
  okText: string;
  warning: string;
  warningSoft: string;
  danger: string;
  dangerSoft: string;
  /** The meter's peak and other one-off marks in the accent. */
  accent: string;
  /** Secondary labels (stat captions, empty-state icons); text contrast on cards. */
  subtle: string;
  inset: string;
  hairline: string;
  /** Translucent cards that let the lights behind the page through. */
  glass: boolean;
  /** No lights behind the page and no shadow under a card: an even page, and an edge around a card. */
  flat: boolean;
  /** The ground of words marked in a sentence. */
  mark: string;
  /** The lights behind every page. */
  aurora: readonly AuroraSpot[];
  /** A card on the page (every Section, the talk card, a result row) and its edge. */
  card: string;
  cardEdge: string;
  /** Quiet controls on the page: chips and round buttons. */
  control: string;
  controlEdge: string;
  /** The segmented control: its track and the selected segment on it. */
  track: string;
  thumb: string;
  /** The tab dock floating over the page: opaque, as nothing blurs what scrolls under it (at 96 %
   *  the text under it showed through on a Pixel 8). */
  dock: string;
  dockEdge: string;
  /** The tint of the soft shadows under cards and the dock. */
  shadow: string;
  /** What the app does and how a take stands (functions.ts); the wallpaper leaves them alone. */
  fn: FunctionColours;
  /** Corner radii. */
  radius: { card: number; hero: number; inner: number };
}

export type AppTheme = MD3Theme & { voltip: VoltipColors; id: ThemeId };

/** What decides the theme on the screen. */
export type ThemeSettings = Pick<Settings, "theme" | "follow_system_theme" | "system_theme_pair">;

/** The theme the settings ask for: while following the system, the light or the dark one of the
 *  chosen pair, as on the desktop. */
export function themeId(settings: ThemeSettings, systemDark: boolean): ThemeId {
  return resolveTheme(settings, systemDark);
}

/** The wallpaper's colour while following the system (Android 12+ hands it over, older ones have
 *  none); `null` where a theme keeps its own accent. */
export function themeSeed(
  settings: Pick<Settings, "follow_system_theme">,
  wallpaper: string | null,
): string | null {
  return settings.follow_system_theme ? wallpaper : null;
}

const roles = new MaterialDynamicColors();
const hct = (colour: string) => Hct.fromInt(argbFromHex(colour));

/** `rgba(255, 255, 255, a)` laid over the opaque `bottom`; an opaque `top` as it is. */
function laid(top: string, bottom: string): string {
  const alpha = Number(/^rgba\(255, 255, 255, ([\d.]+)\)$/.exec(top)?.[1] ?? Number.NaN);
  return Number.isNaN(alpha) ? top : blend("#ffffff", alpha, bottom);
}

function blend(top: string, alpha: number, bottom: string): string {
  const channel = (i: number) => {
    const of = (colour: string) => parseInt(colour.slice(i, i + 2), 16);
    return Math.round(of(top) * alpha + of(bottom) * (1 - alpha))
      .toString(16)
      .padStart(2, "0");
  };
  return `#${channel(1)}${channel(3)}${channel(5)}`;
}

/** Everything of theme `p` the accent is written on: the page under each of its lights, the cards
 *  there, and the opaque surfaces. */
function grounds(p: Palette): string[] {
  const page = [p.canvas, ...p.lights.map(([colour, opacity]) => blend(colour, opacity, p.canvas))];
  return [...page, ...page.map((under) => laid(p.card, under)), p.surface, p.inset, ...p.levels];
}

/** The accent's roles: the theme's own, or drawn from the wallpaper's `seed`. */
function accentRoles(p: Palette, seed: string | null) {
  const source = hct(seed ?? p.accent);
  const scheme = new SchemeFidelity(source, p.dark, 0, "2021");
  const tones = scheme.primaryPalette;
  const tone = (t: number) => hexFromArgb(tones.tone(t));
  const role = (pick: (colours: MaterialDynamicColors) => DynamicColor) =>
    hexFromArgb(pick(roles).getArgb(scheme));
  const inversePrimary = role((m) => m.inversePrimary());
  if (seed === null) {
    return {
      mark: p.accent,
      primary: p.accentText,
      container: p.accentSoft,
      onContainer: p.accentText,
      thumb: p.thumb,
      inversePrimary,
    };
  }
  const container = tone(p.dark ? 30 : 90);
  const under = [...grounds(p), container].map((colour) => hct(colour).tone);
  const reads = (t: number) => under.every((u) => Contrast.ratioOfTones(t, u) >= 4.6);
  let t = roles.primary().getTone(scheme);
  while (!reads(t) && t > 0 && t < 100) t += p.dark ? 1 : -1;
  return {
    mark: tone(t),
    primary: tone(t),
    container,
    onContainer: tone(p.dark ? 90 : 10),
    // The chosen segment is white on a light glass page, the accent's soft ground elsewhere.
    thumb: p.thumb === p.accentSoft ? container : p.thumb,
    inversePrimary,
  };
}

/** The dark ink on an accent in a dark theme. */
const ON_ACCENT_DARK = "#0b1022";

/** A theme's tile on 通用与外观: its page and lights, a card on it, text and the accent. */
export function themePreview(id: ThemeId) {
  const p = PALETTES[id];
  return {
    page: p.canvas,
    lights: auroraOf(id),
    card: p.card,
    border: p.cardEdge,
    fg: p.ink,
    fgMuted: p.muted,
    accent: p.accent,
  };
}

/** Theme `id` for Paper, React Navigation and the system bars, its accent drawn from the
 *  wallpaper's `seed` when there is one. */
export function appTheme(id: ThemeId, seed: string | null = null): AppTheme {
  const p = PALETTES[id];
  const accent = accentRoles(p, seed);
  const beside = (colour: string) =>
    seed === null
      ? colour
      : hexFromArgb(Blend.harmonize(argbFromHex(colour), argbFromHex(accent.primary)));
  const okText = beside(p.okText);
  const okSoft = beside(p.okSoft);
  const base = p.dark ? MD3DarkTheme : MD3LightTheme;
  const onAccent = p.dark ? ON_ACCENT_DARK : "#ffffff";
  const ink = [1, 3, 5].map((i) => parseInt(p.ink.slice(i, i + 2), 16)).join(", ");
  return {
    ...base,
    id,
    dark: p.dark,
    roundness: 4,
    colors: {
      ...base.colors,
      primary: accent.primary,
      onPrimary: onAccent,
      primaryContainer: accent.container,
      onPrimaryContainer: accent.onContainer,
      // What Paper selects (a chip, a day in a calendar) is in the accent's soft ground too.
      secondary: accent.primary,
      onSecondary: onAccent,
      secondaryContainer: accent.container,
      onSecondaryContainer: accent.onContainer,
      tertiary: okText,
      onTertiary: p.surface,
      tertiaryContainer: okSoft,
      onTertiaryContainer: okText,
      // The page, and the cards on it (every Section is a card).
      background: p.canvas,
      onBackground: p.ink,
      surface: p.surface,
      onSurface: p.ink,
      surfaceVariant: p.inset,
      onSurfaceVariant: p.muted,
      surfaceDisabled: `rgba(${ink}, 0.12)`,
      onSurfaceDisabled: `rgba(${ink}, 0.38)`,
      outline: p.outline,
      outlineVariant: p.hairline,
      error: p.danger,
      onError: onAccent,
      errorContainer: p.dangerSoft,
      onErrorContainer: p.danger,
      inverseSurface: p.ink,
      inverseOnSurface: p.canvas,
      inversePrimary: accent.inversePrimary,
      shadow: "#000000",
      scrim: "#000000",
      backdrop: p.dark ? "rgba(0, 0, 0, 0.5)" : `rgba(${ink}, 0.4)`,
      elevation: {
        level0: "transparent",
        level1: p.levels[0],
        level2: p.levels[1],
        level3: p.levels[2],
        level4: p.levels[3],
        level5: p.levels[4],
      },
    },
    voltip: {
      ok: beside(p.ok),
      okSoft,
      okText,
      warning: beside(p.warning),
      warningSoft: beside(p.warningSoft),
      danger: p.danger,
      dangerSoft: p.dangerSoft,
      accent: accent.mark,
      subtle: p.subtle,
      inset: p.inset,
      hairline: p.hairline,
      glass: p.glass,
      flat: p.lights.length === 0,
      mark: p.dark ? "#4a3f16" : "#ffefb0",
      aurora: auroraOf(id),
      card: p.card,
      cardEdge: p.cardEdge,
      control: p.control,
      controlEdge: p.cardEdge,
      track: p.track,
      thumb: accent.thumb,
      dock: p.dock,
      dockEdge: p.cardEdge,
      shadow: p.shadow,
      fn: FUNCTION_COLOURS[id],
      radius: RADIUS,
    },
  };
}
