// The versions the app introduces (docs/dictation.md §40), newest first, five at most: an older
// one goes, with its dictionary keys, when a sixth comes. The first is the release being prepared:
// a change a user can see adds its items there, and release-please writes the version on the
// marked line when it opens the release pull request. After that release, the next change that adds
// an item opens a new list above it and moves the marker there
// (`.github/scripts/check-whats-new.mjs` says so on a pull request that forgets).
import type { WhatsNewBlock } from "./types";

export const WHATS_NEW_MANIFESTS: readonly WhatsNewBlock[] = [
  {
    version: "0.4.1", // x-release-please-version
    entries: [
      {
        id: "whatsNew",
        kind: "feature",
        platforms: ["desktop"],
        image: "whats-new",
        goTo: { setting: "whats_new" },
      },
      {
        id: "wechatAccount",
        kind: "feature",
        platforms: ["desktop"],
        image: "wechat-account",
        goTo: { setting: "wechat_account" },
      },
      {
        id: "supportVoltip",
        kind: "feature",
        platforms: ["desktop"],
        image: "support-voltip",
        goTo: { setting: "support_star" },
      },
      {
        id: "phoneWhatsNew",
        kind: "feature",
        platforms: ["android"],
        goTo: { setting: "whats_new" },
      },
      {
        id: "phoneWechatAccount",
        kind: "feature",
        platforms: ["android"],
        goTo: { setting: "wechat_account" },
      },
      {
        id: "phoneSupportVoltip",
        kind: "feature",
        platforms: ["android"],
        goTo: { setting: "support_star" },
      },
    ],
  },
];
