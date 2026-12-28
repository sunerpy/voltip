// The themes and the pairs 跟随系统 switches between (`voltip_core::ThemeId`, `SystemThemePair`).
import { describe, expect, it } from "vitest";
import { themeName, themeSubtitle } from "./labels";
import { MockBackend } from "./mock-backend";
import {
  SYSTEM_THEME_PAIRS,
  THEME_IDS,
  type ThemeId,
  defaultSettings,
  settingsSchema,
} from "./schema";
import { SYSTEM_THEMES, isDarkTheme, isGlassTheme, resolveTheme } from "./themes";

describe("themes", () => {
  it("names all ten in the three languages, each name once per language", () => {
    expect(THEME_IDS).toHaveLength(10);
    for (const locale of ["zh-CN", "zh-TW", "en"] as const) {
      const names = THEME_IDS.map((id) => themeName(id, locale));
      expect({ locale, names: new Set(names).size }).toEqual({ locale, names: THEME_IDS.length });
      for (const id of THEME_IDS) expect(themeSubtitle(id, locale)).not.toBe("");
    }
    const added: ThemeId[] = ["dawn", "dusk", "mint", "deepsea"];
    expect(added.map((id) => themeName(id))).toEqual(["晨曦", "暮霞", "青岚", "深海"]);
    expect(added.map((id) => themeName(id, "zh-TW"))).toEqual(["晨曦", "暮霞", "青嵐", "深海"]);
    expect(added.map((id) => themeName(id, "en"))).toEqual(["Dawn", "Dusk", "Mist", "Deep Sea"]);
  });

  it("pairs a light theme with a dark one; 暖纸 and 石墨 stand alone", () => {
    const paired = new Set<ThemeId>();
    for (const pair of SYSTEM_THEME_PAIRS) {
      const { light, dark } = SYSTEM_THEMES[pair];
      expect({ pair, dark: [isDarkTheme(light), isDarkTheme(dark)] }).toEqual({
        pair,
        dark: [false, true],
      });
      expect(isGlassTheme(light)).toBe(isGlassTheme(dark));
      paired.add(light).add(dark);
    }
    expect(THEME_IDS.filter((id) => !paired.has(id))).toEqual(["warm", "graphite"]);
    expect(THEME_IDS.filter((id) => !isGlassTheme(id))).toEqual([
      "light",
      "dark",
      "warm",
      "graphite",
    ]);
  });

  it("follows the system with the chosen pair and keeps the single choice for later", () => {
    const settings = { ...defaultSettings(), theme: "warm" as const };
    expect(resolveTheme(settings, true)).toBe("warm");
    // A settings file from before the pair existed: 澄空 and 夜空, as it was.
    const older = settingsSchema.parse({ ...settings, system_theme_pair: undefined });
    expect(resolveTheme({ ...older, follow_system_theme: true }, false)).toBe("glass");
    expect(resolveTheme({ ...older, follow_system_theme: true }, true)).toBe("glass_dark");
    const mint = { ...settings, follow_system_theme: true, system_theme_pair: "mint" as const };
    expect(resolveTheme(mint, false)).toBe("mint");
    expect(resolveTheme(mint, true)).toBe("deepsea");
    expect(resolveTheme({ ...mint, follow_system_theme: false }, true)).toBe("warm");
  });

  it("stores the pair without touching the theme or whether the system is followed", async () => {
    const backend = new MockBackend({ settings: { theme: "warm" } });
    await backend.invoke("settings_set_system_theme_pair", { pair: "dawn" });
    expect((await backend.getState()).settings).toMatchObject({
      theme: "warm",
      follow_system_theme: false,
      system_theme_pair: "dawn",
    });
  });
});
