// The lists the app carries against this app (docs/dictation.md §40): every screenshot an item names
// is bundled, and every page or setting it leads to is one of the desktop's.
import {
  SETTINGS_CATALOG,
  WHATS_NEW_MANIFESTS,
  WHATS_NEW_PAGES,
  type TFunction,
  zhT,
} from "@voltip/shared";
import { routePath } from "../../app/router";
import { BUNDLED_WHATS_NEW, bundledImage, whatsNewPlatform } from "./content";
import { whatsNewRoute } from "./navigation";

const ENTRIES = WHATS_NEW_MANIFESTS.flatMap((block) => block.entries);

describe("the bundled new features", () => {
  it("has the screenshot of every item that names one", () => {
    const missing = ENTRIES.filter(
      (e) => e.image !== undefined && bundledImage(e.image) === undefined,
    );
    expect(missing.map((e) => e.id)).toEqual([]);
    expect(bundledImage("not-a-screenshot")).toBeUndefined();
  });

  it("leads to the desktop's pages and settings only", () => {
    const desktop = new Set(
      SETTINGS_CATALOG.filter((e) => e.platforms.includes("desktop")).map((e) => e.id),
    );
    const astray = ENTRIES.filter(
      (e) =>
        e.goTo !== undefined &&
        e.platforms.some((p) => p !== "android") &&
        "setting" in e.goTo &&
        !desktop.has(e.goTo.setting),
    );
    expect(astray.map((e) => e.id)).toEqual([]);
    for (const page of WHATS_NEW_PAGES)
      expect(routePath(whatsNewRoute({ page }))).toBe(page === "home" ? "/" : `/${page}`);
    expect(routePath(whatsNewRoute({ setting: "auto_update" }))).toBe(
      "/settings/about?focus=auto_update",
    );
    // A setting the catalogue no longer has: 设置 itself.
    expect(routePath(whatsNewRoute({ setting: "gone" as never }))).toBe("/settings/general");
  });

  it("reads an item's words from the dictionary", () => {
    const keys: string[] = [];
    const t = ((key: string) => {
      keys.push(key);
      return key;
    }) as TFunction;
    // No item has words yet: a made-up id stands in for one.
    expect(BUNDLED_WHATS_NEW.text("sample" as never, t)).toEqual({
      title: "whatsNew.entries.sample.title",
      body: "whatsNew.entries.sample.body",
    });
    expect(keys).toEqual(["whatsNew.entries.sample.title", "whatsNew.entries.sample.body"]);
    expect(zhT.messages.whatsNew.entries).toBeDefined();
  });

  it("reads the list of the computer it runs on", () => {
    // jsdom's webview says Linux, which comes first.
    expect(whatsNewPlatform("macos")).toBe("linux");
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Unknown/1.0");
    expect(whatsNewPlatform("macos")).toBe("macos");
    expect(whatsNewPlatform(undefined)).toBe("windows");
  });
});
