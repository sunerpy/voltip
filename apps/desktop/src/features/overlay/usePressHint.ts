import { type UiState, takeEndsOnPress } from "@voltip/shared";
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

/** Whether this take says how to end it: one that another press ends (`takeEndsOnPress`), for the
 *  first few of them on this computer. `shown`: the pill is on screen and has the room for it, so a
 *  take counts only when the user could read it. */
export function usePressHint(
  state: Pick<UiState, "dictation" | "settings">,
  shown: boolean,
): boolean {
  const { dictation } = state;
  const said = shown && takeEndsOnPress(state);
  const [seen, setSeen] = useState(() => ({
    count: readCount(),
    session: undefined as number | undefined,
  }));
  // State that follows other values, adjusted during render: each take counts once.
  if (said && seen.session !== dictation.session && seen.count < PRESS_HINTS + 1)
    setSeen({ count: seen.count + 1, session: dictation.session });
  useEffect(() => {
    if (seen.session === undefined) return;
    try {
      globalThis.localStorage.setItem(PRESS_HINT_STORAGE_KEY, String(seen.count));
    } catch {
      // Without storage the hint shows for the first takes after every start.
    }
  }, [seen]);
  return said && seen.count <= PRESS_HINTS;
}
