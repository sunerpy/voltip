import type { Settings, SystemThemePair, ThemeId } from "./schema";

/** The two themes of each pair: what following the system shows on a light system and on a dark one
 *  (`voltip_core::SystemThemePair::theme`). */
export const SYSTEM_THEMES: Readonly<
  Record<SystemThemePair, { readonly light: ThemeId; readonly dark: ThemeId }>
> = {
  glass: { light: "glass", dark: "glass_dark" },
  dawn: { light: "dawn", dark: "dusk" },
  mint: { light: "mint", dark: "deepsea" },
  light: { light: "light", dark: "dark" },
};

const DARK_THEMES: ReadonlySet<ThemeId> = new Set<ThemeId>([
  "glass_dark",
  "dusk",
  "deepsea",
  "dark",
  "graphite",
]);

/** The themes with translucent panels over a lit backdrop; the others are opaque. */
const GLASS_THEMES: ReadonlySet<ThemeId> = new Set<ThemeId>([
  "glass",
  "glass_dark",
  "dawn",
  "dusk",
  "mint",
  "deepsea",
]);

/** Whether `theme` is one of the dark themes (`color-scheme: dark`). */
export function isDarkTheme(theme: ThemeId): boolean {
  return DARK_THEMES.has(theme);
}

export function isGlassTheme(theme: ThemeId): boolean {
  return GLASS_THEMES.has(theme);
}

/** The theme the settings show: with 跟随系统 on, the chosen pair's light or dark one, and `theme`
 *  keeps the user's own single choice for when it is off again. */
export function resolveTheme(
  settings: Pick<Settings, "theme" | "follow_system_theme" | "system_theme_pair">,
  systemDark: boolean,
): ThemeId {
  if (!settings.follow_system_theme) return settings.theme;
  return SYSTEM_THEMES[settings.system_theme_pair][systemDark ? "dark" : "light"];
}
