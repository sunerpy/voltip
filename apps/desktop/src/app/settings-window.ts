import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { type Backend, MESSAGES } from "@voltip/shared";
import { useEffect, useState } from "react";
import { platformFromUserAgent } from "./platform";
import { parseSettingsPlace, settingsPlacePath } from "./router";

/** The event the shell sends an open settings window to show another group
 *  (`voltip_desktop_lib::settings_window::SECTION_EVENT`, docs/frontend.md §4). */
export const SETTINGS_SECTION_EVENT = "voltip://settings-section";

// The commonly used [size in px, weight] pairs from the navigation and the general pane.
// WebView2 loads the font files once but still prepares each size and weight on first layout.
const SETTINGS_TEXT = [
  [14.5, 520],
  [14.5, 650],
  [13, 400],
  [13.5, 500],
  [15, 620],
  [17, 600],
  [13, 530],
  [12.5, 400],
  [19, 680],
  [11, 400],
  [24, 670],
] as const;

/** Resolve local fonts without reading settings. On Windows, lay out just the packaged
 *  title (both scripts) one size per task, so an open can interrupt the work. */
async function prepareFonts(windows: boolean, stop: AbortSignal) {
  if (!document.fonts?.load) return;
  const text = Object.values(MESSAGES)
    .flatMap(({ settings }) => [
      settings.windowTitle,
      ...Object.values(settings.group),
      settings.general.languageHelp,
      settings.themeHelp,
      ...(windows
        ? [settings.appearance.compact, settings.appearance.overlayStyle.layoutHelp.split]
        : []),
    ])
    .join(" ");
  await document.fonts.load('14.5px "Instrument Sans Variable", "Noto Sans SC Variable"', text);
  if (!windows || stop.aborted) return;

  const sample = document.createElement("span");
  sample.textContent = MESSAGES["zh-CN"].settings.windowTitle;
  sample.inert = true;
  sample.style.cssText = "position:fixed;visibility:hidden;white-space:nowrap;contain:layout paint";
  let index = 0;
  const measure = () => {
    const style = SETTINGS_TEXT[index++];
    if (!style || stop.aborted) return;
    sample.style.fontSize = `${style[0]}px`;
    sample.style.fontWeight = String(style[1]);
    try {
      document.body.append(sample);
      sample.getBoundingClientRect();
    } catch {
      // A closing document can no longer measure text. Opening never depends on this.
      return;
    } finally {
      sample.remove();
    }
    if (index < SETTINGS_TEXT.length) timer = window.setTimeout(measure, 0);
  };
  let timer = window.setTimeout(measure, 0);
  stop.addEventListener("abort", () => window.clearTimeout(timer), { once: true });
}

/** Load the bundle while idle, without mounting any page, registering state listeners or
 *  starting a device query. The first real request replaces this one-use URL, so a reload
 *  follows the usual settings route. A discarded document must never mount the main shell. */
export async function startPreparedSettings(backend: Backend): Promise<boolean> {
  if (!isTauri() || !window.location.hash.startsWith("#/settings-")) return true;
  const host = getCurrentWindow();
  if (host.label !== "settings") return true;
  // Resolving the absent macOS and Windows font families on each weight and size
  // dominates the first layout in WebKitGTK. Keep both bundled faces first.
  const platform = platformFromUserAgent(navigator.userAgent);
  if (platform === "linux") {
    document.documentElement.dataset.settingsPlatform = "linux";
  }
  if (!window.location.hash.startsWith("#/settings-start")) return true;
  try {
    const ticket = Number(/^#\/settings-start\/(\d+)$/.exec(window.location.hash)?.[1]);
    if (!Number.isSafeInteger(ticket) || ticket <= 0) throw new Error("settings_window_ticket");
    const requested = backend.settingsWindowStart(ticket);
    // Font loading is optional, even when a WebView throws before returning a promise.
    const stop = new AbortController();
    void prepareFonts(platform === "windows", stop.signal).catch(() => undefined);
    const place = await requested.finally(() => stop.abort());
    const parsed = parseSettingsPlace(place);
    if (!parsed || settingsPlacePath(parsed) !== place) throw new Error("settings_window_place");
    window.history.replaceState(null, "", `#/settings-window/${place}`);
    return true;
  } catch {
    // The window was discarded, or its startup call failed. Leave the next open to
    // the normal on-demand path instead of keeping a blank window under this label.
    await host.close().catch(() => undefined);
    return false;
  }
}

/** What 设置's own window asks of the window it runs in (docs/frontend.md §4). */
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
