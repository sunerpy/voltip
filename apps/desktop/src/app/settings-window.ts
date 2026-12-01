import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { Backend } from "@voltip/shared";
import { useEffect, useState } from "react";

/** The event the shell sends an open settings window to show another group
 *  (`voltip_desktop_lib::settings_window::SECTION_EVENT`, docs/frontend.md §6.4). */
export const SETTINGS_SECTION_EVENT = "voltip://settings-section";

/** What 设置's own window asks of the window it runs in (docs/frontend.md §6.4). */
export interface SettingsWindowHost {
  /** Close this window. */
  close: () => void;
  /** Follow the shell's requests for another group; resolves to what stops following. */
  onSection: (handler: (section: string) => void) => Promise<() => void>;
}

/** The group a `voltip://settings-section` payload names. */
export function sectionOf(payload: unknown): string | undefined {
  if (typeof payload !== "object" || payload === null) return undefined;
  const section = (payload as { section?: unknown }).section;
  return typeof section === "string" ? section : undefined;
}

/** The Tauri window this page runs in; `null` outside one (the browser preview, tests), where
 *  `getCurrentWindow()` throws rather than returning a dead handle (`window.ts`). */
export function tauriSettingsWindowHost(): SettingsWindowHost | null {
  if (!isTauri()) return null;
  try {
    const current = getCurrentWindow();
    return {
      close: () => {
        void current.close().catch(() => undefined);
      },
      onSection: (handler) =>
        listen<unknown>(SETTINGS_SECTION_EVENT, (e) => {
          const section = sectionOf(e.payload);
          if (section !== undefined) handler(section);
        }),
    };
  } catch (_error) {
    return null;
  }
}

/** Whether 设置 opens in a window of its own here (`settings_window_supported`): on Windows and
 *  Linux. False until the shell answers, and where it cannot say: 设置 is the dialog then. */
export function useSettingsWindowSupported(backend: Backend): boolean {
  const [supported, setSupported] = useState(false);
  useEffect(() => {
    let alive = true;
    backend.settingsWindowSupported().then(
      (answer) => {
        if (alive) setSupported(answer);
      },
      () => {
        if (alive) setSupported(false);
      },
    );
    return () => {
      alive = false;
    };
  }, [backend]);
  return supported;
}
