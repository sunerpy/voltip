// The keys and the languages of a translation and a question as the settings page edits them
// (docs/dictation.md §39.2, §39.4). The core checks both as a whole, so a change to one part sends
// all of it.
import { OUTPUT_LANGUAGE_CODES } from "./engine-drafts";
import { MAX_TRANSLATE_TARGETS, type SetModeKeysArgs, type Settings } from "./schema";

/** The keys in force, as `settings_set_mode_keys` takes them. */
export function modeKeysOf(
  settings: Pick<
    Settings,
    | "translate_combo"
    | "ask_combo"
    | "translate_selection_combo"
    | "translate_hotkey"
    | "ask_hotkey"
    | "translate_selection_hotkey"
  >,
): SetModeKeysArgs {
  return {
    translateCombo: settings.translate_combo ?? null,
    askCombo: settings.ask_combo ?? null,
    translateSelectionCombo: settings.translate_selection_combo ?? null,
    translateHotkey: settings.translate_hotkey ?? null,
    askHotkey: settings.ask_hotkey ?? null,
    translateSelectionHotkey: settings.translate_selection_hotkey ?? null,
  };
}

/** The languages that can still be added to the ones translated into: those of the choices the
 *  list does not have, none once it is full. */
export function addableTargets(targets: readonly string[]): string[] {
  if (targets.length >= MAX_TRANSLATE_TARGETS) return [];
  return OUTPUT_LANGUAGE_CODES.filter((code) => !targets.includes(code));
}

/** The list without `code`, and the language in use after that: the first one left when it was
 *  `code`. The last language stays, a translation needs one. */
export function withoutTarget(
  targets: readonly string[],
  current: string,
  code: string,
): { targets: string[]; current: string } {
  const left = targets.filter((target) => target !== code);
  const [first] = left;
  if (first === undefined) return { targets: [...targets], current };
  return { targets: left, current: current === code ? first : current };
}
