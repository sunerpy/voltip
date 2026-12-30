import type { WhatsNewBlock } from "@voltip/shared";
import type { ReactNode } from "react";
import { type WhatsNewContent, WhatsNewContentProvider } from "../features/whats-new/content";

/** Lists of three versions as a test reads them: new features for every computer, one for Windows
 *  alone (this jsdom is Linux), one for the phone; fixes; a version with fixes alone. */
export const SAMPLE_WHATS_NEW: readonly WhatsNewBlock<string>[] = [
  {
    version: "0.4.3",
    entries: [
      {
        id: "rail",
        kind: "feature",
        platforms: ["desktop"],
        image: "rail",
        goTo: { page: "history" },
      },
      { id: "windows", kind: "feature", platforms: ["windows"] },
      { id: "phone", kind: "feature", platforms: ["android"] },
      {
        id: "setting",
        kind: "feature",
        platforms: ["all"],
        goTo: { setting: "auto_update" },
      },
      { id: "fixed", kind: "fix", platforms: ["all"] },
      { id: "phoneFix", kind: "fix", platforms: ["android"] },
    ],
  },
  {
    version: "0.4.2",
    entries: [
      { id: "older", kind: "feature", platforms: ["linux"] },
      { id: "olderFix", kind: "fix", platforms: ["desktop"] },
    ],
  },
  { version: "0.4.1", entries: [{ id: "onlyFix", kind: "fix", platforms: ["all"] }] },
];

/** `<id>` titled `标题 <id>`, its sentence `说明 <id>`; the screenshot `rail` is bundled. */
export function sampleContent(
  manifests: readonly WhatsNewBlock<string>[] = SAMPLE_WHATS_NEW,
): WhatsNewContent {
  return {
    manifests,
    text: (id) => ({ title: `标题 ${id}`, body: `说明 ${id}` }),
    image: (id) => (id === "rail" ? `/whats-new/${id}.webp` : undefined),
  };
}

/** `renderApp`'s `wrapper` with these lists in place of the bundled ones. */
export function withWhatsNew(content: WhatsNewContent = sampleContent()) {
  return function WithWhatsNew({ children }: { children: ReactNode }) {
    return <WhatsNewContentProvider value={content}>{children}</WhatsNewContentProvider>;
  };
}
