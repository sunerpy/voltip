import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useRef } from "react";

/** Event the desktop shell sends the main window for a tray menu entry the webview finishes
 *  (`voltip_desktop_lib::platform::tray::TRAY_EVENT`), for the result card's 打开历史
 *  (`open_history`, docs/dictation.md §28) and for the learn notice's 查看 (`open_suggestions`,
 *  §35); the shell has already shown the window. */
export const TRAY_EVENT = "voltip://tray";

/** A tray entry, or `{ navigate }`: a page of the main window that 设置's own window handed over
 *  (`main_window_navigate`, docs/frontend.md §4). */
export type TrayRequest =
  | "settings"
  | "update"
  | "feedback"
  | "history"
  | "suggestions"
  | "privacy"
  | { navigate: string };

export function trayRequestOf(payload: unknown): TrayRequest | undefined {
  if (typeof payload !== "object" || payload === null) return undefined;
  const { action, path } = payload as { action?: unknown; path?: unknown };
  if (action === "navigate")
    return typeof path === "string" && path.startsWith("/") ? { navigate: path } : undefined;
  return action === "settings" ||
    action === "update" ||
    action === "feedback" ||
    action === "history" ||
    action === "suggestions" ||
    action === "privacy"
    ? action
    : undefined;
}

export interface TrayRequestSource {
  available: () => boolean;
  listen: (handler: (payload: unknown) => void) => Promise<() => void>;
}

const tauriSource: TrayRequestSource = {
  available: () => isTauri(),
  listen: (handler) => listen<unknown>(TRAY_EVENT, (e) => handler(e.payload)),
};

/** Run `handle` for every tray request while mounted. Outside Tauri (browser preview, tests
 *  without a source) nothing is subscribed. The latest `handle` is used without resubscribing. */
export function useTrayRequests(
  handle: (request: TrayRequest) => void,
  source: TrayRequestSource = tauriSource,
): void {
  const latest = useRef(handle);
  useEffect(() => {
    latest.current = handle;
  }, [handle]);
  useEffect(() => {
    if (!source.available()) return undefined;
    let alive = true;
    let stop: (() => void) | undefined;
    source
      .listen((payload) => {
        const request = trayRequestOf(payload);
        if (alive && request !== undefined) latest.current(request);
      })
      .then((unlisten) => {
        if (alive) stop = unlisten;
        else unlisten();
      })
      .catch(() => undefined);
    return () => {
      alive = false;
      try {
        stop?.();
      } catch {
        // A partial host may reject the unlisten; the listener dies with the webview anyway.
      }
    };
  }, [source]);
}
