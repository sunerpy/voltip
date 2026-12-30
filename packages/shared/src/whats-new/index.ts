// What's new (docs/dictation.md §40): which of the bundled lists to show on this platform. The core
// says when what's new is due and since which version (`UiState.prompts.whats_new`); these pure
// functions pick the lists, and the apps show them.
import type { WhatsNewDue } from "../schema";
import {
  type WhatsNewBlock,
  type WhatsNewEntry,
  type WhatsNewPlatform,
  type WhatsNewPlatforms,
  WHATS_NEW_PLATFORMS,
} from "./types";

export * from "./types";
export { WHATS_NEW_MANIFESTS } from "./manifests";

/** The last version without introductions (`voltip_core::prompts::WHATS_NEW_BASELINE`; a test holds
 *  the two together). */
export const WHATS_NEW_BASELINE = "0.4.0";
/** Versions one automatic introduction lists at most; earlier ones are left to the release page. */
export const WHATS_NEW_MAX_VERSIONS = 3;
/** Versions 设置 › 关于与更新 › 新功能介绍 lists. */
export const WHATS_NEW_RECENT_VERSIONS = 5;
/** New features and fixes one version lists for one system at most: the dialog stays short. */
export const WHATS_NEW_MAX_FEATURES = 6;
export const WHATS_NEW_MAX_FIXES = 8;

type Version = readonly [number, number, number];

/** A part of a version: digits, or `NaN`. */
function part(p: string | undefined): number {
  return p !== undefined && /^\d+$/.test(p) ? Number(p) : Number.NaN;
}

/** `0.4.1` as numbers, the way the core reads a version: a leading `v` and anything after `-` or
 *  `+` are ignored. `undefined` for anything else. */
export function parseVersion(version: string): Version | undefined {
  const trimmed = version.trim().replace(/^v/, "");
  const core = trimmed.split(/[-+]/)[0] ?? "";
  const [major, minor, patch, ...rest] = core.split(".");
  const parsed = [part(major), part(minor), part(patch)] as const;
  return rest.length > 0 || parsed.some(Number.isNaN) ? undefined : parsed;
}

function compare(x: Version, y: Version): number {
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

/** Negative, zero or positive as `a` is older than, the same as or newer than `b`; `undefined`
 *  when either does not read as a version. */
export function compareVersions(a: string, b: string): number | undefined {
  const x = parseVersion(a);
  const y = parseVersion(b);
  return x === undefined || y === undefined ? undefined : compare(x, y);
}

function newer(a: string, than: string): boolean {
  return (compareVersions(a, than) ?? 0) > 0;
}

/** The systems an item's platforms stand for. */
export function platformsOf(platforms: WhatsNewPlatforms): readonly WhatsNewPlatform[] {
  if (platforms === "all") return WHATS_NEW_PLATFORMS;
  if (platforms === "desktop") return WHATS_NEW_PLATFORMS.filter((p) => p !== "android");
  return [platforms];
}

/** Whether an item is for `platform`. */
export function appliesTo(
  entry: Pick<WhatsNewEntry<string>, "platforms">,
  platform: WhatsNewPlatform,
): boolean {
  return entry.platforms.some((p) => platformsOf(p).includes(platform));
}

/** A version's list with only `platform`'s items; `undefined` when none is for it. */
export function forPlatform<Id extends string>(
  block: WhatsNewBlock<Id>,
  platform: WhatsNewPlatform,
): WhatsNewBlock<Id> | undefined {
  const entries = block.entries.filter((e) => appliesTo(e, platform));
  return entries.length === 0 ? undefined : { version: block.version, entries };
}

/** A list's new features, then its fixes. */
export function featuresOf<Id extends string>(
  block: WhatsNewBlock<Id>,
): readonly WhatsNewEntry<Id>[] {
  return block.entries.filter((e) => e.kind === "feature");
}
export function fixesOf<Id extends string>(block: WhatsNewBlock<Id>): readonly WhatsNewEntry<Id>[] {
  return block.entries.filter((e) => e.kind === "fix");
}

function newestFirst<Id extends string>(blocks: readonly WhatsNewBlock<Id>[]): WhatsNewBlock<Id>[] {
  const sorted = [...blocks];
  sorted.sort((a, b) => compareVersions(b.version, a.version) ?? 0);
  return sorted;
}

export interface WhatsNewShown<Id extends string> {
  /** Newest first, `WHATS_NEW_MAX_VERSIONS` at most, each with this platform's items only. */
  blocks: WhatsNewBlock<Id>[];
  /** Versions with something new may lie before those listed: 完整更新说明 has them. */
  earlier: boolean;
}

/** What the automatic introduction shows on `platform` for `due`: the lists of the versions after
 *  `since` up to `running`, newest first, those without an item for this platform left out. No
 *  list at all: the version is marked as seen without showing anything (`silent`). */
export function dueBlocks<Id extends string>(
  manifests: readonly WhatsNewBlock<Id>[],
  due: WhatsNewDue,
  platform: WhatsNewPlatform,
): WhatsNewShown<Id> {
  const within = manifests.filter(
    (b) =>
      parseVersion(b.version) !== undefined &&
      newer(b.version, due.since) &&
      !newer(b.version, due.running),
  );
  const shown = newestFirst(within).flatMap((b) => forPlatform(b, platform) ?? []);
  // The app keeps the newest few lists: a jump from before the oldest may have passed others.
  const since = parseVersion(due.since);
  const oldest = manifests
    .map((b) => parseVersion(b.version))
    .reduce<Version | undefined>(
      (min, v) => (v === undefined || (min !== undefined && compare(min, v) <= 0) ? min : v),
      undefined,
    );
  const unbundled =
    since !== undefined &&
    oldest !== undefined &&
    compare([since[0], since[1], since[2] + 1], oldest) < 0;
  return {
    blocks: shown.slice(0, WHATS_NEW_MAX_VERSIONS),
    earlier: shown.length > 0 && (shown.length > WHATS_NEW_MAX_VERSIONS || unbundled),
  };
}

/** What 设置 › 关于与更新 › 新功能介绍 shows on `platform`: the newest `limit` lists that have
 *  something for it. The app carries the lists of its own version and the ones before it. */
export function recentBlocks<Id extends string>(
  manifests: readonly WhatsNewBlock<Id>[],
  platform: WhatsNewPlatform,
  limit = WHATS_NEW_RECENT_VERSIONS,
): WhatsNewBlock<Id>[] {
  return newestFirst(manifests.filter((b) => parseVersion(b.version) !== undefined))
    .flatMap((b) => forPlatform(b, platform) ?? [])
    .slice(0, limit);
}
