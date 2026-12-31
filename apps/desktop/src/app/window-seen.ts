import { isTauri } from "@tauri-apps/api/core";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useState } from "react";
import { unsubscribeQuietly } from "./window";

/** The shell closed its main window into the tray, or opened it
 *  (`voltip_desktop_lib::main_window::SEEN_EVENT`). */
export const SEEN_EVENT = "voltip://window-seen";

/** What a page asks its window to know whether anybody can see it. */
export interface SeenWindow {
  isVisible: () => Promise<boolean>;
  isMinimized: () => Promise<boolean>;
  /** Whether keyboard input goes to it: the window the user is working in. */
  isFocused: () => Promise<boolean>;
  /** Hear of the window being closed or opened, and of its focus and size: one that is minimized or
   *  brought back changes these. Closed while another one is in front, it changes neither. */
  onChanged: (handler: () => void) => Promise<UnlistenFn>;
}

/** The current Tauri window; `null` in a browser (`createWindowControls` has the reason). */
export function currentSeenWindow(): SeenWindow | null {
  if (!isTauri()) return null;
  try {
    const appWindow = getCurrentWindow();
    return {
      isVisible: () => appWindow.isVisible(),
      isMinimized: () => appWindow.isMinimized(),
      isFocused: () => appWindow.isFocused(),
      onChanged: async (handler) => {
        const off = await Promise.all([
          appWindow.onFocusChanged(() => {
            handler();
          }),
          appWindow.onResized(() => {
            handler();
          }),
          appWindow.listen(SEEN_EVENT, () => {
            handler();
          }),
        ]);
        return () => {
          for (const unlisten of off) unsubscribeQuietly(unlisten);
        };
      },
    };
  } catch (_error) {
    return null;
  }
}

/**
 * Marks the document with `data-unseen` while its window is in the tray or minimized; what moves
 * without end stops there (`tokens.css`). `document.visibilityState` does not tell: WebView2 calls
 * the page of a hidden window visible, and goes on drawing it. A window that cannot be asked counts
 * as seen.
 *
 * Returns whether the window is in front of the user: shown, not minimized, and focused. What comes
 * unasked (docs/dictation.md §40) waits for that. A window that cannot say counts as in front, as it
 * does in a browser.
 */
export function useWindowSeen(factory: () => SeenWindow | null = currentSeenWindow): boolean {
  const [front, setFront] = useState(true);
  useEffect(() => {
    const seen = factory();
    if (seen === null) return undefined;
    let unlisten: UnlistenFn | undefined;
    let disposed = false;
    let asked = 0;
    const root = document.documentElement;

    const sync = async () => {
      asked += 1;
      const turn = asked;
      const [[visible, minimized], focused] = await Promise.all([
        Promise.all([seen.isVisible(), seen.isMinimized()]).catch(() => [true, false] as const),
        seen.isFocused().catch(() => true),
      ]);
      // Only the newest question counts: the window may have changed since an older one.
      if (disposed || turn !== asked) return;
      root.toggleAttribute("data-unseen", !visible || minimized);
      setFront(visible && !minimized && focused);
    };
    void sync();

    seen
      .onChanged(() => {
        void sync();
      })
      .then((fn) => {
        if (disposed) unsubscribeQuietly(fn);
        else unlisten = fn;
      })
      .catch(() => undefined);

    return () => {
      disposed = true;
      root.removeAttribute("data-unseen");
      if (unlisten !== undefined) unsubscribeQuietly(unlisten);
    };
  }, [factory]);
  return front;
}
