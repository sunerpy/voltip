// What a version's list of new features and fixes holds (docs/dictation.md §40): structure only.
// The words are in the dictionaries, under `whatsNew.entries.<id>` (`title`, and a one-sentence
// `body`), so that every language has them; an image is an id that each app maps to its own file.
import type { Messages } from "../i18n";
import type { SettingEntry } from "../settings-catalog";

/** An item of a version's list, by its key under `whatsNew.entries`. */
export type WhatsNewEntryId = Extract<keyof Messages["whatsNew"]["entries"], string>;

/** The systems a version's items are for. iOS joins once there is an iOS app. */
export const WHATS_NEW_PLATFORMS = ["windows", "macos", "linux", "android"] as const;
export type WhatsNewPlatform = (typeof WHATS_NEW_PLATFORMS)[number];

/** What an item names: one system, or `desktop` (every computer) or `all` (every system). */
export type WhatsNewPlatforms = WhatsNewPlatform | "desktop" | "all";

/** A new feature, or a fix: the fixes come after the features, on a page of their own. */
export type WhatsNewKind = "feature" | "fix";

/** The pages an item's 前往查看 can open in both apps, besides a setting. */
export const WHATS_NEW_PAGES = ["home", "history", "dictionary", "rules", "usage"] as const;
export type WhatsNewPage = (typeof WHATS_NEW_PAGES)[number];

/** Where 前往查看 leads: a setting of the catalogue (its row in view), or one of the pages. */
export type WhatsNewTarget = { setting: SettingEntry["id"] } | { page: WhatsNewPage };

export interface WhatsNewEntry<Id extends string = WhatsNewEntryId> {
  id: Id;
  kind: WhatsNewKind;
  platforms: readonly WhatsNewPlatforms[];
  /** The screenshot's id, which each app maps to its own file. */
  image?: string;
  goTo?: WhatsNewTarget;
}

/** One version's list. */
export interface WhatsNewBlock<Id extends string = WhatsNewEntryId> {
  version: string;
  entries: readonly WhatsNewEntry<Id>[];
}
