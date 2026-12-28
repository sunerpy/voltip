// The keys that start a take, a translation and a question, and the one that ends a take, as the
// home page and the pill show them (docs/dictation.md §13, §39.4): only the ones that work now,
// never a key the system refused.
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
  /** The same for the translation of the selected text (docs/dictation.md §39.11). */
  translateSelection?: KeyCaps;
}

function chordCaps(chord: string): KeyCaps {
  return chord.split("+").filter((key) => key.length > 0);
}

type KeyState = Pick<UiState, "hotkey" | "identity"> & {
  settings: Pick<
    Settings,
    | "hotkey"
    | "solo_key"
    | "translate_combo"
    | "ask_combo"
    | "translate_selection_combo"
    | "translate_hotkey"
    | "ask_hotkey"
    | "translate_selection_hotkey"
  >;
};

function chordKeys({ settings, hotkey }: KeyState): KeyCaps {
  return hotkey.error === undefined ? chordCaps(settings.hotkey) : [];
}

/** The lone key a take is started with, by its name; absent while it is off or not watched. */
export function loneTalkKey({ settings, hotkey, identity }: KeyState, t: TFunction) {
  return settings.solo_key !== null &&
    hotkey.solo_error === undefined &&
    hotkey.solo_loss === undefined
    ? soloKeyLabel(settings.solo_key, identity?.platform, t)
    : undefined;
}

/** Before the shell has reported nothing is known to be wrong with a key, so it is shown. */
export function takeKeys(state: KeyState, t: TFunction): TakeKeys {
  const { settings, hotkey: status } = state;
  const lone = loneTalkKey(state, t);
  const talk = lone !== undefined ? [lone] : chordKeys(state);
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
  const translateSelection = other(
    settings.translate_selection_combo,
    settings.translate_selection_hotkey,
    status.translate_selection_error,
  );
  return {
    ...(talk.length === 0 ? {} : { talk }),
    ...(translate === undefined ? {} : { translate }),
    ...(ask === undefined ? {} : { ask }),
    ...(translateSelection === undefined ? {} : { translateSelection }),
  };
}

/** The keys that are set and do not work now: the lone key while the system does not let it be heard
 *  (a Mac before its permission) with the second keys that join it, and a chord the system refused.
 *  A page names one beside the reason, never as a key that works. */
export interface SilentKeys {
  lone?: KeyCaps;
  chord?: KeyCaps;
  /** Only where nothing else starts it. */
  translate?: KeyCaps;
  ask?: KeyCaps;
  translateSelection?: KeyCaps;
}

export function silentKeys(state: KeyState, t: TFunction): SilentKeys {
  const { settings, hotkey: status, identity } = state;
  const works = takeKeys(state, t);
  const lone =
    settings.solo_key === null ? undefined : soloKeyLabel(settings.solo_key, identity?.platform, t);
  const other = (
    working: KeyCaps | undefined,
    combo: Settings["translate_combo"],
    chord: Settings["translate_hotkey"],
  ): KeyCaps | undefined => {
    if (working !== undefined) return undefined;
    if (lone !== undefined && combo != null)
      return [lone, t(`settings.hotkey.modes.combo.${combo}`)];
    return chord == null ? undefined : chordCaps(chord);
  };
  const translate = other(works.translate, settings.translate_combo, settings.translate_hotkey);
  const ask = other(works.ask, settings.ask_combo, settings.ask_hotkey);
  const translateSelection = other(
    works.translateSelection,
    settings.translate_selection_combo,
    settings.translate_selection_hotkey,
  );
  return {
    ...(lone === undefined || loneTalkKey(state, t) !== undefined ? {} : { lone: [lone] }),
    ...(status.error === undefined ? {} : { chord: chordCaps(settings.hotkey) }),
    ...(translate === undefined ? {} : { translate }),
    ...(ask === undefined ? {} : { ask }),
    ...(translateSelection === undefined ? {} : { translateSelection }),
  };
}

/** The chord that starts a home take (docs/dictation.md §36), as the settings write it; absent when
 *  none is set or the system refused it. */
export function homeKey(
  state: Pick<UiState, "hotkey"> & { settings: Pick<Settings, "home_hotkey"> },
): string | undefined {
  const { settings, hotkey } = state;
  return settings.home_hotkey != null && hotkey.home_error === undefined
    ? settings.home_hotkey
    : undefined;
}

/** The chord that starts a take too, where the lone key is the one named first (`takeKeys`). */
export function otherTalkKeys(state: KeyState, t: TFunction): KeyCaps | undefined {
  const chord = chordKeys(state);
  return loneTalkKey(state, t) !== undefined && chord.length > 0 ? chord : undefined;
}

type TakeState = Pick<UiState, "dictation"> & { settings: Pick<Settings, "activation"> };

/** Whether the take that records goes on after its key was let go, so that another press ends it
 *  (docs/dictation.md §13). A take from a phone ends on the phone. */
export function takeEndsOnPress({ dictation, settings }: TakeState): boolean {
  const { phase, remote } = dictation;
  return (
    phase.phase === "listening" &&
    remote === undefined &&
    (phase.locked || settings.activation === "toggle")
  );
}

/** The key whose press ends the take that records: the key that starts a take ends every one
 *  (docs/dictation.md §39.4), whatever the take is for. Absent when no press ends it, or no key
 *  works. */
export function stopKeys(state: KeyState & TakeState, t: TFunction): KeyCaps | undefined {
  return takeEndsOnPress(state) ? takeKeys(state, t).talk : undefined;
}

/** Whether Esc gives up a running take whichever window is in front (docs/dictation.md §13): the
 *  pages name the key only then. Until the shell says that it has it, it has not. */
export function cancelKeyWorks(hotkey: Pick<HotkeyStatus, "cancel_key_active">): boolean {
  return hotkey.cancel_key_active === true;
}
