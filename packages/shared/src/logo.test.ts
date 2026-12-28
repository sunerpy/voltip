import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { LOGO_COLORS, LOGO_PATHS, LOGO_RADIUS, LOGO_TRANSFORM } from "./logo";

const root = resolve(__dirname, "../../..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8");
const attributes = (svg: string, name: string) =>
  [...svg.matchAll(new RegExp(` ${name}="([^"]*)"`, "g"))].map((match) => match[1]);

describe("the app mark", () => {
  it("is one stroke in one colour, black on white and white on black", () => {
    expect(LOGO_PATHS).toHaveLength(2);
    expect(LOGO_COLORS.light).toEqual({ tile: "#ffffff", mark: "#000000" });
    expect(LOGO_COLORS.dark).toEqual({
      tile: LOGO_COLORS.light.mark,
      mark: LOGO_COLORS.light.tile,
    });
  });

  it("has the same outlines in every file that draws it", () => {
    const sources = "apps/mobile/src-tauri/icon-source";
    for (const file of [
      "docs/site/public/voltip-logo.svg",
      `${sources}/voltip.svg`,
      `${sources}/voltip-foreground.svg`,
      `${sources}/voltip-monochrome.svg`,
    ]) {
      const svg = read(file);
      expect({ file, outlines: attributes(svg, "d") }).toEqual({
        file,
        outlines: [...LOGO_PATHS],
      });
      expect({ file, transforms: attributes(svg, "transform") }).toEqual({
        file,
        transforms: expect.arrayContaining([LOGO_TRANSFORM]),
      });
    }
    const tray = read("crates/voltip-platform/src/tray.rs");
    for (const path of LOGO_PATHS) expect(tray).toContain(`"${path}"`);
  });

  it("is black on white in the icon sources, and follows the browser on the site", () => {
    const launcher = read("apps/mobile/src-tauri/icon-source/voltip.svg");
    expect(attributes(launcher, "fill")).toEqual(["#FFFFFF", "#000000"]);
    const site = read("docs/site/public/voltip-logo.svg");
    expect(attributes(site, "rx")).toEqual([String(LOGO_RADIUS)]);
    expect(attributes(site, "fill")).toEqual(["#FFFFFF", "#000000"]);
    expect(site).toContain("@media (prefers-color-scheme: dark)");
  });
});
