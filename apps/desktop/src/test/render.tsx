import {
  type MockBackend as SharedMockBackend,
  type MockBackendOptions,
  sampleDevices,
} from "@voltip/shared/mock";
import { MockBackend } from "./mock";
import { render } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { App } from "../App";
import type { SettingsWindowHost } from "../app/settings-window";
import type { TrayRequestSource } from "../app/tray-requests";
import type { SeenWindow } from "../app/window-seen";

export interface RenderAppOptions {
  path?: string;
  backend?: SharedMockBackend;
  mock?: MockBackendOptions;
  /** What `settings.locale = "system"` resolves against; a Chinese OS unless a test says otherwise
   *  (jsdom's own `navigator.language` is `en-US`). */
  systemLanguage?: string;
  /** Stands in for the shell's tray events. */
  traySource?: TrayRequestSource;
  /** Stands in for the window 设置's own window runs in (`/settings-window/:section`). */
  settingsWindowHost?: SettingsWindowHost | null;
  /** Stands in for the main window as the system sees it (shown, minimized, focused). */
  windowSeen?: () => SeenWindow | null;
  /** What stands around the app, as `main.tsx`'s `StrictMode` does. */
  wrapper?: ComponentType<{ children: ReactNode }>;
}

/** Mounts the whole desktop app on a memory route with an in-memory core. */
export function renderApp({
  path = "/",
  backend,
  mock,
  systemLanguage = "zh-CN",
  traySource,
  settingsWindowHost,
  windowSeen,
  wrapper,
}: RenderAppOptions = {}) {
  const core =
    backend ??
    new MockBackend({
      devices: sampleDevices(1_758_700_000),
      now: () => 1_758_700_000_000,
      ...mock,
    });
  const view = render(
    <App
      backend={core}
      initialPath={path}
      systemLanguage={systemLanguage}
      traySource={traySource}
      settingsWindowHost={settingsWindowHost}
      windowSeen={windowSeen}
    />,
    wrapper === undefined ? {} : { wrapper },
  );
  return { ...view, backend: core };
}

export async function flushPromises(): Promise<void> {
  await new Promise((r) => {
    setTimeout(r, 0);
  });
}
