// What's new (docs/dictation.md §40): which bundled lists show on which platform, for the versions
// the core says are due; and the bundle's own rules (newest first, five at most, the release
// marker on the version being prepared, the baseline the core uses).
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { LOCALES, MESSAGES } from "../i18n";
import { SETTINGS_CATALOG } from "../settings-catalog";
import {
  WHATS_NEW_BASELINE,
  WHATS_NEW_MANIFESTS,
  WHATS_NEW_MAX_FEATURES,
  WHATS_NEW_MAX_FIXES,
  WHATS_NEW_MAX_VERSIONS,
  WHATS_NEW_PLATFORMS,
  WHATS_NEW_RECENT_VERSIONS,
  type WhatsNewBlock,
  type WhatsNewEntry,
  type WhatsNewPlatforms,
  appliesTo,
  compareVersions,
  dueBlocks,
  featuresOf,
  fixesOf,
  forPlatform,
  parseVersion,
  platformsOf,
  recentBlocks,
} from ".";

const repo = resolve(import.meta.dirname, "../../../..");

function item(
  id: string,
  platforms: readonly WhatsNewPlatforms[] = ["all"],
  kind: WhatsNewEntry<string>["kind"] = "feature",
): WhatsNewEntry<string> {
  return { id, kind, platforms };
}

function block(version: string, ...entries: WhatsNewEntry<string>[]): WhatsNewBlock<string> {
  return { version, entries };
}

const ids = (blocks: readonly WhatsNewBlock<string>[]) =>
  blocks.map((b) => `${b.version}:${b.entries.map((e) => e.id).join(",")}`);

describe("versions", () => {
  it("read as the core reads them: numbers, a test build is its version", () => {
    expect(parseVersion("0.4.1")).toEqual([0, 4, 1]);
    expect(parseVersion(" v1.2.3 ")).toEqual([1, 2, 3]);
    expect(parseVersion("0.4.1-rc.1")).toEqual([0, 4, 1]);
    expect(parseVersion("0.4.1+build.7")).toEqual([0, 4, 1]);
    for (const bad of ["", "0.4", "0.4.1.2", "next", "0.x.1", "-1.0.0"])
      expect(parseVersion(bad)).toBeUndefined();
    expect(compareVersions("0.4.10", "0.4.9")).toBeGreaterThan(0);
    expect(compareVersions("0.5.0", "0.4.99")).toBeGreaterThan(0);
    expect(compareVersions("1.0.0", "0.99.99")).toBeGreaterThan(0);
    expect(compareVersions("0.4.1", "0.4.1-rc.2")).toBe(0);
    expect(compareVersions("0.4.0", "0.4.1")).toBeLessThan(0);
    expect(compareVersions("next", "0.4.1")).toBeUndefined();
  });
});

describe("platforms", () => {
  it("desktop is every computer, all is every system", () => {
    expect(platformsOf("all")).toEqual(WHATS_NEW_PLATFORMS);
    expect(platformsOf("desktop")).toEqual(["windows", "macos", "linux"]);
    expect(platformsOf("android")).toEqual(["android"]);
    expect(appliesTo(item("a", ["desktop"]), "macos")).toBe(true);
    expect(appliesTo(item("a", ["desktop"]), "android")).toBe(false);
    expect(appliesTo(item("a", ["windows", "android"]), "android")).toBe(true);
    expect(appliesTo(item("a", ["windows"]), "linux")).toBe(false);
    expect(appliesTo(item("a", []), "linux")).toBe(false);
  });

  it("a list keeps the items of its platform, and is nothing without one", () => {
    const list = block(
      "0.4.2",
      item("everywhere"),
      item("mac", ["macos"]),
      item("phone", ["android"]),
      item("fixed", ["desktop"], "fix"),
    );
    const only = (p: "macos" | "android") => ids([forPlatform(list, p)].flatMap((b) => b ?? []));
    expect(only("macos")).toEqual(["0.4.2:everywhere,mac,fixed"]);
    expect(only("android")).toEqual(["0.4.2:everywhere,phone"]);
    expect(forPlatform(block("0.4.2", item("mac", ["macos"])), "windows")).toBeUndefined();
    expect(featuresOf(list).map((e) => e.id)).toEqual(["everywhere", "mac", "phone"]);
    expect(fixesOf(list).map((e) => e.id)).toEqual(["fixed"]);
  });
});

describe("the automatic introduction", () => {
  const bundle = [
    block("0.4.1", item("a1")),
    block("0.4.4", item("d4", ["desktop"])),
    block("0.4.3", item("p3", ["android"])),
    block("0.4.2", item("a2"), item("f2", ["all"], "fix")),
  ];

  it("lists the versions after the one seen up to the running one, newest first", () => {
    const due = dueBlocks(bundle, { since: "0.4.1", running: "0.4.3" }, "windows");
    expect(ids(due.blocks)).toEqual(["0.4.2:a2,f2"]);
    expect(due.earlier).toBe(false);
    const phone = dueBlocks(bundle, { since: "0.4.1", running: "0.4.4" }, "android");
    expect(ids(phone.blocks)).toEqual(["0.4.3:p3", "0.4.2:a2,f2"]);
    // From the baseline: everything after it.
    const all = dueBlocks(bundle, { since: WHATS_NEW_BASELINE, running: "0.4.4" }, "linux");
    expect(ids(all.blocks)).toEqual(["0.4.4:d4", "0.4.2:a2,f2", "0.4.1:a1"]);
    expect(all.earlier).toBe(false);
  });

  it("has nothing for a version with no item for this platform, a downgrade or the version seen", () => {
    expect(dueBlocks(bundle, { since: "0.4.2", running: "0.4.3" }, "macos").blocks).toEqual([]);
    expect(dueBlocks(bundle, { since: "0.4.4", running: "0.4.2" }, "macos").blocks).toEqual([]);
    expect(dueBlocks(bundle, { since: "0.4.4", running: "0.4.4" }, "macos").blocks).toEqual([]);
    expect(dueBlocks(bundle, { since: "0.4.2", running: "0.4.3" }, "macos").earlier).toBe(false);
    expect(dueBlocks([], { since: "0.4.0", running: "0.4.3" }, "macos")).toEqual({
      blocks: [],
      earlier: false,
    });
  });

  it("shows three versions at most and points to the release notes for the rest", () => {
    const many = ["0.4.1", "0.4.2", "0.4.3", "0.4.4", "0.4.5"].map((v) => block(v, item(v)));
    const due = dueBlocks(many, { since: "0.4.0", running: "0.4.5" }, "windows");
    expect(due.blocks.map((b) => b.version)).toEqual(["0.4.5", "0.4.4", "0.4.3"]);
    expect(due.blocks).toHaveLength(WHATS_NEW_MAX_VERSIONS);
    expect(due.earlier).toBe(true);
    // A jump from before the oldest list the app still carries.
    const kept = many.slice(2);
    const jump = dueBlocks(kept, { since: "0.4.1", running: "0.4.5" }, "windows");
    expect(jump.blocks.map((b) => b.version)).toEqual(["0.4.5", "0.4.4", "0.4.3"]);
    expect(jump.earlier).toBe(true);
    const next = dueBlocks(kept, { since: "0.4.2", running: "0.4.4" }, "windows");
    expect(next.earlier).toBe(false);
  });

  it("leaves out a list whose version does not read as one", () => {
    const due = dueBlocks(
      [block("next", item("x")), block("0.4.1", item("a"))],
      { since: "0.4.0", running: "0.4.1" },
      "linux",
    );
    expect(ids(due.blocks)).toEqual(["0.4.1:a"]);
  });
});

describe("设置 › 关于与更新 › 新功能介绍", () => {
  it("lists the newest five versions that have something for this platform", () => {
    const many = ["0.4.1", "0.4.2", "0.4.3", "0.4.4", "0.4.5", "0.4.6", "0.4.7"].map((v) =>
      block(v, item(v, v === "0.4.6" ? ["android"] : ["all"])),
    );
    expect(recentBlocks(many, "windows").map((b) => b.version)).toEqual([
      "0.4.7",
      "0.4.5",
      "0.4.4",
      "0.4.3",
      "0.4.2",
    ]);
    expect(recentBlocks(many, "android")).toHaveLength(WHATS_NEW_RECENT_VERSIONS);
    expect(recentBlocks(many, "android", 2).map((b) => b.version)).toEqual(["0.4.7", "0.4.6"]);
    expect(recentBlocks([block("next", item("x"))], "linux")).toEqual([]);
  });
});

describe("the bundled lists", () => {
  it("are newest first, five at most, each after the baseline", () => {
    expect(WHATS_NEW_MANIFESTS.length).toBeGreaterThan(0);
    expect(WHATS_NEW_MANIFESTS.length).toBeLessThanOrEqual(WHATS_NEW_RECENT_VERSIONS);
    const versions = WHATS_NEW_MANIFESTS.map((b) => b.version);
    expect(versions.filter((v) => parseVersion(v) === undefined)).toEqual([]);
    expect(versions.filter((v) => (compareVersions(v, WHATS_NEW_BASELINE) ?? 0) <= 0)).toEqual([]);
    const unordered = versions.filter(
      (v, i) => i > 0 && (compareVersions(versions[i - 1] ?? v, v) ?? 0) <= 0,
    );
    expect(unordered).toEqual([]);
  });

  it("name every item once, by a key every language has", () => {
    const seen = WHATS_NEW_MANIFESTS.flatMap((b) => b.entries.map((e) => e.id));
    expect(new Set(seen).size).toBe(seen.length);
    for (const messages of Object.values(MESSAGES)) {
      const entries: Record<string, unknown> = messages.whatsNew.entries;
      expect(seen.filter((id) => entries[id] === undefined)).toEqual([]);
    }
  });

  it("give every item a title and a sentence in every language", () => {
    const listed = WHATS_NEW_MANIFESTS.flatMap((b) => b.entries.map((e) => e.id));
    for (const locale of LOCALES) {
      const entries: Record<string, { title: string; body: string } | undefined> =
        MESSAGES[locale].whatsNew.entries;
      const blank = listed.filter((id) => !entries[id]?.title.trim() || !entries[id]?.body.trim());
      expect(blank.map((id) => `${locale} ${id}`)).toEqual([]);
    }
  });

  it("keep no words for an item that is gone", () => {
    // A version dropped from the bundle takes its dictionary keys with it.
    const listed = new Set<string>(WHATS_NEW_MANIFESTS.flatMap((b) => b.entries.map((e) => e.id)));
    for (const locale of LOCALES)
      expect(
        Object.keys(MESSAGES[locale].whatsNew.entries).filter((id) => !listed.has(id)),
      ).toEqual([]);
  });

  it("show each system six new features and eight fixes a version at most", () => {
    const over = WHATS_NEW_MANIFESTS.flatMap((list) =>
      WHATS_NEW_PLATFORMS.flatMap((platform) => {
        const shown = forPlatform(list, platform);
        if (shown === undefined) return [];
        const features = featuresOf(shown).length;
        const fixes = fixesOf(shown).length;
        return features > WHATS_NEW_MAX_FEATURES || fixes > WHATS_NEW_MAX_FIXES
          ? [`${list.version} on ${platform}: ${features} new, ${fixes} fixed`]
          : [];
      }),
    );
    expect(over).toEqual([]);
  });

  it("lead to settings the catalogue has on each system they are for", () => {
    const catalogue = new Map(SETTINGS_CATALOG.map((e) => [e.id, e.platforms]));
    const astray = WHATS_NEW_MANIFESTS.flatMap((b) => b.entries).flatMap((e) => {
      if (e.goTo === undefined || !("setting" in e.goTo)) return [];
      const where = catalogue.get(e.goTo.setting) ?? [];
      const needs = e.platforms
        .flatMap((p) => platformsOf(p))
        .map((p) => (p === "android" ? "phone" : "desktop"));
      return needs.every((n) => where.includes(n)) ? [] : [e.id];
    });
    expect(astray).toEqual([]);
  });

  it("name a system for every item, and no screenshot twice", () => {
    const items = WHATS_NEW_MANIFESTS.flatMap((b) => b.entries);
    expect(items.filter((e) => e.platforms.length === 0).map((e) => e.id)).toEqual([]);
    const images = items.flatMap((e) => (e.image === undefined ? [] : [e.image]));
    expect(new Set(images).size).toBe(images.length);
    expect(images.filter((id) => !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id))).toEqual([]);
  });

  it("mark the version being prepared for release-please, and nothing else", () => {
    const source = readFileSync(
      resolve(repo, "packages/shared/src/whats-new/manifests.ts"),
      "utf8",
    );
    const marked = source.split("\n").filter((line) => line.includes("x-release-please-version"));
    expect(marked).toEqual([
      `    version: "${WHATS_NEW_MANIFESTS[0]?.version}", // x-release-please-version`,
    ]);
  });

  it("start after the baseline the core uses", () => {
    const core = readFileSync(resolve(repo, "crates/voltip-core/src/prompts.rs"), "utf8");
    expect(core).toContain(`pub const WHATS_NEW_BASELINE: &str = "${WHATS_NEW_BASELINE}";`);
  });
});
