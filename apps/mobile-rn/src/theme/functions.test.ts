// The function colours (docs/mobile-rn.md §5) are the desktop's, and what is drawn in them can be
// seen: a glyph on its block and on the card, whatever the wallpaper.
import { THEME_IDS } from "@voltip/shared";

import { tileColours } from "../ui/IconTile";
import { contrast } from "../test/contrast";
import { FUNCTION_COLOURS, FUNCTION_HUES, type FunctionHue, LIVE_TALK } from "./functions";
import { appTheme } from "./themes";

const fs = jest.requireActual<{ readFileSync(path: string, encoding: "utf8"): string }>("node:fs");
const bubble = fs.readFileSync(
  "modules/voltip-native/android/src/main/java/dev/voltip/rn/BubbleLook.kt",
  "utf8",
);
const tokens = fs.readFileSync("../../packages/ui/src/tokens.css", "utf8");

/** The desktop's own block of a theme. */
function block(id: string): string {
  const css = new RegExp(`\\n\\[data-theme="${id}"\\] \\{([^}]*)\\}`).exec(tokens)?.[1];
  if (css === undefined) throw new Error(`no ${id} in tokens.css`);
  return css;
}

describe("the function colours", () => {
  it.each(THEME_IDS)("%s: are the ones the desktop has", (id) => {
    const css = block(id);
    const value = (name: string) => new RegExp(`--fn-${name}: (#[0-9a-f]{6});`).exec(css)?.[1];
    for (const hue of FUNCTION_HUES)
      expect({ hue, ...FUNCTION_COLOURS[id][hue] }).toEqual({
        hue,
        mark: value(hue),
        soft: value(`${hue}-soft`),
        icon: value(`${hue}-icon`),
      });
  });

  it.each(THEME_IDS)("%s: and so are those of the recording talk button", (id) => {
    // What a theme does not name itself, all of them share.
    const shared = /\n:where\(:root, \[data-theme\]\) \{([^}]*)\}/.exec(tokens)?.[1] ?? "";
    const value = (name: string) => {
      const set = new RegExp(`\\s--${name}: ([^;]+);`);
      return (set.exec(block(id)) ?? set.exec(shared))?.[1];
    };
    expect(LIVE_TALK[id].deep).toBe(value("fn-talk-deep"));
    expect(`${Math.round(LIVE_TALK[id].share * 100)}%`).toBe(value("mic-solid"));
  });

  it.each(THEME_IDS)(
    "%s: a glyph keeps 3:1 on its block and on the card, and the wallpaper leaves the colours alone",
    (id) => {
      for (const theme of [appTheme(id), appTheme(id, "#4c8b5f"), appTheme(id, "#c08a2e")]) {
        expect(theme.voltip.fn).toBe(FUNCTION_COLOURS[id]);
        for (const hue of [...FUNCTION_HUES, "accent"] as const) {
          const { soft, icon } = tileColours(theme, hue);
          expect(contrast(icon, soft)).toBeGreaterThanOrEqual(3);
          expect(contrast(icon, theme.colors.surface)).toBeGreaterThanOrEqual(3);
        }
      }
    },
  );

  it("are the floating bubble's too, the pair of 澄空 by day and 夜空 by night", () => {
    const shades = (id: "glass" | "glass_dark", hue: FunctionHue) => {
      const { mark, soft, icon } = FUNCTION_COLOURS[id][hue];
      return `Shades(${[mark, soft, icon].map((c) => c.replace("#", "0x")).join(", ")})`;
    };
    for (const hue of ["talk", "translate", "polish", "ok", "warn", "danger"] as const)
      expect(bubble).toContain(
        `${hue.toUpperCase()}(${shades("glass", hue)}, ${shades("glass_dark", hue)})`,
      );
    // The ball is the talk button's.
    const look = appTheme("glass_dark");
    expect(bubble).toContain(`NIGHT = opaque(${look.colors.surface.replace("#", "0x")})`);
  });
});
