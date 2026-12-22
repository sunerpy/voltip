import type { DictationStatus, EngineStatus, TFunction } from "@voltip/shared";

/** Where a take's text goes, or what a question is about, as the pill and the home page say it while
 *  it runs (docs/dictation.md §39.10): the app in front, the clipboard when nothing is pasted
 *  (`inject`; a recording recognised again is only copied), the selection of a question.
 *  `undefined` when nothing is known of it, for a question without a selection, whose answer stays
 *  on its card, and for a home take, whose words go to Home Assistant. */
export function takeTarget(
  dictation: Pick<DictationStatus, "kind" | "context" | "has_selection" | "retake">,
  inject: EngineStatus["inject"],
  t: TFunction,
): string | undefined {
  if (dictation.kind === "home") return undefined;
  if (dictation.kind === "ask")
    return dictation.has_selection === true ? t("ui.pill.aboutSelection") : undefined;
  if (inject !== "paste" || dictation.retake === true) return t("ui.pill.toClipboard");
  const app = dictation.context?.app;
  if (app === undefined) return undefined;
  return t("ui.pill.into", { app: app.name.length > 0 ? app.name : app.id });
}
