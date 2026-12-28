import {
  type OverlaySurface,
  SYSTEM_THEMES,
  THEME_IDS,
  type ThemeId,
  isDarkTheme,
  isGlassTheme,
  resolveTheme,
} from "@voltip/shared";

export { SYSTEM_THEMES, THEME_IDS, isDarkTheme, isGlassTheme, resolveTheme };
export type { ThemeId };

export type Density = "compact" | "default";

/** The accent choices of 设置 › 通用与外观 (tokens.css): `default` is the theme's own accent. */
export const ACCENT_IDS = [
  "default",
  "blue",
  "green",
  "yellow",
  "pink",
  "orange",
  "purple",
  "ink",
] as const;
export type AccentId = (typeof ACCENT_IDS)[number];

export function isAccentId(value: unknown): value is AccentId {
  return typeof value === "string" && (ACCENT_IDS as readonly string[]).includes(value);
}

export interface Appearance {
  theme: ThemeId;
  accent: AccentId;
  density: Density;
  fontSizePx: number;
  /** 玻璃通透度, 0–100: how much of the canvas the panels of the glass themes let through. */
  glassTransparency: number;
  /** Stand still: the user's own switch, or `system` when only the system asks for less motion. */
  reduceMotion: boolean | "system";
}

export const FONT_SIZE_MIN = 12;
export const FONT_SIZE_MAX = 18;
export const FONT_SIZE_DEFAULT = 14;

export const GLASS_TRANSPARENCY_DEFAULT = 50;

/** `value` within 0–100, whole; anything that is not a number is the default. */
export function clampGlassTransparency(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return GLASS_TRANSPARENCY_DEFAULT;
  return Math.min(100, Math.max(0, Math.round(value)));
}

/** What `--panel`'s own opacity is multiplied by (tokens.css): a light panel goes from 0.90 at 0
 *  over 0.70 at 50 to 0.50 at 100, a dark one in the same proportion. */
export function glassFactor(transparency: number): number {
  const opacity = 0.9 - 0.004 * clampGlassTransparency(transparency);
  return Math.round((opacity / 0.7) * 10_000) / 10_000;
}

export function isThemeId(value: string): value is ThemeId {
  return (THEME_IDS as readonly string[]).includes(value);
}

/** A new install's theme (`voltip_core::Settings::default()`), and what an unknown value reads as. */
export const DEFAULT_THEME: ThemeId = "light";

/** The theme a surface floating over the page or over other windows takes (the dictation pill,
 *  toasts): for a light glass theme the dark one of its pair, dark glass that reads on any
 *  background; every other theme keeps its own. */
export function floatingTheme(theme: ThemeId): ThemeId {
  if (!isGlassTheme(theme)) return theme;
  return Object.values(SYSTEM_THEMES).find((pair) => pair.light === theme)?.dark ?? theme;
}

/** The theme the dictation pill is drawn in: the page's own, or with a light or dark ground chosen
 *  for it (`Settings.overlay_style.surface`) the other one of the pair the theme belongs to. Ink is
 *  the same in every theme: 夜空's colours on a ground of its own (`pill-ink`). */
export function overlayTheme(theme: ThemeId, surface: OverlaySurface): ThemeId {
  if (surface === "ink") return "glass_dark";
  if (surface === "auto" || isDarkTheme(theme) === (surface === "dark")) return theme;
  const pair =
    Object.values(SYSTEM_THEMES).find((p) => p.light === theme || p.dark === theme) ??
    SYSTEM_THEMES.light;
  return pair[surface];
}

export interface MediaQueryHost {
  matchMedia?: Window["matchMedia"];
}

export function systemPrefersDark(win: MediaQueryHost = globalThis.window): boolean {
  if (typeof win.matchMedia !== "function") return false;
  return win.matchMedia("(prefers-color-scheme: dark)").matches;
}

export function systemPrefersReducedMotion(win: MediaQueryHost = globalThis.window): boolean {
  if (typeof win.matchMedia !== "function") return false;
  return win.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Writes `data-theme` on `<html>`; every colour in the app follows from CSS variables. */
export function applyTheme(theme: ThemeId, root: HTMLElement = document.documentElement): void {
  root.dataset.theme = theme;
}

export function applyAppearance(
  appearance: Appearance,
  root: HTMLElement = document.documentElement,
): void {
  applyTheme(appearance.theme, root);
  root.dataset.accent = appearance.accent;
  root.dataset.density = appearance.density;
  root.dataset.reduceMotion = String(appearance.reduceMotion);
  const size = Math.min(FONT_SIZE_MAX, Math.max(FONT_SIZE_MIN, appearance.fontSizePx));
  root.style.setProperty("--ui-font-size", `${size}px`);
  root.style.setProperty(
    "--type-scale",
    String(Math.round((size / FONT_SIZE_DEFAULT) * 10_000) / 10_000),
  );
  root.style.setProperty("--glass-k", String(glassFactor(appearance.glassTransparency)));
}

export function readTheme(root: HTMLElement = document.documentElement): ThemeId {
  const current = root.dataset.theme ?? DEFAULT_THEME;
  return isThemeId(current) ? current : DEFAULT_THEME;
}
