import { formatCount } from "@voltip/shared";
import {
  Button,
  CommandPalette,
  isThemeId,
  type ThemeChoice,
  ThemeSwitch,
  TitleBar,
  useBackend,
  useI18n,
  useRelayRecheck,
  useUiState,
} from "@voltip/ui";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { useAppearance, useSurfaceAppearance } from "../app/appearance";
import { buildCommands, historyCommands, settingCommands } from "../app/commands";
import { SETTINGS_ROUTE, useRouter } from "../app/router";
import { useSetupGuide } from "../app/setup-guide";
import { copyWithToast, useShell } from "../app/shell-context";
import { type TrayRequest, type TrayRequestSource, useTrayRequests } from "../app/tray-requests";
import { useWindowChrome } from "../app/window";
import { type SeenWindow, currentSeenWindow, useWindowSeen } from "../app/window-seen";
import { microphoneReadoutValue, useMicrophoneReadout } from "../features/audio/mic-store";
import { useDictation } from "../features/dictation/useDictation";
import { useMcpWriteToasts } from "../features/mcp/useMcpWriteToasts";
import { UpdateBadge } from "../features/update/UpdateEntry";
import { useUpdateAction } from "../features/update/useUpdateAction";
import { errorText } from "../features/vocabulary/vocabulary";
import { pageMeta } from "./page-meta";
import { AutoPrompts } from "./AutoPrompts";
import { GuideBrand, LanguageMenu } from "./GuideBar";
import { PolishToggle } from "./PolishToggle";
import { QuickSwitches } from "./QuickSwitches";
import { ShellOverlays } from "./ShellOverlays";
import { RevealSidebarButton, ShellSidebar } from "./ShellSidebar";
import { narrowWindowWidth, useNarrowWindow, useSidebarLayout } from "./sidebar-layout";
import { PAGE_SCROLL } from "./page-margins";

/** Keep the page a direct child of its scroll area, even under a dialog. History measures
 *  its two columns against this area, and the home page fits as many rows as it holds. */
export function PageArea({
  children,
  pageName,
  covered = false,
}: {
  children: ReactNode;
  pageName?: string;
  covered?: boolean;
}) {
  const area = useRef<HTMLElement>(null);
  const previous = useRef(pageName);
  // Dialogs keep the underlying page name. A link within a page positions its own target.
  useLayoutEffect(() => {
    if (previous.current === pageName) return;
    previous.current = pageName;
    if (area.current) {
      area.current.scrollTop = 0;
      area.current.scrollLeft = 0;
    }
  }, [pageName]);
  return (
    <main
      ref={area}
      className={`min-h-0 flex-1 ${PAGE_SCROLL}`}
      inert={covered}
      aria-hidden={covered || undefined}
      data-testid={covered ? "page-background" : undefined}>
      {children}
    </main>
  );
}

/** What the window says while it waits for the core: nothing at first, since the answer is there a
 *  moment later as a rule. */
function Starting() {
  const { t } = useI18n();
  return (
    <p
      data-testid="shell-starting"
      className="flex h-full items-center justify-center text-body text-fg-muted [animation:vt-appear_200ms_ease-out_600ms_backwards]">
      {t("shell.readout.waitingCore")}
    </p>
  );
}

/** The floating sidebar (232, inset 16) + the page header + content on the canvas, plus the global
 *  palette, confirm dialog and toasts. The main window is frameless (tauri.conf.json
 *  `decorations: false`; macOS keeps its traffic lights via tauri.macos.conf.json), so the
 *  sidebar's brand row and the page header *are* the window title bar: drag regions, with the
 *  window controls in the top-right corner on Windows / Linux. The header carries the title,
 *  the quick switches (the recording source, the speech model; `titleBarSwitches`) and the AI 润色
 *  chip with its preset and model. The available width determines which controls fit on every page.
 *  In a narrow window the sidebar gives way before the page does (`sidebar-layout.ts`). Until the
 *  core has said whether the setup guide opens, the window is the canvas under an empty strip
 *  (`useSetupGuide`). */
export function Shell({
  children,
  traySource,
  windowSeen = currentSeenWindow,
}: {
  children: ReactNode;
  /** The tray's requests (tests inject one; the real app listens to the shell's event). */
  traySource?: TrayRequestSource;
  /** The window as the system sees it (tests inject one; the real app asks Tauri). */
  windowSeen?: () => SeenWindow | null;
}) {
  const { route, background, navigate } = useRouter();
  const state = useUiState();
  const { backend } = useBackend();
  const shell = useShell();
  const i18n = useI18n();
  // The main window only (the pill shows and hides with every take).
  useRelayRecheck(backend);
  // What the AI tools write (docs/dictation.md §25) is announced in the main window.
  useMcpWriteToasts();
  const { t } = i18n;
  const appearance = useAppearance();
  const { glass, dark, motion } = useSurfaceAppearance();
  const microphone = useMicrophoneReadout();
  const chrome = useWindowChrome(state.identity?.platform);
  const front = useWindowSeen(windowSeen);
  const dictation = useDictation();
  const sidebar = useSidebarLayout(useNarrowWindow(narrowWindowWidth(appearance.local.fontSizePx)));

  const meta = useMemo(
    () =>
      pageMeta(
        route,
        state,
        { microphone: microphoneReadoutValue(microphone, t) },
        background,
        i18n,
      ),
    [route, background, state, microphone, i18n, t],
  );

  const setTheme = useCallback(
    (
      theme: Parameters<typeof backend.invoke<"settings_set_theme">>[1]["theme"],
      followSystem: boolean,
    ) => {
      void backend.invoke("settings_set_theme", { theme, followSystem });
    },
    [backend],
  );

  const lastText = state.history_recent[0]?.text;
  const copyLast = useCallback(() => {
    if (lastText === undefined) {
      shell.toast({ message: t("shell.toast.historyEmpty"), duration: 3000, tone: "danger" });
      return;
    }
    void copyWithToast(
      shell,
      lastText,
      t("shell.toast.copiedLast", { n: Array.from(lastText).length }),
    );
  }, [lastText, shell, t]);
  const historyCount = state.history_total;
  const clearHistory = useCallback(() => {
    shell.confirm({
      title: t("shell.confirm.clearTitle", { n: formatCount(historyCount) }),
      body: t("shell.confirm.clearBody"),
      confirmLabel: t("shell.confirm.clearConfirm"),
      tone: "danger",
      onConfirm: () => {
        void backend.invoke("history_clear");
      },
    });
  }, [shell, historyCount, backend, t]);

  const { open: checkUpdate } = useUpdateAction();
  const opening = useSetupGuide();
  // The setup guide has the window to itself: no sidebar, and nothing of it to hide.
  const onboarding = route.name === "onboarding" || opening;
  const { toggleHidden } = sidebar;
  const sidebarHidden = sidebar.layout.hidden;
  const { locale } = i18n;
  const openGuide = useCallback(() => {
    backend.guideOpen("start", locale).catch((e: unknown) => {
      shell.toast({ message: errorText(e), duration: 5000 });
    });
  }, [backend, locale, shell]);

  const commands = useMemo(
    () =>
      buildCommands({
        state,
        resolvedTheme: appearance.resolvedTheme,
        systemDark: appearance.systemDark,
        navigate,
        setTheme,
        toast: (message) => shell.toast({ message, duration: 5000 }),
        dictate: dictation.toggle,
        copyLast,
        clearHistory,
        checkUpdate,
        toggleSidebar: toggleHidden,
        sidebarHidden,
        openGuide,
        i18n,
      }),
    [
      state,
      appearance.resolvedTheme,
      appearance.systemDark,
      navigate,
      setTheme,
      shell,
      dictation.toggle,
      copyLast,
      clearHistory,
      checkUpdate,
      toggleHidden,
      sidebarHidden,
      openGuide,
      i18n,
    ],
  );

  const searchCommands = useCallback(
    (query: string) => settingCommands(query, { state, i18n, navigate }),
    [state, i18n, navigate],
  );

  const searchHistory = useCallback(
    (query: string) => historyCommands(query, { backend, i18n, navigate, now: Date.now() }),
    [backend, i18n, navigate],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const key = e.key.toLowerCase();
      // macOS owns ⌘H (Hide) and ⌥⌘H (Hide Others). History uses the advertised Ctrl H.
      if (chrome.platform === "macos" && e.metaKey && key === "h") return;
      if (key === "k") {
        e.preventDefault();
        shell.setPaletteOpen(!shell.paletteOpen);
      } else if (key === ",") {
        e.preventDefault();
        navigate(SETTINGS_ROUTE);
      } else if (key === "h" && !e.shiftKey) {
        e.preventDefault();
        navigate({ name: "history" });
      } else if (key === "b" && !e.shiftKey) {
        e.preventDefault();
        if (!onboarding) sidebar.toggleHidden();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  }, [shell, navigate, sidebar, onboarding, chrome.platform]);

  // The tray's 设置… and 检查更新…, and the result card's 打开历史 (docs/dictation.md §28); the
  // shell has already brought the window up.
  const updateState = state.update.state;
  const onTray = useCallback(
    (request: TrayRequest) => {
      // A page 设置's own window handed over (docs/frontend.md §4): 反馈, the setup guide.
      if (typeof request === "object") {
        navigate(request.navigate);
        return;
      }
      if (request === "settings") {
        navigate(SETTINGS_ROUTE);
        return;
      }
      if (request === "feedback") {
        navigate({ name: "feedback" });
        return;
      }
      if (request === "history") {
        navigate({ name: "history" });
        return;
      }
      if (request === "suggestions") {
        navigate({ name: "dictionary", view: "suggestions" });
        return;
      }
      if (request === "privacy") {
        navigate({ name: "settings", section: "data" });
        return;
      }
      shell.setUpdateOpen(true);
      if (updateState === "idle" || updateState === "up_to_date" || updateState === "failed")
        void backend.invoke("update_check");
    },
    [navigate, shell, updateState, backend],
  );
  useTrayRequests(onTray, traySource);

  // A new version is in the sidebar, and here only while that is hidden.
  const updateBadge = sidebar.layout.hidden ? <UpdateBadge /> : undefined;
  // The overlay showcase is a chrome-less spec sheet of the pill.
  const sheet = route.name === "overlay";
  const pickTheme = useCallback(
    (choice: ThemeChoice) => {
      if (choice === "system") setTheme(state.settings.theme, true);
      else setTheme(choice, false);
    },
    [setTheme, state.settings.theme],
  );
  const openPalette = useCallback(() => {
    shell.setPaletteOpen(true);
  }, [shell]);
  const closePalette = useCallback(() => {
    shell.setPaletteOpen(false);
    appearance.preview(undefined);
  }, [shell, appearance]);

  return (
    <div
      className={
        "app-canvas flex h-full min-h-0 text-fg" + (sheet || onboarding ? "" : " desktop-shell")
      }
      data-material={glass ? "glass" : "solid"}
      data-tone={dark ? "dark" : "light"}>
      {!sheet && !onboarding && (
        <ShellSidebar
          route={route}
          background={background}
          navigate={navigate}
          sidebar={sidebar}
          motion={motion}
          onSearch={openPalette}
          trafficLights={chrome.platform === "macos"}
          onTheme={pickTheme}
        />
      )}
      <div className="desktop-main flex min-w-0 flex-1 flex-col">
        {sheet ? (
          // The showcase gets the full width and a way back, but the strip is still the window's
          // title bar (drag region + window controls).
          <TitleBar
            title={meta.title}
            trafficLights={chrome.platform === "macos"}
            platform={chrome.platform}
            controls={chrome.controls}
            maximized={chrome.maximized}
            right={
              <Button
                size="sm"
                variant="ghost"
                icon="home"
                onClick={() => {
                  navigate({ name: "home" });
                }}>
                {t("shell.backHome")}
              </Button>
            }
          />
        ) : opening ? (
          <TitleBar
            title="Voltip"
            slim
            trafficLights={chrome.platform === "macos"}
            platform={chrome.platform}
            controls={chrome.controls}
            maximized={chrome.maximized}
          />
        ) : onboarding ? (
          // The guide chooses the models and the microphone itself; what is left of the sidebar is
          // the mark, the language and the theme.
          <TitleBar
            title={meta.title}
            slim
            left={<GuideBrand />}
            trafficLights={chrome.platform === "macos"}
            platform={chrome.platform}
            controls={chrome.controls}
            maximized={chrome.maximized}
            right={
              <>
                <UpdateBadge />
                <span className="flex items-center gap-1">
                  <LanguageMenu />
                  <ThemeSwitch
                    side="bottom"
                    align="end"
                    value={state.settings.follow_system_theme ? "system" : state.settings.theme}
                    onChange={pickTheme}
                  />
                </span>
              </>
            }
          />
        ) : (
          <TitleBar
            title={meta.title}
            className="desktop-heading"
            left={
              sidebar.layout.hidden ? <RevealSidebarButton onReveal={sidebar.reveal} /> : undefined
            }
            // The search field is in the sidebar; hidden, it leaves a button here.
            onSearch={sidebar.layout.hidden ? openPalette : undefined}
            trafficLights={sidebar.layout.hidden && chrome.platform === "macos"}
            platform={chrome.platform}
            controls={chrome.controls}
            maximized={chrome.maximized}
            right={
              <>
                {updateBadge}
                {appearance.local.titleBarSwitches && <QuickSwitches />}
                <PolishToggle />
              </>
            }
          />
        )}
        {opening ? (
          <PageArea>
            <Starting />
          </PageArea>
        ) : (
          children
        )}
      </div>
      <CommandPalette
        open={shell.paletteOpen}
        items={commands}
        search={searchCommands}
        searchLater={searchHistory}
        onClose={closePalette}
        onHighlight={(item) => {
          if (item?.id.startsWith("theme-") && item.id !== "theme-system") {
            const theme = item.id.slice("theme-".length);
            if (isThemeId(theme)) appearance.preview(theme);
          } else appearance.preview(undefined);
        }}
      />
      <AutoPrompts front={front} starting={opening} />
      <ShellOverlays />
    </div>
  );
}
