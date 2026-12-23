import {
  enginesReported,
  formatCount,
  isBuiltinPreset,
  polishStatus,
  polishStatusText,
  presetLabel,
} from "@voltip/shared";
import {
  Button,
  CommandPalette,
  cx,
  Icon,
  isThemeId,
  Lamp,
  type ThemeChoice,
  ThemeSwitch,
  TitleBar,
  useBackend,
  useI18n,
  useRelayRecheck,
  useUiState,
} from "@voltip/ui";
import { type ReactNode, useCallback, useEffect, useMemo } from "react";
import { useAppearance } from "../app/appearance";
import { buildCommands, historyCommands, settingCommands } from "../app/commands";
import { SETTINGS_ROUTE, isDialogRoute, useRouter } from "../app/router";
import { useSetupGuide } from "../app/setup-guide";
import { copyWithToast, useShell } from "../app/shell-context";
import { type TrayRequest, type TrayRequestSource, useTrayRequests } from "../app/tray-requests";
import { useWindowChrome } from "../app/window";
import { microphoneReadoutValue, useMicrophoneReadout } from "../features/audio/mic-store";
import { useDictation } from "../features/dictation/useDictation";
import { useMcpWriteToasts } from "../features/mcp/useMcpWriteToasts";
import { PresetMenu } from "../features/presets/PresetMenu";
import {
  MicrophoneMenu,
  PolishModelMenu,
  SpeechModelMenu,
} from "../features/switchers/SwitcherMenus";
import { UpdateBadge } from "../features/update/UpdateEntry";
import { useUpdateAction } from "../features/update/useUpdateAction";
import { errorText } from "../features/vocabulary/vocabulary";
import { pageMeta } from "./page-meta";
import { GuideBrand, LanguageMenu } from "./GuideBar";
import { PolishClosing } from "./PolishClosing";
import { ShellOverlays } from "./ShellOverlays";
import { RevealSidebarButton, ShellSidebar } from "./ShellSidebar";
import { narrowWindowWidth, useNarrowWindow, useSidebarLayout } from "./sidebar-layout";
import { PAGE_SCROLL } from "./page-margins";

/** The 润色 switch on the title bar: the sparkles of AI polish + a short text label (`AI 润色` / `AI Polish`) +
 *  lamp (the icon alone does not read as a switch). It is the real LLM pass: a click writes
 *  `settings_patch_engines { refine_enabled }`, and `aria-pressed` follows what the core reports
 *  back. Next to it, the current preset opens the same preset menu as the home page
 *  (docs/dictation.md §21), and the model the clean-up runs on is shown and switched in place. */
export function PolishToggle({ className }: { className?: string }) {
  const { backend } = useBackend();
  const i18n = useI18n();
  const { t, locale } = i18n;
  const state = useUiState();
  const on = state.engines.refine_enabled;
  // docs/dictation.md §3.19: on, and a take still gets something else: nothing can polish it yet,
  // 边说边输入 does not, or a fallback model does.
  const status = polishStatus(state);
  const other = on && enginesReported(state.engines) && status.state !== "ready";
  const tooltip = other
    ? t("shell.polish.tooltipState", { state: polishStatusText(status, i18n).label })
    : on
      ? t("shell.polish.tooltipOn")
      : t("shell.polish.tooltipOff");
  const preset = state.settings.engines.refine_preset;
  return (
    // A pill on the header's line: the switch, a rule, the preset and, where the window is wide
    // enough, the model.
    <div
      data-testid="polish-chip"
      className={cx(
        "inline-flex h-12 items-center gap-1 rounded-pill border border-field-edge bg-field px-3 shadow-field",
        className,
      )}>
      <button
        type="button"
        data-testid="polish-toggle"
        aria-label={t("shell.polish.aria")}
        aria-pressed={on}
        title={tooltip}
        onClick={() => {
          void backend.invoke("settings_patch_engines", { patch: { refine_enabled: !on } });
        }}
        className="inline-flex h-9 items-center gap-2 rounded-pill px-2 text-fg-muted transition-colors hover:bg-inset hover:text-fg">
        <Icon name="sparkles" size={18} className={on ? "text-fn-polish-icon" : "text-fg-subtle"} />
        <span
          data-testid="polish-toggle-label"
          className={cx(
            "text-body font-medium whitespace-nowrap",
            on ? "text-fg" : "text-fg-muted",
          )}>
          {t("shell.polish.label")}
        </span>
        <Lamp tone={other ? "warn" : on ? "ok" : "idle"} size={6} />
      </button>
      <span aria-hidden className="mx-1 h-5 w-px bg-border" />
      <PresetMenu
        align="end"
        data-testid="polish-preset"
        triggerClassName={cx(
          "inline-flex h-9 items-center gap-1 rounded-pill px-2 text-body font-medium whitespace-nowrap transition-colors hover:bg-inset hover:text-fg",
          on ? "text-fg" : "text-fg-muted",
        )}
        trigger={
          <>
            <span
              data-testid="polish-preset-name"
              {...(isBuiltinPreset(preset) ? {} : { "data-user-text": "" })}>
              {presetLabel(preset, state.presets, locale)}
            </span>
            <Icon name="chevronDown" size={12} className="text-fg-subtle" />
          </>
        }
      />
      {/* Only where the window is wide enough (xl): the menu's own `inline-flex` would win over a
          `hidden` beside it, so a wrapper hides it (1152 px window, 2026-10-11). */}
      <span className="hidden xl:contents">
        <PolishModelMenu
          align="end"
          data-testid="polish-model"
          triggerClassName={cx(
            "mono inline-flex h-9 max-w-[160px] min-w-0 items-center gap-1 rounded-pill px-2 text-caption transition-colors hover:bg-inset hover:text-fg",
            on ? "text-fg-muted" : "text-fg-subtle",
          )}
        />
      </span>
    </div>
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
 *  window controls in the top-right corner on Windows / Linux. The header carries the title over
 *  the speech model and microphone menus, and the AI 润色 chip with its preset and model. Home has
 *  all of these on its own cards, so there the header is a strip. In a narrow window the sidebar
 *  gives way before the page does (`sidebar-layout.ts`). Until the core has said whether the setup
 *  guide opens, the window is the canvas under an empty strip (`useSetupGuide`). */
export function Shell({
  children,
  traySource,
}: {
  children: ReactNode;
  /** The tray's requests (tests inject one; the real app listens to the shell's event). */
  traySource?: TrayRequestSource;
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
  const microphone = useMicrophoneReadout();
  const chrome = useWindowChrome(state.identity?.platform);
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
  }, [shell, navigate, sidebar, onboarding]);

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

  // Under a dialog the page beneath keeps its header.
  const home = (isDialogRoute(route) ? background : route).name === "home";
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
    <div className="app-canvas flex h-full min-h-0 text-fg">
      {!sheet && !onboarding && (
        <ShellSidebar
          route={route}
          background={background}
          navigate={navigate}
          sidebar={sidebar}
          onSearch={openPalette}
          trafficLights={chrome.platform === "macos"}
          onTheme={pickTheme}
        />
      )}
      <div className="flex min-w-0 flex-1 flex-col">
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
            slim={home}
            subtitle={
              home ? undefined : (
                // The speech model (with its lamp) and the microphone, each a menu that switches it.
                <span className="mono flex min-w-0 items-center gap-1.5 text-caption">
                  <SpeechModelMenu data-testid="title-bar-speech" />
                  <span aria-hidden>·</span>
                  <MicrophoneMenu withSource data-testid="title-bar-mic" />
                </span>
              )
            }
            subtitleLabel={home ? undefined : t("ui.titleBar.readout")}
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
              home ? (
                updateBadge
              ) : (
                <>
                  {updateBadge}
                  <PolishToggle />
                </>
              )
            }
          />
        )}
        <main className={`min-h-0 flex-1 ${PAGE_SCROLL}`}>{opening ? <Starting /> : children}</main>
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
      <PolishClosing />
      <ShellOverlays />
    </div>
  );
}
