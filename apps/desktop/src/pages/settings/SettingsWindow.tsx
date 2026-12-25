import { useBackend, useT } from "@voltip/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  type Route,
  RedirectingRouter,
  type SettingsPlace,
  parseSettingsPlace,
  useRouter,
} from "../../app/router";
import type { SettingsWindowHost } from "../../app/settings-window";
import { ShellOverlays } from "../../shell/ShellOverlays";
import { SettingsPanel } from "./SettingsDialog";

/** 设置 in a window of its own (`#/settings-window/<place>`, docs/frontend.md §4; Windows and
 *  Linux). User 2026-12-02: 「让设置框可以拖拽移动，不能再与主窗口一起移动。」 The window drags by its
 *  title row and header, the main window stays where it is and stays usable. The groups switch in
 *  this window; a page of the main window (反馈, the setup guide, 语音模型, 词典) is handed
 *  over to it, and this window closes, as the dialog gave way to it. Once its state has painted and
 *  it listens for the shell's requests for another place (`host.onSection`), it says so
 *  (`settings_window_ready`): the shell shows the window and answers the group asked for meanwhile.
 *  Its title (the system's window list) follows the UI language. It draws its own confirmations,
 *  update dialog and messages. */
export function SettingsWindow({
  place,
  host,
}: {
  place: SettingsPlace;
  /** The window it runs in; `null` in the browser preview, where 关闭 goes to the home page. */
  host: SettingsWindowHost | null;
}) {
  const { backend, state } = useBackend();
  const { navigate } = useRouter();
  const t = useT();
  const loaded = state !== undefined;
  // Without a window to listen to (the browser preview) there is nothing to wait for.
  const [listening, setListening] = useState(host === null);
  const told = useRef(false);
  const [requests, setRequests] = useState(0);
  const show = useCallback(
    ({ section, page, anchor }: SettingsPlace) => {
      navigate(
        {
          name: "settings_window",
          section,
          ...(page === undefined ? {} : { page }),
          ...(anchor === undefined ? {} : { anchor }),
        },
        { replace: true },
      );
    },
    [navigate],
  );
  /** A place the shell asks for, as `settingsPlacePath` writes it. */
  const answer = useCallback(
    (asked: string) => {
      const next = parseSettingsPlace(asked);
      // A group there is not leaves the window where it is.
      if (next === undefined) return;
      setRequests((n) => n + 1);
      show(next);
    },
    [show],
  );
  const close = useCallback(() => {
    if (host === null) navigate({ name: "home" });
    else host.close();
  }, [host, navigate]);

  useEffect(() => {
    document.title = t("settings.windowTitle");
  }, [t]);

  useEffect(() => {
    if (!loaded || !listening || told.current) return;
    told.current = true;
    backend.settingsWindowReady().then(
      (asked) => {
        if (asked !== null) answer(asked);
      },
      () => undefined,
    );
  }, [loaded, listening, backend, answer]);

  useEffect(() => {
    if (host === null) return undefined;
    let alive = true;
    let stop: (() => void) | undefined;
    host
      .onSection((requested) => {
        if (alive) answer(requested);
      })
      .then(
        (unlisten) => {
          if (alive) {
            stop = unlisten;
            setListening(true);
          } else unlisten();
        },
        () => {
          // No requests will come; the window still shows.
          if (alive) setListening(true);
        },
      );
    return () => {
      alive = false;
      try {
        stop?.();
      } catch {
        // A partial host may reject the unlisten; the listener dies with the webview anyway.
      }
    };
  }, [host, answer]);

  const redirect = useCallback(
    (route: Route, path: string) => {
      if (route.name === "settings" || route.name === "settings_window") {
        show(route);
        return true;
      }
      void backend.openInMain(path).catch(() => undefined);
      close();
      return true;
    },
    [backend, close, show],
  );

  return (
    <div className="flex h-full min-h-0 text-fg" data-testid="settings-window">
      <RedirectingRouter redirect={redirect}>
        <SettingsPanel place={place} request={requests} frame="window" onClose={close} />
      </RedirectingRouter>
      <ShellOverlays />
    </div>
  );
}
