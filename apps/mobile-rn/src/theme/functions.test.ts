// The function colours (docs/mobile-rn.md §5) are the desktop's, and what is drawn in them can be
// seen: a glyph on its block and on the card, whatever the wallpaper.
import { THEME_IDS } from "@voltip/shared";

import { tileColours } from "../ui/IconTile";
import { contrast } from "../test/contrast";
import { FUNCTION_COLOURS, FUNCTION_HUES } from "./functions";
import { appTheme } from "./themes";

const fs = jest.requireActual<{ readFileSync(path: string, encoding: "utf8"): string }>("node:fs");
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
});
