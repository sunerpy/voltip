import { type TFunction, type UiState, soloKeyLabel } from "@voltip/shared";
import { useEffect, useState } from "react";

/** How many takes that a single press started say how to end them. */
export const PRESS_HINTS = 5;
/** Where this computer keeps how many there were. */
export const PRESS_HINT_STORAGE_KEY = "voltip.overlay.press-hints";

function readCount(): number {
  try {
    const count = Number(globalThis.localStorage.getItem(PRESS_HINT_STORAGE_KEY));
    return Number.isInteger(count) && count > 0 ? count : 0;
  } catch {
    return 0;
  }
}

/** The caps of the key that ends any take (docs/dictation.md §39.4): the lone key while it is
 *  watched, else the chord; `undefined` when neither works. */
export function stopKeyCaps(
  state: Pick<UiState, "hotkey" | "identity"> & {
    settings: Pick<UiState["settings"], "hotkey" | "solo_key">;
  },
  t: TFunction,
): readonly string[] | undefined {
  const { settings, hotkey: status } = state;
  if (
    settings.solo_key !== null &&
    status.solo_error === undefined &&
    status.solo_loss === undefined
  )
    return [soloKeyLabel(settings.solo_key, state.identity?.platform, t)];
  return status.error === undefined ? settings.hotkey.split("+") : undefined;
}

/** Whether this take says how to end it: a take that goes on after its key was let go
 *  (docs/dictation.md §13), for the first few of them on this computer. */
export function usePressHint(state: Pick<UiState, "dictation" | "settings">): boolean {
  const { dictation, settings } = state;
  const phase = dictation.phase;
  const pressed =
    phase.phase === "listening" &&
    dictation.remote === undefined &&
    (phase.locked || settings.activation === "toggle");
  const [seen, setSeen] = useState(() => ({
    count: readCount(),
    session: undefined as number | undefined,
  }));
  // State that follows other values, adjusted during render: each take counts once.
  if (pressed && seen.session !== dictation.session && seen.count < PRESS_HINTS + 1)
    setSeen({ count: seen.count + 1, session: dictation.session });
  useEffect(() => {
    if (seen.session === undefined) return;
    try {
      globalThis.localStorage.setItem(PRESS_HINT_STORAGE_KEY, String(seen.count));
    } catch {
      // Without storage the hint shows for the first takes after every start.
    }
  }, [seen]);
  return pressed && seen.count <= PRESS_HINTS;
}
