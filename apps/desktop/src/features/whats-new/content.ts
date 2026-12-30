// What the new-features dialog shows (docs/dictation.md §40): the bundled lists of
// `@voltip/shared`, their words from the dictionaries, and their screenshots, which this app maps
// from the lists' image ids to its own files. Tests hand in lists of their own.
import {
  type Locale,
  type Platform,
  type TFunction,
  WHATS_NEW_MANIFESTS,
  type WhatsNewBlock,
  type WhatsNewEntryId,
  type WhatsNewPlatform,
  localeFormat,
} from "@voltip/shared";
import { createContext, useContext } from "react";
import { resolvePlatform } from "../../app/platform";

/** The screenshots, by file: `images/<id>-<zh|en>.webp`, the interface in Chinese or in English,
 *  bundled with the app (its CSP loads no image from elsewhere). */
const IMAGES = import.meta.glob<string>("./images/*.webp", {
  eager: true,
  query: "?url",
  import: "default",
});

/** The bundled screenshot of an image id in the interface's language (Chinese for both Chinese
 *  interfaces, as the website has it), or `undefined` when there is none. */
export function bundledImage(id: string, locale: Locale): string | undefined {
  return IMAGES[`./images/${id}-${localeFormat(locale).guide}.webp`];
}

export interface WhatsNewContent<Id extends string = string> {
  /** The versions' lists, as `WHATS_NEW_MANIFESTS` has them. */
  manifests: readonly WhatsNewBlock<Id>[];
  /** An item's title and its one sentence. */
  text(id: Id, t: TFunction): { title: string; body: string };
  /** The address of a screenshot, by its id, in the interface's language; `undefined` when there
   *  is none. */
  image(id: string, locale: Locale): string | undefined;
}

/** What the app carries. */
export const BUNDLED_WHATS_NEW: WhatsNewContent<WhatsNewEntryId> = {
  manifests: WHATS_NEW_MANIFESTS,
  // `id` is a key of `whatsNew.entries`: of no type while the coming release's list is empty.
  text: (id, t) => ({
    // oxlint-disable-next-line typescript/restrict-template-expressions -- a key of the dictionary
    title: t(`whatsNew.entries.${id}.title`),
    // oxlint-disable-next-line typescript/restrict-template-expressions -- a key of the dictionary
    body: t(`whatsNew.entries.${id}.body`),
  }),
  image: bundledImage,
};

const WhatsNewContext = createContext<WhatsNewContent>(BUNDLED_WHATS_NEW);

/** Stands in for the bundled lists below it. */
export const WhatsNewContentProvider = WhatsNewContext.Provider;

export function useWhatsNewContent(): WhatsNewContent {
  return useContext(WhatsNewContext);
}

/** The system whose items this computer shows: the one the webview names, or the core's; one it
 *  cannot name reads Windows' list, the most common one. */
export function whatsNewPlatform(identity: Platform | undefined): WhatsNewPlatform {
  const platform = resolvePlatform(identity);
  return platform === "unknown" ? "windows" : platform;
}
