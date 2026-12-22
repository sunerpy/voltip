// The ten themes (docs/mobile-rn.md §5): text, status and accent shades read on everything they can
// sit on, whatever the wallpaper; the page and the cards are the theme's own, and the accent is the
// wallpaper's only while the appearance follows the system.
import { Hct, argbFromHex } from "@material/material-color-utilities";
import {
  SYSTEM_THEMES,
  SYSTEM_THEME_PAIRS,
  THEME_IDS,
  isDarkTheme,
  isGlassTheme,
} from "@voltip/shared";

import { appTheme, auroraOf, themeId, themePreview, themeSeed } from "./themes";

/** WCAG 2's relative luminance of a `#rrggbb` colour. */
function luminance(hex: string): number {
  const channel = (i: number) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

/** WCAG 2's contrast ratio of two `#rrggbb` colours. */
function contrast(a: string, b: string): number {
  const [la, lb] = [luminance(a), luminance(b)];
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

const hct = (hex: string) => Hct.fromInt(argbFromHex(hex));

/** `#rrggbb` or `rgba(r, g, b, a)` → channels and alpha. */
function rgba(colour: string): [number, number, number, number] {
  const m = /^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/.exec(colour);
  if (m) return [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  return [1, 3, 5].map((i) => parseInt(colour.slice(i, i + 2), 16)).concat(1) as never;
}

/** `top` (with its alpha, or `alpha`) laid over the opaque `bottom`. */
function over(top: string, bottom: string, alpha?: number): string {
  const [r, g, b, a] = rgba(top);
  const [R, G, B] = rgba(bottom);
  const k = alpha ?? a;
  const mix = (x: number, y: number) =>
    Math.round(x * k + y * (1 - k))
      .toString(16)
      .padStart(2, "0");
  return `#${mix(r, R)}${mix(g, G)}${mix(b, B)}`;
}

/** The angle between two hues, 0–180. */
function hueDistance(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

const WALLPAPERS = ["#4c8b5f", "#b5446e", "#c08a2e", "#2583ff"];

describe("the phone's themes", () => {
  it.each(THEME_IDS)("%s keeps MD3's contrast for text, the accent and the status shades", (id) => {
    const t = appTheme(id);
    const c = t.colors;
    expect(contrast(c.onSurface, c.background)).toBeGreaterThanOrEqual(7);
    expect(contrast(c.onSurface, c.surface)).toBeGreaterThanOrEqual(7);
    expect(contrast(c.onSurfaceVariant, c.surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(t.voltip.subtle, c.surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(c.onPrimary, c.primary)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(c.onPrimaryContainer, c.primaryContainer)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(c.onSecondaryContainer, c.secondaryContainer)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(t.voltip.okText, t.voltip.okSoft)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(t.voltip.danger, t.voltip.dangerSoft)).toBeGreaterThanOrEqual(4.5);
    // A field's outline stands off the card (WCAG's 3:1 for a control's boundary).
    expect(contrast(c.outline, c.surface)).toBeGreaterThanOrEqual(3);
    expect(contrast(c.onError, c.error)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(c.inverseOnSurface, c.inverseSurface)).toBeGreaterThanOrEqual(7);
    // A status lamp is a mark: 3:1 on the card it sits on.
    for (const lamp of [t.voltip.ok, t.voltip.warning, t.voltip.danger, t.voltip.accent])
      expect(contrast(lamp, c.surface)).toBeGreaterThanOrEqual(3);
    // The card is not the page, and its hairline shows on it.
    expect(c.surface).not.toBe(c.background);
    expect(contrast(c.outlineVariant, c.surface)).toBeGreaterThan(1.2);
  });

  it.each(WALLPAPERS)(
    "takes the accent alone from a wallpaper (%s): its hue, on the theme's own page and cards",
    (seed) => {
      for (const id of THEME_IDS) {
        const own = appTheme(id);
        const t = appTheme(id, seed);
        const c = t.colors;
        for (const role of ["background", "surface", "onSurface", "outlineVariant"] as const)
          expect(c[role]).toBe(own.colors[role]);
        expect(t.voltip.aurora).toEqual(own.voltip.aurora);
        expect(hueDistance(hct(c.primary).hue, hct(seed).hue)).toBeLessThan(15);
        expect(contrast(c.onPrimary, c.primary)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(c.primary, c.primaryContainer)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(t.voltip.okText, t.voltip.okSoft)).toBeGreaterThanOrEqual(4.4);
        expect(contrast(t.voltip.onHero, t.voltip.hero)).toBeGreaterThanOrEqual(3);
      }
    },
  );

  it("follows the wallpaper only while the appearance follows the system", () => {
    const wallpaper = "#4c8b5f";
    expect(themeSeed({ follow_system_theme: true }, wallpaper)).toBe(wallpaper);
    // Before Android 12 the system has no colour to give, and a theme picked by hand keeps its own.
    expect(themeSeed({ follow_system_theme: true }, null)).toBeNull();
    expect(themeSeed({ follow_system_theme: false }, wallpaper)).toBeNull();
    expect(appTheme("warm").voltip.accent).toBe("#b85c38");
    expect(appTheme("glass").voltip.accent).toBe("#2583ff");
  });

  it("switches between the two themes of the chosen pair while following the system", () => {
    for (const pair of SYSTEM_THEME_PAIRS) {
      const settings = {
        theme: "warm",
        follow_system_theme: true,
        system_theme_pair: pair,
      } as const;
      expect(themeId(settings, false)).toBe(SYSTEM_THEMES[pair].light);
      expect(themeId(settings, true)).toBe(SYSTEM_THEMES[pair].dark);
      expect(themeId({ ...settings, follow_system_theme: false }, true)).toBe("warm");
    }
  });

  it.each(THEME_IDS)("%s has the brightness and the material the shared table says", (id) => {
    const t = appTheme(id);
    expect(t.dark).toBe(isDarkTheme(id));
    expect(t.voltip.glass).toBe(isGlassTheme(id));
    // A dark page stays below tone 15, a light one above 90.
    const { tone } = hct(t.colors.background);
    expect(t.dark ? tone : 100 - tone).toBeLessThan(t.dark ? 15 : 10);
  });

  // Lights at 40–85 % under shades chosen for the bare page put muted text under 3:1 where the light
  // is strongest; the shades are chosen for the lit page.
  it.each(THEME_IDS)(
    "regression: %s keeps 4.5:1 for text on the page where each light of the aurora is strongest, and on a card over it (the quietest text sits on cards only)",
    (id) => {
      const spots = auroraOf(id);
      expect(spots.length).toBeGreaterThanOrEqual(isGlassTheme(id) ? 4 : 2);
      for (const t of [appTheme(id), ...WALLPAPERS.map((seed) => appTheme(id, seed))])
        for (const spot of spots) {
          const lit = over(spot.color, t.colors.background, spot.opacity);
          const card = over(t.voltip.card, lit);
          // On the page: titles, the line under them, section titles, links (全部记录).
          for (const text of [
            t.colors.onBackground,
            t.colors.onSurfaceVariant,
            t.colors.primary,
            t.colors.error,
          ])
            expect(contrast(text, lit)).toBeGreaterThanOrEqual(4.5);
          // On a card the quietest text too (a result's time, a tile's caption).
          for (const text of [t.colors.onSurface, t.colors.onSurfaceVariant, t.voltip.subtle])
            expect(contrast(text, card)).toBeGreaterThanOrEqual(4.5);
          expect(contrast(t.colors.primary, card)).toBeGreaterThanOrEqual(4.5);
        }
    },
  );

  it.each(THEME_IDS)("%s: the talk button's icon keeps 3:1 on it, held or not", (id) => {
    const t = appTheme(id);
    expect(contrast(t.voltip.onHero, t.voltip.hero)).toBeGreaterThanOrEqual(3);
    expect(contrast(t.voltip.onHero, t.voltip.heroPressed)).toBeGreaterThan(
      contrast(t.voltip.onHero, t.voltip.hero),
    );
  });

  it.each(THEME_IDS)(
    "%s puts its cards over the lights, translucent on glass, under an opaque dock",
    (id) => {
      const t = appTheme(id);
      const translucent = /^rgba\(255, 255, 255, 0\.\d+\)$/.test(t.voltip.card);
      expect({ translucent, opaque: t.voltip.card === t.colors.surface }).toEqual({
        translucent: isGlassTheme(id),
        opaque: !isGlassTheme(id),
      });
      expect(t.voltip.radius).toEqual({ card: 18, hero: 28 });
      // Regression (Pixel 8): nothing blurs what scrolls under the dock, and at 96 % the text under
      // it showed through.
      expect(t.voltip.dock).toMatch(/^#[0-9a-f]{6}$/);
      // The chosen segment and the chosen tab: the accent's text on what is under it.
      expect(contrast(t.colors.primary, t.voltip.thumb)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(t.colors.onSurfaceVariant, t.voltip.track)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(t.voltip.subtle, t.voltip.dock)).toBeGreaterThanOrEqual(4.5);
    },
  );

  it("places the lights in the corners of a portrait screen, two at the top and two at the bottom", () => {
    const spots = auroraOf("glass");
    expect(
      spots.map((s) => [s.cx < 0.5 ? "left" : "right", s.cy < 0.5 ? "top" : "bottom"]),
    ).toEqual([
      ["left", "top"],
      ["right", "top"],
      ["right", "bottom"],
      ["left", "bottom"],
    ]);
    // Taller than wide in fractions of a tall page would leave the middle dark: each is wide.
    for (const s of spots) expect(s.rx).toBeGreaterThan(s.ry);
  });

  it("previews each theme in its own colours", () => {
    const pages = THEME_IDS.map((id) => themePreview(id).page);
    expect(new Set(pages).size).toBe(THEME_IDS.length);
    expect(themePreview("dawn")).toMatchObject({ accent: "#e8653a", lights: auroraOf("dawn") });
  });

  it("keeps 暖纸 cream and 石墨 a slate lifted off black", () => {
    const warm = hct(appTheme("warm").colors.background);
    expect(warm.chroma).toBeGreaterThan(3);
    expect(hueDistance(warm.hue, hct("#f5efe4").hue)).toBeLessThan(20);
    const graphite = hct(appTheme("graphite").colors.background).tone;
    const dark = hct(appTheme("dark").colors.background).tone;
    expect(graphite).toBeGreaterThan(dark + 6);
    expect(appTheme("graphite").dark).toBe(true);
  });
});
