// What the new-features dialog shows on the phone (docs/dictation.md §40): the bundled lists of
// `@voltip/shared` with Android's items, their words from the dictionaries, and the phone's own
// screenshots, mapped from the lists' image ids (`images.ts`). Tests hand in lists of their own.
import {
  type TFunction,
  WHATS_NEW_MANIFESTS,
  type WhatsNewBlock,
  type WhatsNewEntryId,
  type WhatsNewPlatform,
} from "@voltip/shared";
import { createContext, useContext } from "react";
import type { ImageSourcePropType } from "react-native";

import { WHATS_NEW_IMAGES } from "./images";

/** The items the phone shows. */
export const PHONE_PLATFORM: WhatsNewPlatform = "android";

/** The bundled screenshot of an image id, or `undefined` when there is none. */
export function bundledImage(id: string): ImageSourcePropType | undefined {
  return Object.hasOwn(WHATS_NEW_IMAGES, id) ? WHATS_NEW_IMAGES[id] : undefined;
}

export interface WhatsNewContent<Id extends string = string> {
  /** The versions' lists, as `WHATS_NEW_MANIFESTS` has them. */
  manifests: readonly WhatsNewBlock<Id>[];
  /** An item's title and its one sentence. */
  text(id: Id, t: TFunction): { title: string; body: string };
  /** A screenshot by its id; `undefined` when there is none. */
  image(id: string): ImageSourcePropType | undefined;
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
