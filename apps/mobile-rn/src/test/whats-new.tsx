// Lists of new features as the phone's tests read them (docs/dictation.md §40), in place of the
// bundled ones (`renderApp`'s `wrapper`).
import type { HistoryEntry, WhatsNewBlock } from "@voltip/shared";
import type { ReactNode } from "react";

import { type WhatsNewContent, WhatsNewContentProvider } from "../features/whats-new/content";

/** Three versions: new features for the phone and for the computers, one for every system with a
 *  setting to go to; fixes; a version with fixes alone. */
export const SAMPLE_WHATS_NEW: readonly WhatsNewBlock<string>[] = [
  {
    version: "0.4.3",
    entries: [
      {
        id: "phone",
        kind: "feature",
        platforms: ["android"],
        image: "phone",
        goTo: { page: "history" },
      },
      { id: "desktop", kind: "feature", platforms: ["desktop"] },
      {
        id: "setting",
        kind: "feature",
        platforms: ["all"],
        goTo: { setting: "auto_update" },
      },
      { id: "fixed", kind: "fix", platforms: ["all"] },
      { id: "desktopFix", kind: "fix", platforms: ["desktop"] },
    ],
  },
  {
    version: "0.4.2",
    entries: [
      { id: "older", kind: "feature", platforms: ["android"], goTo: { page: "dictionary" } },
      { id: "olderFix", kind: "fix", platforms: ["android"] },
    ],
  },
  { version: "0.4.1", entries: [{ id: "onlyFix", kind: "fix", platforms: ["all"] }] },
];

/** `<id>` titled `标题 <id>`, its sentence `说明 <id>`; the screenshot `phone` is bundled. */
export function sampleContent(
  manifests: readonly WhatsNewBlock<string>[] = SAMPLE_WHATS_NEW,
): WhatsNewContent {
  return {
    manifests,
    text: (id) => ({ title: `标题 ${id}`, body: `说明 ${id}` }),
    image: (id) =>
      id === "phone" ? { uri: `whats-new/${id}.webp`, width: 540, height: 960 } : undefined,
  };
}

/** `renderApp`'s `wrapper` with these lists in place of the bundled ones. */
export function withWhatsNew(content: WhatsNewContent = sampleContent()) {
  return function WithWhatsNew({ children }: { children: ReactNode }) {
    return <WhatsNewContentProvider value={content}>{children}</WhatsNewContentProvider>;
  };
}

/** Something recognised before this start: the phone is not new to the user, and the prompts may
 *  come. */
export const USED: HistoryEntry = {
  id: "00000000-0000-4000-8000-000000000001",
  at_ms: 1_758_700_000_000,
  raw_text: "你好",
  text: "你好。",
  refined: true,
  asr_model: "Qwen3-ASR",
  duration_ms: 2_000,
  asr_ms: 300,
  outcome: { kind: "clipboard", reason: "phone" },
  starred: false,
  mode: "whole_take",
  kind: "dictation",
};
