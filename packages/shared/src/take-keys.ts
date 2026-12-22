// The keys that start a take, a translation and a question as the home page shows them
// (docs/dictation.md §13, §39.4): only the ones that work now, never a key the system refused.
import type { TFunction } from "./i18n";
import type { HotkeyStatus, Settings, UiState } from "./schema";
import { soloKeyLabel } from "./settings-values";

/** The caps of a key or a chord, in the order they are pressed: `["右 Alt"]`,
 *  `["Ctrl", "Alt", "Space"]`. */
export type KeyCaps = readonly string[];

export interface TakeKeys {
  /** What starts a take: the lone key when it is watched, else the chord; absent when neither
   *  works. */
  talk?: KeyCaps;
  /** The lone key with the second key pressed while it is held, else the function's own chord. */
  translate?: KeyCaps;
  ask?: KeyCaps;
}

function chordCaps(chord: string): KeyCaps {
  return chord.split("+").filter((key) => key.length > 0);
}

/** Before the shell has reported nothing is known to be wrong with a key, so it is shown. */
export function takeKeys(
  state: Pick<UiState, "hotkey" | "identity"> & {
    settings: Pick<
      Settings,
      "hotkey" | "solo_key" | "translate_combo" | "ask_combo" | "translate_hotkey" | "ask_hotkey"
    >;
  },
  t: TFunction,
): TakeKeys {
  const { settings, hotkey: status, identity } = state;
  const lone =
    settings.solo_key !== null && status.solo_error === undefined && status.solo_loss === undefined
      ? soloKeyLabel(settings.solo_key, identity?.platform, t)
      : undefined;
  const talk =
    lone !== undefined ? [lone] : status.error === undefined ? chordCaps(settings.hotkey) : [];
  const other = (
    combo: Settings["translate_combo"],
    chord: Settings["translate_hotkey"],
    error: HotkeyStatus["translate_error"],
  ): KeyCaps | undefined => {
    if (lone !== undefined && combo != null && status.combos_error === undefined)
      return [lone, t(`settings.hotkey.modes.combo.${combo}`)];
    return chord != null && error === undefined ? chordCaps(chord) : undefined;
  };
  const translate = other(
    settings.translate_combo,
    settings.translate_hotkey,
    status.translate_error,
  );
  const ask = other(settings.ask_combo, settings.ask_hotkey, status.ask_error);
  return {
    ...(talk.length === 0 ? {} : { talk }),
    ...(translate === undefined ? {} : { translate }),
    ...(ask === undefined ? {} : { ask }),
  };
}
