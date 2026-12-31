// The lists the app carries against this app (docs/dictation.md §40): every screenshot an item names
// is bundled in Chinese and in English, at the size the dialog shows and within the size budget, and
// every page or setting it leads to is one of the desktop's.
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import {
  SETTINGS_CATALOG,
  WHATS_NEW_MANIFESTS,
  WHATS_NEW_PAGES,
  type TFunction,
  appliesTo,
  zhT,
} from "@voltip/shared";
import { routePath } from "../../app/router";
import { BUNDLED_WHATS_NEW, bundledImage, whatsNewPlatform } from "./content";
import { whatsNewRoute } from "./navigation";

const ENTRIES = WHATS_NEW_MANIFESTS.flatMap((block) => block.entries);
const IMAGES = resolve(import.meta.dirname, "images");
/** The screenshot's size, twice the page the dialog shows it on. */
const WIDTH = 1104;
const HEIGHT = 622;
const MAX_IMAGE = 60 * 1024;
const MAX_VERSION = 300 * 1024;
const LANGUAGES = ["zh", "en"] as const;

/** A WebP file's width and height, from its first chunk (lossy, lossless or extended). */
function webpSize(bytes: Buffer): { width: number; height: number } | undefined {
  if (bytes.toString("ascii", 0, 4) !== "RIFF" || bytes.toString("ascii", 8, 12) !== "WEBP")
    return undefined;
  const chunk = bytes.toString("ascii", 12, 16);
  if (chunk === "VP8 ")
    return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
  if (chunk === "VP8L") {
    const bits = bytes.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  if (chunk === "VP8X")
    return { width: bytes.readUIntLE(24, 3) + 1, height: bytes.readUIntLE(27, 3) + 1 };
  return undefined;
}

function files(): string[] {
  try {
    return readdirSync(IMAGES);
  } catch {
    return [];
  }
}

describe("the bundled new features", () => {
  it("has the screenshot of every item that names one, in Chinese and in English", () => {
    const missing = ENTRIES.flatMap((e) =>
      e.image === undefined
        ? []
        : LANGUAGES.flatMap((lang) =>
            files().includes(`${e.image}-${lang}.webp`) ? [] : [`${e.image}-${lang}`],
          ),
    );
    expect(missing).toEqual([]);
    const desktop = ENTRIES.filter((e) => e.image !== undefined && appliesTo(e, "windows"));
    for (const e of desktop) {
      expect(bundledImage(e.image ?? "", "zh-CN")).toBeDefined();
      // Traditional Chinese shows the Chinese screenshot; English its own.
      expect(bundledImage(e.image ?? "", "zh-TW")).toBe(bundledImage(e.image ?? "", "zh-CN"));
      expect(bundledImage(e.image ?? "", "en")).not.toBe(bundledImage(e.image ?? "", "zh-CN"));
    }
    expect(bundledImage("not-a-screenshot", "zh-CN")).toBeUndefined();
  });

  it("carries no screenshot that no item names", () => {
    const named = new Set(
      ENTRIES.flatMap((e) =>
        e.image === undefined ? [] : LANGUAGES.map((lang) => `${e.image}-${lang}.webp`),
      ),
    );
    expect(files().filter((f) => !named.has(f))).toEqual([]);
  });

  it("keeps every screenshot at the dialog's size and within the budget", () => {
    const problems: string[] = [];
    for (const block of WHATS_NEW_MANIFESTS)
      for (const lang of LANGUAGES) {
        let total = 0;
        for (const e of block.entries) {
          if (e.image === undefined) continue;
          const name = `${e.image}-${lang}.webp`;
          const bytes = readFileSync(resolve(IMAGES, name));
          const size = webpSize(bytes);
          if (size?.width !== WIDTH || size.height !== HEIGHT)
            problems.push(`${name} is ${size?.width ?? "?"}×${size?.height ?? "?"}`);
          if (bytes.length > MAX_IMAGE) problems.push(`${name} has ${bytes.length} bytes`);
          total += bytes.length;
        }
        if (total > MAX_VERSION) problems.push(`${block.version} in ${lang} has ${total} bytes`);
      }
    expect(problems).toEqual([]);
  });

  it("reads the size of each kind of WebP", () => {
    const riff = (chunk: string, body: number[]) =>
      Buffer.from([...Buffer.from(`RIFF\0\0\0\0WEBP${chunk}`, "ascii"), ...body]);
    // VP8: frame tag (3), start code (3), then 14-bit width and height.
    const lossy = riff("VP8 ", [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x50, 0x04, 0x6e, 0x02]);
    expect(webpSize(lossy)).toEqual({ width: 1104, height: 622 });
    // VP8L: signature, then width - 1 and height - 1 in 14 bits each.
    const bits = (1104 - 1) | ((622 - 1) << 14);
    const lossless = riff("VP8L", [
      0,
      0,
      0,
      0,
      0x2f,
      bits & 0xff,
      (bits >> 8) & 0xff,
      (bits >> 16) & 0xff,
      bits >>> 24,
    ]);
    expect(webpSize(lossless)).toEqual({ width: 1104, height: 622 });
    const extended = riff("VP8X", [0, 0, 0, 0, 0, 0, 0, 0, 0x4f, 0x04, 0, 0x6d, 0x02, 0]);
    expect(webpSize(extended)).toEqual({ width: 1104, height: 622 });
    expect(webpSize(Buffer.from("not a picture at all"))).toBeUndefined();
    expect(webpSize(riff("ALPH", [0, 0, 0, 0]))).toBeUndefined();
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
