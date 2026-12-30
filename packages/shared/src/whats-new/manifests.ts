// The versions the app introduces (docs/dictation.md §40), newest first, five at most: an older
// one goes, with its dictionary keys, when a sixth comes. The first is the release being prepared:
// a change a user can see adds its items there, and release-please writes the version on the
// marked line when it opens the release pull request.
import type { WhatsNewBlock } from "./types";

export const WHATS_NEW_MANIFESTS: readonly WhatsNewBlock[] = [
  {
    version: "0.4.1", // x-release-please-version
    entries: [],
  },
];
