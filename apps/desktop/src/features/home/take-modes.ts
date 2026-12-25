import type { TakeKeys, TakeKind } from "@voltip/shared";

/** What a take can be for that has a key and a colour of its own. */
export type TakeMode = keyof TakeKeys;
export const TAKE_MODES: readonly TakeMode[] = ["talk", "translate", "ask"];

export const MODE_TEXT: Readonly<Record<TakeMode, string>> = {
  talk: "text-fn-talk-text",
  translate: "text-fn-translate-text",
  ask: "text-fn-ask-text",
};
/** A lamp in the mode's colour. */
export const MODE_LAMP: Readonly<Record<TakeMode, string>> = {
  talk: "bg-fn-talk!",
  translate: "bg-fn-translate!",
  ask: "bg-fn-ask!",
};

/** The colour of the polish, while a dictation is polished. */
export const POLISH_TEXT = "text-fn-polish-text";
export const POLISH_LAMP = "bg-fn-polish!";

/** The mode of a take of this kind. A voice edit is a question that only changes the selected text: it
 *  has the question's card and colour, and a name of its own (`takeKindLabel`). A home command has
 *  none. */
export function takeMode(kind: TakeKind): TakeMode | undefined {
  switch (kind) {
    case "dictation":
      return "talk";
    case "edit":
      return "ask";
    case "home":
      return undefined;
    default:
      return kind;
  }
}
